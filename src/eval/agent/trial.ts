import { createHash } from "node:crypto";
import { runChat } from "../../assistant/chat.js";
import { runCheck } from "../../assistant/check.js";
import { runNumberCheck } from "../../assistant/number-check.js";
import { numberRuleOf } from "../../pa/number-rule.js";
import { SESSION_OUTPUT_TOKENS, SESSION_RESEARCH_LIMITS, sessionRules } from "../../cloud/session.js";
import { ALL_CARDS } from "../../pa/chat.js";
import { localDate } from "../../pa/clock.js";
import { enqueue, type EnqueueInput } from "../../pa/inbox.js";
import { insertMemory, loadForModel } from "../../pa/memory-md.js";
import { onceADay, repeatSummary } from "../../pa/repeat.js";
import { parseRules } from "../../pa/rules.js";
import { createUndoRegistry } from "../../pa/undo.js";
import { createWorker, type WorkerContext } from "../../pa/worker.js";
import { chatOutputSchema, type ChatOutput } from "../../schemas/chat.js";
import {
  eventsFileSchema, goalsFileSchema, messagesFileSchema, runsFileSchema, suggestionsFileSchema, todosFileSchema, watchesFileSchema,
  type Goal, type Run, type Todo, type Watch,
} from "../../schemas/index.js";
import { createMemoryStore, type Store } from "../../store/index.js";
import type { ModelTask } from "../../model/index.js";
import type { SearchProvider } from "../../tools/index.js";
import type { ChatCase, ResearchCase } from "./cases.js";
import type { PipelineDeps } from "../../assistant/harness/pipeline.js";
import { siteOf } from "../../assistant/harness/lean-pages.js";
import type { Meter } from "./meter.js";

/**
 * 端到端跑一条：真正的对话处理和代码规则、内存里的存储、替用户点确认。
 * 只有模型是外面给的，网页和搜索结果是录好的。
 */

const USER = "eval";
const EMPTY = { version: 1 as const, items: [] };
/** 题跑的是打开盯数字以后的样子（LUMI_NUMBER_EVERY_DAYS=1）；线上默认是 0 */
export const EVAL_NUMBER_EVERY_DAYS = 1;
const { rules } = parseRules(sessionRules(EVAL_NUMBER_EVERY_DAYS));

type TodoState = Pick<Todo, "title" | "date" | "time" | "remind" | "status"> & { id: string; repeat: string | null; goal: string | null; ticked: number };
type WatchState = Pick<Watch, "query" | "until" | "status"> & { id: string; todo: string | null; goal: string | null };
type GoalState = Pick<Goal, "title" | "deadline" | "status"> & { id: string; context: string[] };
export interface State {
  todos: TodoState[];
  goals: GoalState[];
  watches: WatchState[];
  memory: string[];
}

export interface TurnRecord {
  said: string;
  /** 模型的每次原始输出；多于一次是格式不对又问了一遍 */
  raw: string[];
  output: ChatOutput | null;
  error: string | null;
  /** 用户看到的几条回复 */
  replies: string[];
  cards: string[];
  ms: number;
  /** 这一句以后数据变没变 */
  changed: boolean;
}

export interface ChatTrial {
  turns: TurnRecord[];
  before: State;
  after: State;
}

export interface ResearchTrial {
  run: Pick<Run, "status" | "outcome" | "timeChange" | "body"> & { sources: string[] };
  /** 模型原来给的结论；没给出来是 null */
  output: { outcome: string; body: string | null; timeChange: { date: string; time: string | null } | null } | null;
  proposed: { date: string | null; time: string | null } | null;
  /** 同一次还问了别的哪几处；以前的结果文件里没有 */
  more?: { todo: string; date: string | null; time: string | null }[];
  error: string | null;
  searches: number;
  pagesRead: string[];
  ms: number;
}

