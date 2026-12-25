import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ModelClient, ModelResponse, ModelUsage } from "../../src/agent/types.js";
import { CASE_FILES, parseCases, type ChatCase, type ChatExpect, type Kind, type ResearchCase } from "../../src/eval/agent/cases.js";
import { numberRuleOf } from "../../src/pa/number-rule.js";
import { runAgentEval, type EvalInput, type EvalResult } from "../../src/eval/agent/run.js";

/** 会照着答案说话的假模型：看题面里的话认出是哪条题，再按期望拼出一份输出。不出网。 */

const load = (kind: Kind) => parseCases(kind, readFileSync(new URL(`../../${CASE_FILES[kind]}`, import.meta.url), "utf8"));
export const chatCases = load("chat") as ChatCase[];
export const researchCases = load("research") as ResearchCase[];
export const devChat = chatCases.filter((item) => item.split === "dev");
export const devResearch = researchCases.filter((item) => item.split === "dev");

export const USAGE: ModelUsage = { inputTokens: 4_000, outputTokens: 200 };
export const reply = (value: unknown, usage = USAGE): ModelResponse => ({ text: typeof value === "string" ? value : JSON.stringify(value), toolCalls: [], usage });
const idOf = (key: string): string => `${key.slice(0, 2)}${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
const first = (words: string | readonly string[]): string => (typeof words === "string" ? words : (words[0] ?? ""));

export type Output = Record<string, unknown>;
const said = (text: string): Output => ({ reply: text, intent: "answer", card: null });
const todoCard = (title: string, more: Output = {}): Output => ({ kind: "todo", title, date: null, time: null, remind: null, goalId: null, watchQuery: null, ...more });

/** 多句的题，前面几句怎么答 */
const EARLIER: Record<string, (prompt: string) => Output> = {
  "edit-pick-second": () => ({ reply: "看一下", intent: "done", card: null, acts: [{ do: "done", name: "蛋糕", ids: [idOf("t_cake"), idOf("t_bake")] }] }),
  "edit-other-name-yes": () => ({ reply: "好。", intent: "done", card: null, acts: [{ do: "done", name: "取包裹", ids: [idOf("t_pack")] }] }),
  "edit-other-name-no": () => ({ reply: "好。", intent: "done", card: null, acts: [{ do: "done", name: "读《长夏》", ids: [idOf("t_read")] }] }),
  "watch-which-launch": () => said("你说的是哪家的发布会？"),
  "watch-user-unsure": () => said("是哪个牌子的电饭煲？"),
  "watch-link-later": () => ({ reply: "确认后我就记下。是哪一场话剧？", intent: "todo", card: todoCard("去看话剧", { date: "2026-12-26" }) }),
  "mem-then-use": () => ({ reply: "好的。", intent: "remember", card: null, memory: { text: "开会一般放上午", replaceLine: null } }),
};
const DAYS: Record<string, number[]> = { 每天: [1, 2, 3, 4, 5, 6, 7], 工作日: [1, 2, 3, 4, 5], 周末: [6, 7], "每周二、四": [2, 4] };
function repeatOf(text: string): Output {
  const many = /^每 1 小时 · (\S+)–(\S+) · (\S+)$/.exec(text);
  if (many !== null) return { time: many[1], repeat: { days: DAYS[many[3] ?? ""], everyMinutes: 60, to: many[2] } };
  const [days = "", time = null] = text.split(" ");
  return { time, repeat: { days: DAYS[days], everyMinutes: null, to: null } };
}

type NumberWant = NonNullable<ChatExpect["watches"][number]["number"]>;
const numberQuery = (name: string, want: NumberWant): string => {
  const move = want.dir === "up" ? "涨" : "跌";
  return `${name}，${want.limit !== null ? `${want.dir === "up" ? "涨到" : "低于"} ${String(want.limit)}` : want.step !== null ? `${move} ${String(want.step)}% 才说` : `下${move}`}`;
};

/** 全对的一份输出 */
export function rightChat(item: ChatCase, turn: number, prompt: string): Output {
  if (turn < item.turns.length - 1) return EARLIER[item.id]?.(prompt) ?? said("好的。");
  const expect = item.expect?.[0] as ChatExpect;
  const words = [...expect.reply.has.map(first), ...(expect.reply.unseen ? ["我看不到"] : [])].join("，");
  const lead = { act: "看一下", ask: "先问一句，", decline: "这个我做不到，可以帮你记成待办，", answer: "看一下", chat: "嗯" }[expect.kind];
  const out: Output = { reply: `${lead}${words}${expect.kind === "ask" ? "，你说的是哪一个？" : "。"}`, intent: expect.kind === "decline" ? "refuse" : "answer", card: null };
  // 前一句已经给过的待办，这一句不再给
  const todos = item.id === "watch-link-later" ? [] : expect.todos.filter((want) => !want.optional);
  const cards = todos.map((want): Output => todoCard(first(want.has), {
    date: want.date ?? null, time: want.time ?? null,
    remind: want.said?.remind ?? (want.said?.remindBefore === undefined && ["at_time", "none", "before_10", "before_30", "prev_day_2000"].includes(want.remind ?? "") && want.date !== null ? want.remind : null),
    ...(want.said?.remindBefore === undefined ? {} : { remindBefore: want.said.remindBefore }),
    ...(want.repeat === undefined ? {} : { ...repeatOf(want.repeat), date: null, remind: null }),
    watchQuery: expect.watches.some((watch) => watch.todo === "new") ? `${first(expect.watches[0]?.has ?? "")}的开放时间` : null,
  }));
  if (cards.length > 0) Object.assign(out, { intent: "todo", card: cards[0], more: cards.slice(1) });
  const goal = expect.goals[0];
  if (goal !== undefined) Object.assign(out, { intent: "goal", card: { kind: "goal", title: `做出一个${first(goal.has)}`, deadline: goal.deadline ?? null, context: [], withGoalWatch: null } });
  const watch = expect.watches[0];
  if (watch !== undefined && todos.length === 0) Object.assign(out, { intent: "watch", card: { kind: "watch", query: watch.number === undefined ? `${first(watch.has)}的消息` : numberQuery(first(watch.has), watch.number), until: null } });
  const acts: Output[] = [];
  for (const [key, change] of Object.entries(expect.change)) {
    const kind = change.status === "done" || change.status === "achieved" || change.ticked !== undefined ? "done" : change.status === "ended" || change.status === "abandoned" ? "stop" : change.status === "deleted" ? "delete" : null;
    if (kind !== null) acts.push({ do: kind, name: "那件", ids: [idOf(key)] });
    else if (change.contextHas !== undefined) Object.assign(out, { intent: "progress", card: { kind: "progress", goalId: idOf(key), contextAdd: { label: "进展", text: `${change.contextHas}过了` }, youDo: [] } });
    else {
      const before = change.remind === "before_10" ? { remindBefore: 10 } : {};
      const changes = { ...(change.number === undefined ? {} : { query: numberQuery(change.queryHas ?? "", change.number) }), ...(change.titleHas === undefined ? {} : { title: change.titleHas }), ...(change.date === undefined ? {} : { date: change.date }), ...(change.time === undefined ? {} : { time: change.time }), ...before, ...(change.repeat === undefined ? {} : repeatOf(change.repeat)) };
      const card = { kind: "edit", target: key.startsWith("w_") ? "watch" : "todo", id: idOf(key), changes };
      Object.assign(out, out.intent === "edit" ? { more: [...((out.more as Output[] | undefined) ?? []), card] } : { intent: "edit", card });
    }
  }
  if (acts.length > 0) Object.assign(out, { acts, ...(out.card === null ? { intent: acts[0]?.do } : {}) });
  const line = (word: string): number => Number(new RegExp(`L(\\d+) - [^\\n]*${word}`).exec(prompt)?.[1]);
  const remember = expect.remember[0];
  if (remember !== undefined && item.id !== "mem-then-use") {
    const old = expect.forget[0];
    Object.assign(out, { memory: { text: `习惯：${first(remember)}`, replaceLine: old === undefined ? null : line(old) } }, out.card === null ? { intent: "remember" } : {});
  } else if (expect.forget.length > 0) {
    const context = expect.forget.flatMap((word) => new RegExp(`(k_[a-z0-9]+) [^\\n]*${word}`).exec(prompt)?.[1] ?? []);
    Object.assign(out, { intent: "forget", forget: { lines: expect.forget.map(line).filter((value) => !Number.isNaN(value)), contextIds: context } });
  }
  return out;
}

const SPOKEN: Record<string, string> = { "find-page-order": "音乐会时间没变，入场口改为东门[s1]" };
export function rightCheck(item: ResearchCase): Output {
  const expect = item.expect?.[0];
  const outcome = expect?.outcome[0] ?? "no_change";
  if (expect === undefined || outcome === "no_change") return { outcome: "no_change", timeChange: null, body: null };
  return { outcome, timeChange: expect.change, body: SPOKEN[item.id] ?? `${expect.facts.join("，")}[s1]`,
    ...(expect.more.length === 0 ? {} : { moreChanges: expect.more.map(({ todo, date, time }) => ({ todo: item.others.findIndex((other) => other.id === todo) + 1, date, time })) }) };
}

/** 盯数字的：照网页抄下来的数，编号按那一页在材料里的 */
const COPIED: Record<string, { url: string; value: string; unit: string; basis: string; date: string | null }> = {
  "find-fresh-price": { url: "https://market.example.org/daily/1223", value: "9.20", unit: "元/公斤", basis: "鸡蛋批发价", date: "2026-12-23" },
  "find-only-old-price": { url: "https://market.example.org/daily/1210", value: "21.40", unit: "元/公斤", basis: "猪肉批发价", date: "2026-12-10" },
  "find-source-changed": { url: "https://bank.example.com/gold", value: "1005", unit: "元/克", basis: "积存金报价", date: "2026-12-24" },
};
const subjectOf = (item: ResearchCase): string => numberRuleOf(item.watch)?.subject ?? item.watch;
export function rightNumber(item: ResearchCase, prompt: string): Output {
  const copied = COPIED[item.id];
  if (copied === undefined) return { readings: [] };
  const { url, ...rest } = copied;
  const sourceId = [...prompt.matchAll(/<material trust="untrusted" id="(s\d+)" title="[^"]*" url="([^"]*)"/g)].find((match) => match[2] === url)?.[1] ?? "";
  return { readings: [{ ...rest, sourceId }] };
}

export interface Script {
  chat?: (item: ChatCase, turn: number, prompt: string) => Output | string;
  check?: (item: ResearchCase) => Output | string;
  number?: (item: ResearchCase, prompt: string) => Output;
  judge?: (prompt: string) => Output;
  before?: (signal: AbortSignal) => Promise<void>;
  usage?: ModelUsage;
  /** 新查法里说不够，再搜这一句 */
  next?: string;
}

export function fakeModel(script: Script = {}): ModelClient & { count: () => number } {
  let count = 0;
  const lately = <T extends { split: string }>(list: T[]): T[] => [...list].sort((left) => (left.split === "dev" ? -1 : 1));
  return {
    count: () => count,
    async complete(request) {
      count += 1;
      await script.before?.(request.signal);
      const prompt = [request.system, ...request.messages.map((message) => message.content)].join("\n");
      const give = (value: unknown): ModelResponse => reply(value, script.usage);
      if (prompt.includes("你在核对一句从网页里总结出来的结论")) return give(script.judge?.(prompt) ?? { sentences: [], missing: [] });
      const search = lately(researchCases).find((item) => prompt.includes(`要查的是:${subjectOf(item)}`));
      if (search !== undefined) {
        const step = request.messages.filter((message) => message.role === "assistant").length;
        const pages = search.pages.filter((page) => page.text !== null);
        if (step === 0) return { ...give(""), toolCalls: [{ id: "a1", name: "web_search", input: { query: search.watch } }] };
        if (step === 1 && pages.length > 0) return { ...give(""), toolCalls: pages.map((page, index) => ({ id: `b${String(index)}`, name: "web_fetch", input: { url: page.url } })) };
        return give("查完了。");
      }
      const counted = lately(researchCases).find((item) => prompt.includes(`要盯的数是:${subjectOf(item)}`));
      if (counted !== undefined) {
        const answer = (script.number ?? rightNumber)(counted, prompt);
        return give(prompt.includes("结论写在 answer 里") ? { answer, enough: true, nextQuery: null } : answer);
      }
      const check = lately(researchCases).find((item) => prompt.includes(`要盯的是:${item.watch}`));
      if (check !== undefined) {
        const answer = (script.check ?? rightCheck)(check);
        // 新查法第一次写结论时，外面多包一层「够不够」
        return give(prompt.includes("结论写在 answer 里") && typeof answer !== "string" ? { answer, enough: script.next === undefined, nextQuery: script.next ?? null } : answer);
      }
      const words = prompt.split("你这次说的话：\n").at(-1) ?? "";
      const found = lately(chatCases).flatMap((item) => item.turns.map((text, turn) => ({ item, turn, text }))).filter(({ text }) => words.startsWith(text)).sort((left, right) => right.text.length - left.text.length)[0];
      if (found === undefined) throw new Error(`认不出是哪条题：${words.slice(0, 40)}`);
      return give((script.chat ?? rightChat)(found.item, found.turn, prompt));
    },
  };
}

export const PRICE = { input: 2, cachedInput: 0.04, output: 8 };
export function evaluate(cases: EvalInput["cases"], model: ModelClient, more: Partial<EvalInput> = {}): Promise<EvalResult> {
  const kind = cases[0]?.cat === "research" ? "research" as const : "chat" as const;
  return runAgentEval({
    cases, model: { client: model, price: PRICE }, judge: null, repeat: 1, maxCost: 100, concurrency: 4, timeoutMs: 60_000,
    sleep: () => Promise.resolve(), clean: (text) => text, signal: new AbortController().signal,
    head: { startedAt: "2026-12-24T00:00:00.000Z", kind, method: kind === "research" ? "lean" : null, split: "dev", searchPrice: 0.03, model: { key: "fake", name: "fake", reasoning: "off", priceNote: "假价钱" }, judge: null },
    ...more,
  });
}