/** 题里的编号有意思（t_cake），给模型看的换成看不出意思的，回头再换回来 */
function idBook(): { real: (key: string) => string; key: (id: string) => string } {
  const back = new Map<string, string>();
  return {
    real(key) {
      const id = `${key.slice(0, 2)}${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
      back.set(id, key);
      return id;
    },
    key: (id) => back.get(id) ?? id,
  };
}

/** 每次跑都一样的随机数 */
function steps(): () => number {
  let seed = 7;
  return () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
}

function at(now: string): Date {
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0] = now.split(/[- :]/).map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

type Seed = NonNullable<ResearchCase["todo"]>;
function seedTodo(item: Seed, order: number, real: (key: string) => string, iso: string): Todo {
  const repeat = item.repeat === undefined ? null : onceADay(item.repeat.days, item.repeat.time);
  return {
    id: real(item.id), userId: USER, title: item.title, kind: repeat === null ? "once" : "repeat",
    date: item.date, time: item.time, repeat, repeatLog: null,
    remind: item.remind ?? (item.date === null ? "none" : item.time === null ? "same_day_0800" : "hour_before"),
    goalId: item.goal === undefined ? null : real(item.goal), order, status: "open", doneAt: null, deletedAt: null,
    lastTouchedAt: iso, trimAsked: false, sourceMessageId: null, createdAt: iso,
  };
}

function seedWatch(input: { id: string; query: string; todoId: string | null }, iso: string): Watch {
  return {
    ...input, userId: USER, source: input.todoId === null ? "explicit" : "with_todo", goalId: null, reason: null, until: null,
    nextCheckAt: null, status: "active", endReason: null, endedAt: null, createdAt: iso,
  };
}

function boot(now: string, more: Pick<WorkerContext, "runChat" | "runCheck">) {
  let current = at(now);
  const store = createMemoryStore();
  const random = steps();
  const inFlight = new Set<Promise<unknown>>();
  const tracked = <T>(work: Promise<T>): Promise<T> => {
    const held = work.catch(() => undefined).finally(() => inFlight.delete(held));
    inFlight.add(held);
    return work;
  };
  const { runChat: chat, runCheck: check } = more;
  const worker = createWorker({
    store, random, userId: USER, clock: { now: () => current }, rules, undo: createUndoRegistry(),
    ...(chat === undefined ? {} : { runChat: (input) => tracked(chat(input)) }),
    ...(check === undefined ? {} : { runCheck: (input, hooks) => tracked(check(input, hooks)) }),
  });
  const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  return {
    store, worker, now: () => current,
    pass(ms: number) {
      current = new Date(current.getTime() + ms);
    },
    send(input: Omit<EnqueueInput, "userId">) {
      const { file } = enqueue(store.read("events", eventsFileSchema, EMPTY), { ...input, userId: USER } as EnqueueInput, current, random);
      store.write("events", eventsFileSchema, file);
    },
    /** 一直做到没有事件、也没有还在问的 */
    async settle(): Promise<void> {
      for (let quiet = 0; quiet < 3; ) {
        if (await worker.runOnce()) quiet = 0;
        else if (inFlight.size > 0) await Promise.race(inFlight);
        else quiet += 1;
        await tick();
      }
    },
  };
}

function snapshot(store: Store, key: (id: string) => string, today: string): State {
  const goalOf = (id: string | null): string | null => (id === null ? null : key(id));
  const loaded = loadForModel(store.readText?.("memory_md", "") ?? "", Number.MAX_SAFE_INTEGER);
  return {
    todos: store.read("todos", todosFileSchema, EMPTY).items.map((item) => ({
      id: key(item.id), title: item.title, date: item.date, time: item.time, remind: item.remind, status: item.status, goal: goalOf(item.goalId),
      repeat: item.repeat === null ? null : repeatSummary(item.repeat), ticked: item.repeatLog?.date === today ? item.repeatLog.count : 0,
    })),
    goals: store.read("goals", goalsFileSchema, EMPTY).items.map((item) => ({ id: key(item.id), title: item.title, deadline: item.deadline, status: item.status, context: item.context.map((entry) => entry.text) })),
    watches: store.read("watches", watchesFileSchema, EMPTY).items.map((item) => ({ id: key(item.id), query: item.query, until: item.until, status: item.status, todo: goalOf(item.todoId), goal: goalOf(item.goalId) })),
    memory: loaded.memory.map((row) => row.text.replace(/^- /, "").replace(/\(\d{1,2}月\d{1,2}日\)$/, "")),
  };
}

export async function runChatTrial(item: ChatCase, meter: Meter, signal: AbortSignal): Promise<ChatTrial> {
  const { real, key } = idBook();
  let asked: { output: ChatOutput | null; error: string | null };
  const app = boot(item.now, {
    async runChat(input) {
      const result = await runChat(input, { model: meter.client, rules, trace: () => undefined, now: app.now, signal, maxOutputTokens: SESSION_OUTPUT_TOKENS.chat });
      asked = result.ok ? { output: result.output, error: null } : { output: null, error: result.error };
      return result;
    },
    // 对话的题不查资料：一开始盯就回「没有新消息」
    runCheck: () => Promise.resolve({ ok: true, output: { outcome: "no_change", timeChange: null, body: null }, sources: [], tokens: 0 }),
  });
  const { store } = app;
  const iso = new Date(app.now().getTime() - 86_400_000).toISOString();
  const { board } = item;
  store.write("todos", todosFileSchema, { version: 1, items: board.todos.map((todo, index) => seedTodo(todo, index, real, iso)) });
  store.write("goals", goalsFileSchema, { version: 1, items: board.goals.map((goal) => ({
    id: real(goal.id), userId: USER, title: goal.title, deadline: goal.deadline, status: "active" as const, endedAt: null, sourceMessageId: null, createdAt: iso,
    context: goal.context.map((entry, index) => ({ ...entry, id: real(`k_${goal.id}${String(index)}`), sourceMessageId: null, updatedAt: iso })),
  })) });
  store.write("watches", watchesFileSchema, { version: 1, items: board.watches.map((watch) => seedWatch({ id: real(watch.id), query: watch.query, todoId: watch.todo === undefined ? null : real(watch.todo) }, iso)) });
  const file = `# 关于你\n${board.about === "" ? "" : `${board.about}\n`}\n# Lumi 记下的\n`;
  store.writeText?.("memory_md", [...board.memory].reverse().reduce((text, line) => insertMemory(text, line, new Date(iso)), file));

  const today = localDate(app.now());
  const before = snapshot(store, key, today);
  const turns: TurnRecord[] = [];
  let last = JSON.stringify(before);
  for (const [index, said] of item.turns.entries()) {
    const messages = () => store.read("messages", messagesFileSchema, EMPTY).items.filter((message) => message.role === "lumi");
    const seen = new Set(messages().map((message) => message.id));
    const calls = meter.calls.length;
    const waited = meter.waitedMs();
    const started = performance.now();
    asked = { output: null, error: null };
    const kind = item.about?.startsWith("t_") === true ? "todo" as const : item.about?.startsWith("g_") === true ? "goal" as const : "watch" as const;
    app.send({ type: "chat_send", payload: { text: said, context: item.about === undefined ? null : { kind, id: real(item.about) } } });
    await app.settle();
    const ms = Math.round(performance.now() - started - (meter.waitedMs() - waited));
    const fresh = messages().filter((message) => !seen.has(message.id));
    app.pass(5_000);
    if (Array.isArray(item.tap) ? item.tap[index] === true : item.tap) await tapAll(app, fresh.map((message) => message.id));
    const now = JSON.stringify(snapshot(store, key, today));
    turns.push({
      said, ms, ...asked, changed: now !== last,
      raw: meter.calls.slice(calls).filter((call) => call.ok).map((call) => call.text),
      replies: fresh.map((message) => message.text), cards: fresh.flatMap((message) => (message.card === null ? [] : [message.card.kind])),
    });
    last = now;
    app.pass(55_000);
    if (asked.output === null) break;
  }
  return { turns: turns.map((turn) => ({ ...turn, output: turn.output === null ? null : withKeys(turn.output, key) })), before, after: snapshot(store, key, today) };
}

/** 有「全部加入」「全部确认」就点它，没有就一张张点 */
async function tapAll(app: ReturnType<typeof boot>, ids: readonly string[]): Promise<void> {
  const pending = () => app.store.read("messages", messagesFileSchema, EMPTY).items.filter((message) => ids.includes(message.id) && message.card?.status === "pending");
  const all = pending().find((message) => ALL_CARDS.has(message.card?.kind ?? ""));
  for (const messageId of [...(all === undefined ? [] : [all.id]), ...pending().map((message) => message.id)]) {
    app.send({ type: "card_confirm", payload: { messageId, edits: null } });
    await app.settle();
  }
}

function withKeys(output: ChatOutput, key: (id: string) => string): ChatOutput {
  return chatOutputSchema.parse(JSON.parse(JSON.stringify(output).replace(/[tgwk]_[a-z0-9]{12}/g, (id) => key(id))));
}

const escape = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** lean 是线上在用的：代码先搜先读，模型一次写结论；steps 是原来的：模型一步步查 */
export type Method = "lean" | "steps";

export async function runResearchTrial(item: ResearchCase, meter: Meter, signal: AbortSignal, method: Method): Promise<ResearchTrial> {
  const { real, key } = idBook();
  const modelFor = (task: ModelTask) => meter.forTask?.(task) ?? meter.client;
  const pages = new Map(item.pages.map((page) => [page.url, page]));
  const read = new Set<string>();
  let searches = 0;
  let output: ResearchTrial["output"] = null;
  let error: string | null = null;
  const search: SearchProvider = {
    search(_query, { maxResults }) {
      searches += 1;
      return Promise.resolve(item.pages.slice(0, maxResults).map((page) => ({
        title: page.title, url: page.url, snippet: page.snippet ?? (page.text ?? "").slice(0, 60), ...(page.publishedAt === undefined ? {} : { publishedAt: page.publishedAt }),
      })));
    },
  };
  // 只认题里的网页，别的一律打不开
  const fetchImpl: typeof fetch = (input) => {
    const url = input instanceof Request ? input.url : String(input);
    const page = pages.get(url);
    if (page === undefined || page.text === null) return Promise.resolve(new Response("", { status: 404 }));
    read.add(url);
    return Promise.resolve(new Response(`<html><head><title>${escape(page.title)}</title></head><body><h1>${escape(page.title)}</h1><p>${escape(page.text)}</p></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } }));
  };
  const app = boot(item.now, {
    async runCheck(input, hooks) {
      const [model, writerModel, recheckModel] = [modelFor("research"), modelFor("final_writing"), modelFor("structured_parse")];
      const deps: PipelineDeps = {
        model, writerModel, recheckModel, search, fetchImpl, resolveHost: () => Promise.resolve(["93.184.215.14"]), rules, trace: () => undefined, now: app.now,
        signal: hooks?.signal === undefined ? signal : AbortSignal.any([signal, hooks.signal]),
        lean: method === "lean", limits: SESSION_RESEARCH_LIMITS, researchOutputTokens: SESSION_OUTPUT_TOKENS.research, maxOutputTokens: SESSION_OUTPUT_TOKENS.check,
      };
      // 和线上一样：盯数字的走自己的查法
      const result = await (input.number === undefined ? runCheck(input, deps) : runNumberCheck({ ...input, number: input.number }, deps));
      if (result.ok) output = result.output;
      else error = result.error;
      return result;
    },
  });
  const { store } = app;
  const iso = new Date(app.now().getTime() - 86_400_000).toISOString();
  const todo = item.todo === undefined ? null : seedTodo(item.todo, 0, real, iso);
  const seeded = seedWatch({ id: real("w_watch"), query: item.watch, todoId: todo?.id ?? null }, iso);
  const watch: Watch = item.goal === undefined ? seeded : { ...seeded, source: "with_goal", goalId: real(item.goal.id) };
  if (item.goal !== undefined) store.write("goals", goalsFileSchema, { version: 1, items: [{ id: real(item.goal.id), userId: USER, title: item.goal.title, deadline: item.goal.deadline, status: "active", endedAt: null, sourceMessageId: null, createdAt: iso, context: [] }] });
  store.write("todos", todosFileSchema, { version: 1, items: [...(todo === null ? [] : [todo]), ...item.others.map((other, index) => seedTodo(other, index + 1, real, iso))] });
  store.write("watches", watchesFileSchema, { version: 1, items: [item.known === undefined ? watch : { ...watch, number: {
    subject: numberRuleOf(item.watch)?.subject ?? item.watch, told: false, from: [{ ...item.known, site: siteOf(item.known.url), at: iso }],
  } }] });
  const started = performance.now();
  app.worker.enqueueTimer({ kind: "watch", targetId: watch.id, scheduledFor: app.now().toISOString() });
  await app.settle();
  const ms = Math.round(performance.now() - started - meter.waitedMs());
  const run = store.read("runs", runsFileSchema, EMPTY).items.at(-1);
  const cards = store.read("suggestions", suggestionsFileSchema, EMPTY).items.filter((one) => one.kind === "time_change");
  // 关联的那件第一个新时间是 proposed，其余都是别的改期
  const asked = cards.find((one) => todo !== null && one.todoId === todo.id);
  const others = cards.filter((one) => one !== asked);
  return {
    run: { status: run?.status ?? "failed", outcome: run?.outcome ?? null, timeChange: run?.timeChange ?? null, body: run?.body ?? null, sources: (run?.sources ?? []).map((source) => source.url) },
    output, error, searches, pagesRead: [...read], ms,
    proposed: asked === undefined ? null : { date: asked.proposedDate, time: asked.proposedTime },
    ...(others.length === 0 ? {} : { more: others.map((one) => ({ todo: key(one.todoId ?? ""), date: one.proposedDate, time: one.proposedTime })) }),
  };
}
