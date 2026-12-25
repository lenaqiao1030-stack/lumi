import { readFileSync } from "node:fs";
import type { Limits, ModelClient } from "../agent/index.js";
import type { CliDeps } from "../cli/run.js";
import { chatOutputSchema, type ChatAct, type ChatOutput } from "../schemas/chat.js";
import {
  briefingsFileSchema,
  clockFileSchema,
  eventsFileSchema,
  goalSchema,
  goalsFileSchema,
  jobsFileSchema,
  materialSchema,
  runsFileSchema,
  materialsFileSchema,
  memoryFactSchema,
  memoryFileSchema,
  messagesFileSchema,
  noticeSchema,
  noticesFileSchema,
  reportSchema,
  sourceSchema,
  suggestionSchema,
  stopsFileSchema,
  suggestionsFileSchema,
  timerDedupeKey,
  todoSchema,
  todosFileSchema,
  watchSchema,
  watchesFileSchema,
  type Briefing,
  type Event,
  type EventsFile,
  type Goal,
  type GoalsFile,
  type Job,
  type JobsFile,
  type Run,
  type RunsFile,
  type Material,
  type MemoryFile,
  type Report,
  type Message,
  type MessagesFile,
  type Notice,
  type NoticesFile,
  type Suggestion,
  type Todo,
  type TodosFile,
  type Watch,
} from "../schemas/index.js";
import { NOTHING_READ, type CheckJobInput, type CheckRun } from "../assistant/check.js";
import type { QuotaStop } from "../assistant/quota.js";
import {
  briefOutputSchema,
  listOutputSchema,
  type BriefJobInput,
  type BriefRun,
  type ListJobInput,
  type ListRun,
} from "../assistant/material.js";
import {
  alreadyAskedTimeChange,
  askNow,
  buildTimeChangeDraft,
  clipChars,
  nextMonday,
  trimCandidates,
  type TimeChangeDraft,
} from "./attention.js";
import type { Store } from "../store/index.js";
import type { SearchProvider } from "../tools/index.js";
import type { ClockOffset } from "./clock.js";
import {
  ALL_CARDS,
  WHICH,
  acceptNoteCard,
  buildChatInput,
  citedCardSources,
  commitTodoEdit,
  confirmEditCard,
  confirmGoalCard,
  confirmProgressCard,
  confirmTodoCard,
  confirmWatchCard,
  createAutoWatch,
  gateAutoWatch,
  linkAutoWatch,
  nextWatchCheck,
  parseGoalCard,
  parseTodoCard,
  planTodoCard,
  prepareEditCard,
  prepareProgressCard,
  readAllTodosCard,
  readDeleteCard,
  readEditCard,
  readNewsCard,
  readProgressCard,
  readStoredNote,
  readWatchCard,
  readWhichCard,
  settleTodo,
  type ActedData,
  type ChatBuildData,
  type ChatJobInput,
} from "./chat.js";
import {
  buildCheckInput,
  failedRetryNextCheckAt,
  materializeCheckRun,
  moreChangesOf,
  planCheckAttempt,
  type FoundChange,
} from "./check.js";
import { localDate } from "./clock.js";
import { newBriefingId, newId } from "./ids.js";
import { resolveActs } from "./acts.js";
import { asksWhich, fitWatches, mergeEdits, onceNote, refuseUnseen, withoutConfirm, withoutDaily, withoutMemory, withoutUnclear } from "./chat-fix.js";
import { clearEnding, isGoalId, readGoalEndCard, type GoalEnd, type GoalEndData } from "./goal-end.js";
import { pickFrom, saysNo, saysYes } from "./said.js";
import { keepCondition, numberRuleOf } from "./number-rule.js";
import { restUntil } from "./number-schedule.js";
import { settleNumber, type FoundReading, type NumberOutcome } from "./number-watch.js";
import { honestReply, type Claim } from "./honest.js";
import { forgetName, plainDates, withoutSettled } from "./reply-fix.js";
import { sharedWords } from "./match.js";
import {
  EMPTY_MEMORY_MD,
  bareContent,
  deleteLines,
  insertMemory,
  loadForModel,
  memoryBody,
  replaceLine,
} from "./memory-md.js";
import { finishJob, newChatJob, staleJobs } from "./jobs.js";
import {
  addBriefNote,
  buildBriefJobInput,
  buildListJobInput,
  isLiveBriefTodo,
  isScheduledListGoal,
  latestListMaterial,
  shouldCreateReadySuggestion,
  writeBriefMaterial,
  writeListMaterial,
} from "./material.js";
import { enqueue, markDone, markFailed, type EnqueueInput } from "./inbox.js";
import { repeatTimes, repeatToday } from "./repeat.js";
import { DEFAULT_RULES, numbersOn, type Rules } from "./rules.js";
import { duePoints, type DuePoint, type TimerData, type TimerSource } from "./timers.js";
import {
  GoalTransitionError,
  achieveGoal,
  abandonGoal,
  editGoal,
  setGoalDeadline,
} from "./goals.js";
import {
  TodoTransitionError,
  completeTodo,
  deleteTodo,
  moveTodo,
  setTodoDate,
  timeLabel,
  undoDone,
} from "./todos.js";
import { nearLabel } from "./when.js";
import { actOnDecision, askOverdue } from "./decide-act.js";
import { askGoalDue } from "./goal-due.js";
import { createUndoRegistry, type RestoreItem, type UndoRegistry } from "./undo.js";
import { normalizeNextChecks } from "./watch-schedule.js";
import { hitNoticeId, stoppedNotice } from "./watch-view.js";

const ERROR_CHARS = 500;
const REPORT_ID = /^\d{4}-\d{2}-\d{2}-ai$/;
const DATE_KINDS = new Set(["time_change", "overdue", "trim"]);
const AUTO_INFORM = "我会顺便追踪这件事。";
/** 一句话里最多先列几件：新记的、要改的加在一起 */
const CARDS_AT_ONCE = 10;
const NOT_ACTIVE = "这件已经不在进行中了，没有动。";
const autoFull = (max: number): string => `这条先没盯：自动添加的追踪已经有 ${String(max)} 条了。要盯就点「开始追踪」，或者跟我说「盯着」，不占这 ${String(max)} 条。`;
/** 和看板上完成后问的那句一样 */
const ASK_HOW = "怎么样了？";
const PROGRESS_MISSING = "没找到对应的目标，所以没有记进展。告诉我是哪个目标就行。";

const EMPTY_MEMORY: MemoryFile = {
  version: 1,
  nextFactNumber: 1,
  aboutYou: { text: "", savedAt: null },
  items: [],
};

function mergeById<T extends { id: string }>(
  items: readonly T[],
  item: RestoreItem,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
): T[] {
  if (item.before === null) return items.filter((row) => row.id !== item.id);
  const parsed = schema.safeParse(item.before);
  if (!parsed.success) throw new Error("撤销数据无法还原");
  const index = items.findIndex((row) => row.id === item.id);
  if (index < 0) return [...items, parsed.data];
  return items.map((row, position) => (position === index ? parsed.data : row));
}

const DAILY_LIMITS: Limits = {
  maxTurns: 8,
  maxToolCalls: 16,
  maxTotalTokens: 200_000,
  maxDurationMs: 300_000,
};

export interface BriefingJobResult {
  reportId: string | null;
  error?: string;
}

export interface BriefingJobState {
  running: boolean;
  startedAt: string | null;
}

export interface WorkerRules {
  undo: { keepSeconds: number };
  assistant?: Rules["assistant"];
  watch?: Rules["watch"];
  memory?: Rules["memory"];
  trim?: Rules["trim"];
  overdue?: Rules["overdue"];
}

type ChatRun =
  | { ok: true; output: ChatOutput; tokens: number }
  | { ok: false; error: string; tokens: number; busy?: true; down?: true; closed?: true; unsaved?: true; blocked?: QuotaStop };

const CHAT_STUCK = "这句我没想明白，卡住了。";
const CHAT_BUSY = "现在人有点多，我没排上。过一会儿再说一遍就好。";
const CHAT_DOWN = "我这边暂时连不上，这句没接住。过一会儿再说一遍就好。";
const CHAT_UNSAVED = "另一个窗口正好也在说，这句没接住，也没有算进句数。再说一遍就好。";
const CHAT_RESTARTED = "刚才服务重启了，这句没接住。再说一遍就好。";
const CHAT_CLOSED = "Lumi 暂时停用了，我们在处理。看板上的待办和资料照常能看、能改。";
const CHAT_QUOTA_TRIAL = "这次试用聊到这里了。看板上的待办和资料照常能看、能改。";
const CHAT_FAILURES = "今天连不上的次数太多，明天再来。这句没有算进句数，看板上的待办和资料照常能看、能改。";
const CHAT_QUOTA_TODAY = "今天先聊到这里，明天可以接着说。看板上的待办和资料照常能看、能改。";

/** 没答成时说什么：自己的额度不够、对方太忙或用不了，都不是没听懂 */
function chatFailText(result: Record<string, unknown>): string {
  if (result.blocked === "trial") return CHAT_QUOTA_TRIAL;
  if (result.blocked === "today") return CHAT_QUOTA_TODAY;
  if (result.blocked === "failures") return CHAT_FAILURES;
  if (result.closed === true) return CHAT_CLOSED;
  if (result.busy === true) return CHAT_BUSY;
  if (result.unsaved === true) return CHAT_UNSAVED;
  return result.down === true ? CHAT_DOWN : CHAT_STUCK;
}
const CHECK_UNCONFIGURED = "未配置追踪";
const MATERIAL_UNCONFIGURED = "未配置资料";
const READY_HEADLINE = "速览写好了";
const LIST_HEADLINE = "清单整理好了";
const TIME_SENSITIVE_QUERY = /(最新|今天|今日|现在|当前|仍然|仍在|截止|价格|票价|库存|名额|开放|招聘|状态|更新|latest|today|current|deadline|price|available|open|hiring|status|update)/iu;

/** 时间敏感问题即使刚查过也重新检索，避免把短期缓存伪装成实时结果。 */
export function canReuseEvidenceForMaterial(query: string): boolean {
  return !TIME_SENSITIVE_QUERY.test(query.normalize("NFKC"));
}

interface PendingWork {
  kind: "check" | "material";
  targetId: string;
  attempt: 1 | 2;
  retryOf: string | null;
  scheduledFor: string;
}

export interface ClockDrive {
  realNow: () => Date;
  offset: ClockOffset;
  rules: Rules;
  sources: readonly TimerSource[];
  readData: () => TimerData;
  setLastScanMs: (ms: number) => void;
}

export interface WorkerContext {
  store: Store;
  clock: { now(): Date };
  userId: string;
  /** 云端使用真实访客 ID；本地单人模式不传，因而不会启用跨任务证据复用。 */
  evidenceUserId?: string;
  random: () => number;
  redactSecrets?: readonly string[];
  stderr?: (text: string) => void;
  undo?: UndoRegistry;
  /** P-04 传入规则。撤销快照留多久用 undo.keepSeconds。 */
  rules?: WorkerRules;
  clockDrive?: ClockDrive;
  runBriefingJob?: () => Promise<BriefingJobResult>;
  runChat?: (input: ChatJobInput) => Promise<ChatRun>;
  runCheck?: (
    input: CheckJobInput,
    hooks?: {
      onProgress?: (progress: { stage: "search" | "write" | "verify"; pagesRead: number }) => void;
      /** 查到一半用户把这条追踪停掉或移除了 */
      signal?: AbortSignal;
    },
  ) => Promise<CheckRun>;
  runBrief?: (input: BriefJobInput) => Promise<BriefRun>;
  runList?: (input: ListJobInput) => Promise<ListRun>;
  readReport?: (reportId: string) => Report | null;
  runDaily?: (input: {
    deps: CliDeps;
    model: ModelClient;
    search: SearchProvider;
    limits: Limits;
    secrets: readonly string[];
    userId: string;
  }) => Promise<number>;
}

export interface Worker {
  runOnce(): Promise<boolean>;
  kick(): void;
  waitFor(eventId: string, timeoutMs: number): Promise<void>;
  /** 排着队还没开始的检查、备资料：是哪几条追踪、待办或目标 */
  queued(): string[];
  start(): void;
  stop(): void;
  briefingJobState(): BriefingJobState;
  enqueueTimer(point: DuePoint): void;
  /** 服务要停了：正在做的做完，不再开始新的检查和资料 */
  leave(): void;
  /** 停下以后还标着「正在做」的，都是没等到的 */
  settleInterrupted(): void;
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "未知错误";
}

function clip(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    out = out.split(secret).join("***");
  }
  return out;
}

function emptyEvents(): EventsFile {
  return { version: 1, items: [] };
}

export function createWorker(ctx: WorkerContext): Worker {
  const secrets = ctx.redactSecrets ?? [];
  const undo = ctx.undo ?? createUndoRegistry();
  const rules = ctx.rules ?? DEFAULT_RULES;
  let jobState: BriefingJobState = { running: false, startedAt: null };
  let started = false;
  let leaving = false;
  let pumping = false;
  let kickAgain = false;
  /** 看过、没有要做的那一份；内容没变时读出来还是它，不用再翻一遍 */
  let idleFile: EventsFile | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const workQueue: PendingWork[] = [];

  function readEvents(): EventsFile {
    return ctx.store.read("events", eventsFileSchema, emptyEvents());
  }

  function writeEvents(file: EventsFile): void {
    ctx.store.write("events", eventsFileSchema, file);
  }

  function clean(text: string): string {
    return clip(redact(text, secrets), ERROR_CHARS);
  }

  function randomShifted(attempt: number): () => number {
    return () => {
      const raw = ctx.random();
      const base = Number.isFinite(raw) ? raw : 0;
      const shifted = base + attempt / 36;
      return shifted - Math.floor(shifted);
    };
  }

  function appendEvent(input: EnqueueInput): void {
    const now = ctx.clock.now();
    let file = readEvents();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const result = enqueue(file, input, now, randomShifted(attempt));
      const clash = file.items.some((item) => item.id === result.event.id);
      if (!clash && result.created) {
        writeEvents(result.file);
        return;
      }
      file = readEvents();
    }
  }

  function nextOwn(file: EventsFile): Event | null {
    const pending = file.items.filter((item) => item.status === "pending" && item.userId === ctx.userId);
    pending.sort((left, right) => {
      if (left.createdAt < right.createdAt) return -1;
      if (left.createdAt > right.createdAt) return 1;
      if (left.id < right.id) return -1;
      if (left.id > right.id) return 1;
      return 0;
    });
    return pending[0] ?? null;
  }

  function fail(eventId: string, message: string): void {
    const file = readEvents();
    const current = file.items.find((item) => item.id === eventId);
    if (current === undefined || current.status !== "pending") return;
    writeEvents(markFailed(file, eventId, ctx.clock.now(), clean(message)));
  }

  function succeed(eventId: string): void {
    const file = readEvents();
    writeEvents(markDone(file, eventId, ctx.clock.now()));
  }

  function reportFromDisk(date: string): BriefingJobResult {
    const reportId = `${date}-ai`;
    if (!REPORT_ID.test(reportId)) return { reportId: null, error: "晨会日期不合法" };
    let text: string;
    try {
      text = readFileSync(`reports/${reportId}.json`, "utf8");
    } catch (error) {
      if (isEnoent(error)) return { reportId: null, error: "没有读到晨会报告" };
      return { reportId: null, error: errorText(error) };
    }
    try {
      const parsed = reportSchema.safeParse(JSON.parse(text));
      if (!parsed.success) return { reportId: null, error: "晨会报告未通过校验" };
    } catch (error) {
      return { reportId: null, error: errorText(error) };
    }
    return { reportId };
  }

  function startDaily(): Promise<BriefingJobResult> {
    const now = ctx.clock.now();
    const runDaily = ctx.runDaily;
    if (runDaily === undefined) return Promise.resolve({ reportId: null, error: "未配置晨会任务" });
    const deps: CliDeps = {
      env: {},
      stdout: () => {},
      stderr: () => {},
      writeTrace: () => {},
      fetchImpl: globalThis.fetch.bind(globalThis),
      resolveHost: async () => [],
      signal: new AbortController().signal,
      now: () => ctx.clock.now(),
    };
    const model: ModelClient = {
      async complete() {
        return { text: "", toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } };
      },
    };
    const search: SearchProvider = {
      async search() {
        return [];
      },
    };
    const pending = runDaily({
      deps,
      model,
      search,
      limits: DAILY_LIMITS,
      secrets,
      userId: ctx.userId,
    });
    return pending.then(
      () => reportFromDisk(localDate(now)),
      (error: unknown) => ({ reportId: null, error: errorText(error) }),
    );
  }

  function startJob(): Promise<BriefingJobResult> {
    if (ctx.runDaily !== undefined) return startDaily();
    if (ctx.runBriefingJob !== undefined) return ctx.runBriefingJob();
    return Promise.resolve({ reportId: null, error: "未配置晨会任务" });
  }

  function commitJobDone(result: BriefingJobResult): void {
    const reportId =
      typeof result.reportId === "string" && result.reportId.length >= 1 && result.reportId.length <= 20
        ? result.reportId
        : null;
    const error = result.error === undefined ? undefined : clean(result.error);
    const payload =
      error !== undefined && error.length > 0
        ? { job: "briefing" as const, reportId, error }
        : { job: "briefing" as const, reportId };
    appendEvent({ userId: ctx.userId, type: "job_done", payload });
  }

  function reportWatchError(error: unknown): void {
    const message = clean(errorText(error));
    const line = JSON.stringify({
      level: "error",
      run_id: null,
      component: "pa.worker",
      msg: "晨会 job_done 入队失败",
      error: message,
    });
    try {
      ctx.stderr?.(`${line}\n`);
    } catch {
      // 日志输出失败时不再抛,避免变成未处理拒绝。
    }
  }

  function watch(job: Promise<BriefingJobResult>): void {
    let chain = job.then(
      (result) => result,
      (error: unknown) => ({ reportId: null, error: errorText(error) }),
    );
    // 注入的长任务晚两个微任务再入队,本轮 runOnce 不会把它立刻消费掉。
    // runDaily 自己已经多一层 then,不再额外等待。
    const hops = ctx.runDaily === undefined ? 2 : 0;
    for (let hop = 0; hop < hops; hop += 1) {
      chain = chain.then((result) => result);
    }
    void chain
      .then((result) => {
        jobState = { running: false, startedAt: null };
        try {
          commitJobDone(result);
        } catch (error) {
          jobState = { running: false, startedAt: null };
          reportWatchError(error);
        }
        kick();
      })
      .catch((error: unknown) => {
        jobState = { running: false, startedAt: null };
        reportWatchError(error);
      });
  }

  function writeBriefing(reportId: string | null): void {
    const now = ctx.clock.now();
    const date = localDate(now);
    const existing = ctx.store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    const record: Briefing = {
      id: freshBriefingId(date, existing.items.map((item) => item.id)),
      userId: ctx.userId,
      date,
      reportId,
      digestNoticeIds: [],
      askNoticeIds: [],
      createdAt: now.toISOString(),
    };
    ctx.store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [...existing.items, record],
    });
  }

  function freshBriefingId(date: string, taken: readonly string[]): string {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const id = newBriefingId(date, randomShifted(attempt));
      if (!taken.includes(id)) return id;
    }
    return newBriefingId(date, randomShifted(8));
  }

  function readTodos(): TodosFile {
    return ctx.store.read("todos", todosFileSchema, { version: 1, items: [] });
  }

  function ownTodo(todoId: string): { file: TodosFile; todo: Todo } {
    const file = readTodos();
    const todo = file.items.find((item) => item.id === todoId && item.userId === ctx.userId);
    if (todo === undefined) throw new TodoTransitionError("没有这条待办");
    return { file, todo };
  }

  function endWatches(todoId: string, reason: "todo_done" | "todo_deleted", iso: string): Watch[] {
    const file = ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] });
    const before: Watch[] = [];
    const items = file.items.map((watch) => {
      if (watch.userId !== ctx.userId || watch.todoId !== todoId || watch.status !== "active") return watch;
      before.push(structuredClone(watch));
      return { ...watch, status: "ended" as const, endReason: reason, endedAt: iso };
    });
    ctx.store.write("watches", watchesFileSchema, { version: 1, items });
    return before;
  }

  function removeMaterials(todoId: string): Material[] {
    const file = ctx.store.read("materials", materialsFileSchema, { version: 1, items: [] });
    const before = file.items
      .filter((item) => item.userId === ctx.userId && item.todoId === todoId)
      .map((item) => structuredClone(item));
    const items = file.items.filter((item) => item.userId !== ctx.userId || item.todoId !== todoId);
    ctx.store.write("materials", materialsFileSchema, { version: 1, items });
    return before;
  }

  function expireSuggestions(todoId: string): Suggestion[] {
    const file = ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] });
    const before: Suggestion[] = [];
    const items = file.items.map((item) => {
      if (item.userId !== ctx.userId || item.todoId !== todoId) return item;
      if (item.status !== "queued" && item.status !== "shown") return item;
      before.push(structuredClone(item));
      return { ...item, status: "expired" as const };
    });
    ctx.store.write("suggestions", suggestionsFileSchema, { version: 1, items });
    return before;
  }

  /** 返回改动前的卡片,撤销时放回去 */
  function resolveDateSuggestions(todoId: string, iso: string): Suggestion[] {
    const file = ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] });
    const before: Suggestion[] = [];
    const items = file.items.map((item) => {
      if (item.userId !== ctx.userId || item.todoId !== todoId) return item;
      if (item.status !== "queued" && item.status !== "shown") return item;
      if (!DATE_KINDS.has(item.kind)) return item;
      before.push(item);
      return { ...item, status: "resolved" as const, resolution: "changed" as const, resolvedAt: iso };
    });
    ctx.store.write("suggestions", suggestionsFileSchema, { version: 1, items });
    return before;
  }

  function remember(undoId: string | null, text: string, restore: RestoreItem[], now: Date): void {
    undo.record({
      id: undoId ?? newId("u", ctx.random),
      text,
      expiresAt: now.getTime() + rules.undo.keepSeconds * 1000,
      restore,
    }, now.getTime());
  }

  function applyRestore(item: RestoreItem): void {
    if (item.store === "todos") {
      const file = readTodos();
      ctx.store.write("todos", todosFileSchema, { version: 1, items: mergeById(file.items, item, todoSchema) });
      return;
    }
    if (item.store === "watches") {
      const file = ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] });
      ctx.store.write("watches", watchesFileSchema, { version: 1, items: mergeById(file.items, item, watchSchema) });
      return;
    }
    if (item.store === "materials") {
      const file = ctx.store.read("materials", materialsFileSchema, { version: 1, items: [] });
      ctx.store.write("materials", materialsFileSchema, { version: 1, items: mergeById(file.items, item, materialSchema) });
      return;
    }
    if (item.store === "suggestions") {
      const file = ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] });
      ctx.store.write("suggestions", suggestionsFileSchema, {
        version: 1,
        items: mergeById(file.items, item, suggestionSchema),
      });
      return;
    }
    if (item.store === "notices") {
      const file = readNotices();
      ctx.store.write("notices", noticesFileSchema, { version: file.version, items: mergeById(file.items, item, noticeSchema) });
      return;
    }
    if (item.store === "goals") {
      const file = ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] });
      ctx.store.write("goals", goalsFileSchema, { version: 1, items: mergeById(file.items, item, goalSchema) });
      return;
    }
    if (item.store === "memory_md") {
      const before = typeof item.before === "string" ? item.before : EMPTY_MEMORY_MD;
      writeMemoryText(before);
      return;
    }
    const memory = ctx.store.read("memory", memoryFileSchema, EMPTY_MEMORY);
    ctx.store.write("memory", memoryFileSchema, { ...memory, items: mergeById(memory.items, item, memoryFactSchema) });
  }

  function watchRestore(watches: readonly Watch[]): RestoreItem[] {
    return watches.map((watch) => ({ store: "watches", id: watch.id, before: watch }));
  }

  function suggestionRestore(suggestions: readonly Suggestion[]): RestoreItem[] {
    return suggestions.map((suggestion) => ({ store: "suggestions", id: suggestion.id, before: suggestion }));
  }

  /** 标完成，连同它的追踪和建议；返回撤销要放回去的 */
  function finishTodo(todo: Todo, now: Date): RestoreItem[] {
    const before = structuredClone(todo);
    ctx.store.write("todos", todosFileSchema, completeTodo(readTodos(), todo.id, now));
    const watches = endWatches(todo.id, "todo_done", now.toISOString());
    return [{ store: "todos", id: todo.id, before }, ...watchRestore(watches), ...suggestionRestore(expireSuggestions(todo.id))];
  }

  function removeTodo(todo: Todo, now: Date): RestoreItem[] {
    const before = structuredClone(todo);
    ctx.store.write("todos", todosFileSchema, deleteTodo(readTodos(), todo.id, now));
    const watches = endWatches(todo.id, "todo_deleted", now.toISOString());
    const materials = removeMaterials(todo.id);
    return [
      { store: "todos", id: todo.id, before },
      ...watchRestore(watches),
      ...materials.map((material) => ({ store: "materials" as const, id: material.id, before: material })),
      ...suggestionRestore(expireSuggestions(todo.id)),
    ];
  }

  /** 重复的事完成一次，还挂着的提醒一起收起 */
  function tickTodo(todo: Todo, now: Date): RestoreItem[] {
    const before = structuredClone(todo);
    const today = localDate(now);
    const count = todo.repeatLog !== null && todo.repeatLog.date === today ? todo.repeatLog.count + 1 : 1;
    const next: Todo = { ...todo, repeatLog: { date: today, count }, lastTouchedAt: now.toISOString() };
    const file = readTodos();
    ctx.store.write("todos", todosFileSchema, { version: file.version, items: file.items.map((item) => (item.id === todo.id ? next : item)) });
    const notices = readNotices();
    const open = notices.items.filter((item) => item.userId === ctx.userId && item.todoId === todo.id && item.kind === "repeat" && item.dismissedAt === null);
    if (open.length > 0) {
      ctx.store.write("notices", noticesFileSchema, {
        version: notices.version,
        items: notices.items.map((item) => (open.includes(item) ? { ...item, dismissedAt: now.toISOString() } : item)),
      });
    }
    return [{ store: "todos", id: todo.id, before }, ...open.map((item) => ({ store: "notices" as const, id: item.id, before: item }))];
  }

  /** 停一条追踪；正在查的也一起停 */
  function endWatch(watch: Watch, endReason: "stopped" | "removed", now: Date): RestoreItem[] {
    const before = structuredClone(watch);
    const next = watchSchema.safeParse({ ...watch, status: "ended", endReason, endedAt: now.toISOString() });
    if (!next.success) throw new Error("追踪未通过校验");
    writeWatch(next.data);
    stopChecking(watch.id);
    return watchRestore([before]);
  }

  /** 在对话里撤销的，那条消息也要写明 */
  function markUndone(undoId: string): void {
    const message = readMessages().items.find(
      (item) => item.userId === ctx.userId && (item.card?.kind === "acted" || item.card?.kind === "delete") && isRecord(item.card.data) && item.card.data.undoId === undoId,
    );
    if (message === undefined || message.card === null) return;
    replaceMessage({ ...message, card: { ...message.card, status: "declined" } });
  }

  function handleTodo(event: Event): boolean {
    const now = ctx.clock.now();
    const iso = now.toISOString();
    if (event.type === "todo_done") {
      const { todo } = ownTodo(event.payload.todoId);
      remember(event.payload.undoId, `已完成「${todo.title}」`, finishTodo(todo, now), now);
      succeed(event.id);
      return true;
    }
    if (event.type === "todo_undo") {
      const { file, todo } = ownTodo(event.payload.todoId);
      ctx.store.write("todos", todosFileSchema, undoDone(file, todo.id, now));
      succeed(event.id);
      return true;
    }
    if (event.type === "todo_edit") {
      const { file, todo } = ownTodo(event.payload.todoId);
      const goals = ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items;
      ctx.store.write("todos", todosFileSchema, commitTodoEdit(file, todo, event.payload.fields, goals, ctx.userId, now));
      succeed(event.id);
      return true;
    }
    if (event.type === "todo_reorder") {
      const { file, todo } = ownTodo(event.payload.todoId);
      ctx.store.write("todos", todosFileSchema, moveTodo(file, todo.id, event.payload.toIndex, now));
      succeed(event.id);
      return true;
    }
    if (event.type === "todo_delete") {
      const { todo } = ownTodo(event.payload.todoId);
      remember(event.payload.undoId, `已删除「${todo.title}」`, removeTodo(todo, now), now);
      succeed(event.id);
      return true;
    }
    if (event.type === "date_change") {
      if (event.payload.target.kind !== "todo") return false;
      const { date, time, undoId = null } = event.payload;
      const { file, todo } = ownTodo(event.payload.target.id);
      const beforeTodo = structuredClone(todo);
      ctx.store.write("todos", todosFileSchema, settleTodo(setTodoDate(file, todo.id, date, time, now), beforeTodo, now));
      const cards = resolveDateSuggestions(todo.id, iso);
      if (undoId !== null) remember(undoId, `「${todo.title}」改到${nearLabel(date, time, now)}`, [
        { store: "todos", id: todo.id, before: beforeTodo },
        ...cards.map((card) => ({ store: "suggestions" as const, id: card.id, before: card })),
      ], now);
      succeed(event.id);
      return true;
    }
    if (event.type === "undo") {
      const entry = undo.take(event.payload.undoId, now.getTime());
      if (entry !== null) {
        try {
          for (const item of entry.restore) applyRestore(item);
          markUndone(entry.id);
        } catch (error) {
          undo.record(entry);
          throw error;
        }
      }
      succeed(event.id);
      return true;
    }
    return false;
  }

  function readNotices(): NoticesFile {
    return ctx.store.read("notices", noticesFileSchema, { version: 1, items: [] });
  }

  function findOwnTodo(todoId: string | null): Todo | null {
    if (todoId === null) return null;
    const todo = readTodos().items.find((item) => item.id === todoId && item.userId === ctx.userId);
    return todo ?? null;
  }

  function hhmm(date: Date): string {
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }

  function freshNotice(partial: Omit<Notice, "id">, taken: readonly string[]): Notice {
    const used = new Set(taken);
    for (let attempt = 0; attempt < 64; attempt += 1) {
      let step = attempt + used.size * 64;
      const id = newId("n", () => {
        step += 1;
        const raw = ctx.random();
        const base = Number.isFinite(raw) ? raw : 0;
        const mixed = base + step * 0.173;
        return mixed - Math.floor(mixed);
      });
      if (used.has(id)) continue;
      const parsed = noticeSchema.safeParse({ ...partial, id });
      if (!parsed.success) throw new Error("提醒未通过校验");
      return parsed.data;
    }
    throw new Error("提醒编号冲突");
  }

  function applyDue(point: DuePoint): void {
    const todo = findOwnTodo(point.targetId);
    if (todo === null || todo.status !== "open") return;
    const nowIso = ctx.clock.now().toISOString();
    if (point.kind === "remind") {
      if (todo.kind !== "once") return;
      const at = new Date(point.scheduledFor);
      const label = timeLabel(todo, localDate(at), hhmm(at));
      const title = clip(label === null ? `「${todo.title}」` : `「${todo.title}」 · ${label.text}`, 60);
      const file = readNotices();
      const notice = freshNotice(
        {
          userId: ctx.userId,
          kind: "remind",
          todoId: todo.id,
          scheduledFor: point.scheduledFor,
          title,
          createdAt: nowIso,
          dismissedAt: null,
        },
        file.items.map((item) => item.id),
      );
      ctx.store.write("notices", noticesFileSchema, { version: file.version, items: [...file.items, notice] });
      return;
    }
    if (point.kind !== "repeat" || todo.kind !== "repeat" || todo.repeat === null) return;
    const file = readNotices();
    const items = file.items.map((item) => {
      if (item.userId !== ctx.userId || item.todoId !== todo.id || item.kind !== "repeat" || item.dismissedAt !== null) {
        return item;
      }
      return { ...item, dismissedAt: point.scheduledFor };
    });
    if (repeatToday(todo, localDate(ctx.clock.now())).state === "achieved") {
      ctx.store.write("notices", noticesFileSchema, { version: file.version, items });
      return;
    }
    const notice = freshNotice(
      {
        userId: ctx.userId,
        kind: "repeat",
        todoId: todo.id,
        scheduledFor: point.scheduledFor,
        title: clip(`该做「${todo.title}」了`, 60),
        createdAt: nowIso,
        dismissedAt: null,
      },
      items.map((item) => item.id),
    );
    ctx.store.write("notices", noticesFileSchema, { version: file.version, items: [...items, notice] });
  }

  function moveClock(targetMs: number): void {
    const drive = ctx.clockDrive;
    if (drive === undefined) return;
    const offsetMs = Math.trunc(targetMs - drive.realNow().getTime());
    drive.offset.set(offsetMs);
    ctx.store.write("clock", clockFileSchema, { version: 1, offsetMs });
  }

  function handleClock(action: "plus_day" | "next_due" | "reset"): void {
    const drive = ctx.clockDrive;
    if (drive === undefined) return;
    const nowMs = ctx.clock.now().getTime();
    let cursorMs: number;
    if (action === "reset") {
      drive.offset.set(0);
      ctx.store.write("clock", clockFileSchema, { version: 1, offsetMs: 0 });
      cursorMs = drive.realNow().getTime();
    } else if (action === "next_due") {
      const points = duePoints(drive.sources, drive.readData(), nowMs, nowMs + 30 * 86_400_000, drive.rules);
      const next = points[0];
      if (next === undefined) return;
      const at = new Date(next.scheduledFor).getTime();
      moveClock(at);
      for (const point of points) {
        if (point.scheduledFor !== next.scheduledFor) break;
        dispatchDue(point);
      }
      cursorMs = at;
    } else {
      const nextMs = nowMs + 86_400_000;
      const points = duePoints(drive.sources, drive.readData(), nowMs, nextMs, drive.rules);
      for (const point of points) {
        moveClock(new Date(point.scheduledFor).getTime());
        dispatchDue(point);
      }
      moveClock(nextMs);
      cursorMs = nextMs;
    }
    drive.setLastScanMs(cursorMs);
    rollWatchSchedule(cursorMs);
  }

  /** 「到了」那条点掉：编号和追踪记录是一对 */
  function dismissHit(noticeId: string): boolean {
    const file = readRuns();
    const run = file.items.find((item) => item.userId === ctx.userId && hitNoticeId(item) === noticeId);
    if (run?.number === undefined) return false;
    const number = { ...run.number, seen: true as const };
    ctx.store.write("runs", runsFileSchema, { version: 1, items: file.items.map((item) => (item.id === run.id ? { ...item, number } : item)) });
    return true;
  }

  function dismissNotice(noticeId: string, at: string): void {
    const file = readNotices();
    const notice = file.items.find((item) => item.id === noticeId && item.userId === ctx.userId);
    if (notice === undefined) throw new Error("没有这条提醒");
    ctx.store.write("notices", noticesFileSchema, {
      version: file.version,
      items: file.items.map((item) => (item.id === notice.id ? { ...item, dismissedAt: at } : item)),
    });
  }

  function dispatchDue(point: DuePoint): void {
    if (point.kind === "watch" || point.kind === "trim" || point.kind === "overdue" || point.kind === "brief" || point.kind === "list") {
      enqueueTimer(point);
      return;
    }
    applyDue(point);
  }

  function readWatchesFile() {
    return ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] });
  }

  function numberRest(watch: Watch): string | null {
    return restUntil(watch, readRuns().items, chatRules().watch, ctx.clock.now());
  }

  function rollWatchSchedule(cursorMs: number): void {
    const file = readWatchesFile();
    const updates = normalizeNextChecks({
      watches: file.items,
      userId: ctx.userId,
      now: ctx.clock.now(),
      cursorMs,
      checkAt: chatRules().watch.checkAt,
      restUntil: numberRest,
    });
    if (updates.length === 0) return;
    const nextById = new Map(updates.map((item) => [item.id, item.nextCheckAt]));
    ctx.store.write("watches", watchesFileSchema, {
      version: file.version,
      items: file.items.map((item) => {
        const nextCheckAt = nextById.get(item.id);
        return nextCheckAt === undefined ? item : { ...item, nextCheckAt };
      }),
    });
  }

  function ownActiveWatch(watchId: string | null): Watch | null {
    if (watchId === null) return null;
    const watch = readWatchesFile().items.find((item) => item.id === watchId && item.userId === ctx.userId);
    if (watch === undefined || watch.status !== "active") return null;
    return watch;
  }

  function writeWatch(next: Watch): void {
    const parsed = watchSchema.safeParse(next);
    if (!parsed.success) throw new Error("追踪未通过校验");
    const file = readWatchesFile();
    ctx.store.write("watches", watchesFileSchema, {
      version: file.version,
      items: file.items.map((item) => (item.id === parsed.data.id ? parsed.data : item)),
    });
  }

  function readRuns(): RunsFile {
    return ctx.store.read("runs", runsFileSchema, { version: 1, items: [] });
  }

  function latestRun(watchId: string): Run | undefined {
    const runs = readRuns().items.filter((item) => item.userId === ctx.userId && item.watchId === watchId);
    runs.sort((left, right) => {
      if (left.createdAt < right.createdAt) return 1;
      if (left.createdAt > right.createdAt) return -1;
      if (left.id < right.id) return 1;
      if (left.id > right.id) return -1;
      return 0;
    });
    return runs[0];
  }

  function runningBackground(): Job | null {
    return (
      readJobs().items.find(
        (job) =>
          job.userId === ctx.userId &&
          (job.kind === "check" || job.kind === "material") &&
          job.status === "running",
      ) ?? null
    );
  }

  function enqueueWork(item: PendingWork): void {
    if (workQueue.some((queued) => queued.kind === item.kind && queued.targetId === item.targetId)) return;
    const running = runningBackground();
    if (running !== null && running.kind === item.kind && running.targetId === item.targetId) return;
    workQueue.push(item);
    workQueue.sort((left, right) => {
      if (left.scheduledFor < right.scheduledFor) return -1;
      if (left.scheduledFor > right.scheduledFor) return 1;
      return 0;
    });
  }

  function freshRunId(taken: ReadonlySet<string>): string {
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const id = newId("r", randomShifted(attempt + taken.size));
      if (!taken.has(id)) return id;
    }
    throw new Error("无法分配追踪记录编号");
  }

  function checkErrorText(error: string): string {
    const clipped = clip(error, ERROR_CHARS);
    return clipped.length === 0 ? "检查失败" : clipped;
  }

  function blockedOf(result: CheckRun | BriefRun | ListRun): { blocked?: QuotaStop; ended?: true } {
    if (result.ok) return {};
    if (result.ended === true) return { ended: true };
    return result.blocked === undefined ? {} : { blocked: result.blocked };
  }

  /** 额度不够停下的记一条，页面照它说明；没被拦下就把旧的去掉 */
  function noteStop(targetId: string, raw: Record<string, unknown>, at: string): boolean {
    // 今天坏的次数太多，也是明天接着查；存成 today，旧版本也认得
    const reason = raw.blocked === "failures" ? "today" : raw.blocked === "trial" || raw.blocked === "today" ? raw.blocked : null;
    const file = ctx.store.read("stops", stopsFileSchema, { version: 1, items: [] });
    const others = file.items.filter((item) => item.userId !== ctx.userId || item.targetId !== targetId);
    if (reason !== null) {
      ctx.store.write("stops", stopsFileSchema, { version: 1, items: [...others, { userId: ctx.userId, targetId, reason, at }] });
    } else if (others.length !== file.items.length) {
      ctx.store.write("stops", stopsFileSchema, { version: 1, items: others });
    }
    return reason !== null;
  }

  function commitCheckDone(jobId: string, retryOf: string | null, result: CheckRun, input: CheckJobInput): void {
    const watch = readWatchesFile().items.find((item) => item.id === input.watchId && item.userId === ctx.userId);
    const more = result.ok && watch !== undefined ? moreChangesOf(result.output, watch, input.others) : [];
    // 多出来的那几处放在旁边：旧版本照旧读 output
    const output = result.ok ? { outcome: result.output.outcome, timeChange: result.output.timeChange, body: result.output.body } : null;
    const error = result.ok ? null : checkErrorText(result.error);
    const payload = {
      job: "check" as const,
      jobId,
      ok: result.ok,
      result: {
        output,
        sources: result.ok ? result.sources : [],
        tokens: result.tokens,
        retryOf,
        ...(more.length === 0 ? {} : { more }),
        ...(result.ok && result.empty === true ? { empty: true } : {}),
        ...(result.ok && result.readings !== undefined ? { readings: result.readings } : {}),
        ...blockedOf(result),
      },
      error,
    };
    appendEvent({ userId: ctx.userId, type: "job_done", payload });
  }

  function reportCheckError(error: unknown): void {
    const message = clean(errorText(error));
    const line = JSON.stringify({
      level: "error",
      run_id: null,
      component: "pa.worker",
      msg: "追踪 job_done 入队失败",
      error: message,
    });
    try {
      ctx.stderr?.(`${line}\n`);
    } catch {
      // 日志输出失败时不再抛,避免变成未处理拒绝。
    }
  }

  function watchCheck(jobId: string, retryOf: string | null, job: Promise<CheckRun>, input: CheckJobInput): void {
    let chain = job.then(
      (result) => result,
      (error: unknown) => ({ ok: false as const, error: errorText(error), tokens: 0 }),
    );
    for (let hop = 0; hop < 2; hop += 1) {
      chain = chain.then((result) => result);
    }
    void chain
      .then((result) => {
        try {
          commitCheckDone(jobId, retryOf, result, input);
        } catch (error) {
          reportCheckError(error);
        }
        kick();
      })
      .catch((error: unknown) => {
        reportCheckError(error);
      });
  }

  /** 正在查的那几次；停掉或移除追踪时用它叫停，不再往下花钱 */
  const checking = new Map<string, { watchId: string; controller: AbortController }>();

  function stopChecking(watchId: string): void {
    for (const item of checking.values()) if (item.watchId === watchId) item.controller.abort();
  }

  function launchCheck(jobId: string, retryOf: string | null, input: CheckJobInput): void {
    const controller = new AbortController();
    checking.set(jobId, { watchId: input.watchId ?? "", controller });
    const hooks = {
      signal: controller.signal,
      onProgress(progress: { stage: "search" | "write" | "verify"; pagesRead: number }): void {
        try {
          appendEvent({
            userId: ctx.userId,
            type: "job_progress",
            payload: { jobId, stage: progress.stage, pagesRead: progress.pagesRead },
          });
          kick();
        } catch {
          // 进度回调失败不影响检查。
        }
      },
    };
    let pending: Promise<CheckRun>;
    try {
      const run = ctx.runCheck;
      pending =
        run === undefined
          ? Promise.resolve({ ok: false, error: CHECK_UNCONFIGURED, tokens: 0 })
          : Promise.resolve(run(input, hooks));
    } catch (error) {
      pending = Promise.resolve({ ok: false, error: errorText(error), tokens: 0 });
    }
    watchCheck(jobId, retryOf, pending, input);
  }

  function beginCheck(watch: Watch, attempt: 1 | 2, retryOf: string | null): void {
    const now = ctx.clock.now();
    const iso = now.toISOString();
    const jobs = readJobs();
    const jobId = allocate("j", new Set(jobs.items.map((item) => item.id)));
    const job: Job = {
      id: jobId,
      userId: ctx.userId,
      kind: "check",
      status: "running",
      progress: { stage: "search", pagesRead: 0 },
      messageId: null,
      targetId: watch.id,
      attempt,
      startedAt: iso,
      endedAt: null,
      tokens: 0,
    };
    ctx.store.write("jobs", jobsFileSchema, { version: 1, items: [...jobs.items, job] });
    const input: CheckJobInput = {
      ...buildCheckInput(watch, readTodos().items, readGoals().items, localDate(now), numbersOn(chatRules())),
      jobId,
      watchId: watch.id,
      ...(ctx.evidenceUserId === undefined
        ? {}
        : {
            reuse: {
              scope: { userId: ctx.evidenceUserId, targetId: watch.id, workflowId: jobId },
              mode: "refresh" as const,
              maxAgeMs: 15 * 60_000,
              minimumSources: 2,
            },
          }),
    };
    launchCheck(jobId, retryOf, input);
  }

  function pumpQueue(): void {
    if (leaving || runningBackground() !== null) return;
    while (workQueue.length > 0) {
      const next = workQueue.shift();
      if (next === undefined) return;
      if (next.kind === "check") {
        const watch = ownActiveWatch(next.targetId);
        if (watch === null) continue;
        beginCheck(watch, next.attempt, next.retryOf);
        return;
      }
      if (next.targetId.startsWith("g_")) {
        const goal = findOwnGoal(next.targetId);
        const when = ctx.clock.now().getTime();
        if (goal === null || !isScheduledListGoal(goal, readWatchesFile().items, readMaterials(), when)) continue;
        if (!beginList(goal)) continue;
        return;
      }
      const todo = findOwnTodo(next.targetId);
      if (todo === null || !isLiveBriefTodo(todo, readWatchesFile().items)) continue;
      if (!beginMaterial(todo)) continue;
      return;
    }
  }

  function handleWatchDue(payload: { targetId: string | null; scheduledFor: string }): void {
    const current = payload.targetId === null
      ? null
      : readWatchesFile().items.find((item) => item.id === payload.targetId && item.userId === ctx.userId);
    if (current === undefined || current === null || current.status !== "active") return;
    const now = ctx.clock.now();
    const today = localDate(now);
    if (current.until !== null && current.until < today) {
      writeWatch({ ...current, status: "ended", endReason: "expired", endedAt: now.toISOString() });
      return;
    }
    const rest = numberRest(current);
    if (rest !== null) {
      writeWatch({ ...current, nextCheckAt: rest });
      return;
    }
    const book = chatRules();
    const updated = { ...current, nextCheckAt: nextWatchCheck(now, book.watch.checkAt) };
    writeWatch(updated);
    const plan = planCheckAttempt(latestRun(current.id));
    if (leaving || runningBackground() !== null) {
      enqueueWork({
        kind: "check",
        targetId: current.id,
        attempt: plan.attempt,
        retryOf: plan.retryOf,
        scheduledFor: payload.scheduledFor,
      });
      return;
    }
    beginCheck(updated, plan.attempt, plan.retryOf);
  }

  function findBrief(todoId: string): Material | null {
    return (
      ctx.store
        .read("materials", materialsFileSchema, { version: 1, items: [] })
        .items.find((item) => item.userId === ctx.userId && item.todoId === todoId && item.type === "brief") ?? null
    );
  }

  function readBriefSources(value: unknown): Material["sources"] | null {
    if (!Array.isArray(value)) return null;
    const sources: Material["sources"] = [];
    for (const item of value) {
      const parsed = sourceSchema.safeParse(item);
      if (!parsed.success) return null;
      sources.push(parsed.data);
    }
    return sources;
  }

  function beginMaterial(todo: Todo): boolean {
    const now = ctx.clock.now();
    const iso = now.toISOString();
    const jobs = readJobs();
    const jobId = allocate("j", new Set(jobs.items.map((item) => item.id)));
    const assembled = buildBriefJobInput({
      jobId,
      today: localDate(now),
      todo,
      watches: readWatchesFile().items,
      goals: readGoals().items,
      rules: chatRules(),
    });
    if (assembled === null) return false;
    const watch = readWatchesFile().items.find(
      (item) =>
        item.userId === ctx.userId &&
        item.todoId === todo.id &&
        item.status === "active" &&
        item.query === assembled.query,
    );
    const sourceRun = watch === undefined ? undefined : latestRun(watch.id);
    const input: BriefJobInput =
      ctx.evidenceUserId === undefined ||
      watch === undefined ||
      sourceRun?.status !== "ok" ||
      sourceRun.jobId === null ||
      !canReuseEvidenceForMaterial(assembled.query)
        ? assembled
        : {
            ...assembled,
            reuse: {
              scope: { userId: ctx.evidenceUserId, targetId: watch.id, workflowId: sourceRun.jobId },
              mode: "reuse_if_fresh",
              maxAgeMs: 15 * 60_000,
              minimumSources: 2,
            },
          };
    const job: Job = {
      id: jobId,
      userId: ctx.userId,
      kind: "material",
      status: "running",
      progress: { stage: "search", pagesRead: 0 },
      messageId: null,
      targetId: todo.id,
      attempt: 1,
      startedAt: iso,
      endedAt: null,
      tokens: 0,
    };
    ctx.store.write("jobs", jobsFileSchema, { version: 1, items: [...jobs.items, job] });
    launchBrief(jobId, input);
    return true;
  }

  function launchBrief(jobId: string, input: BriefJobInput): void {
    let pending: Promise<BriefRun>;
    try {
      const run = ctx.runBrief;
      pending =
        run === undefined
          ? Promise.resolve({ ok: false, error: MATERIAL_UNCONFIGURED, tokens: 0 })
          : Promise.resolve(run(input));
    } catch (error) {
      pending = Promise.resolve({ ok: false, error: errorText(error), tokens: 0 });
    }
    watchBrief(jobId, pending);
  }

  function watchBrief(jobId: string, job: Promise<BriefRun>): void {
    let chain = job.then(
      (result) => result,
      (error: unknown) => ({ ok: false as const, error: errorText(error), tokens: 0 }),
    );
    for (let hop = 0; hop < 2; hop += 1) {
      chain = chain.then((result) => result);
    }
    void chain
      .then((result) => {
        try {
          commitBriefDone(jobId, result);
        } catch (error) {
          reportCheckError(error);
        }
        kick();
      })
      .catch((error: unknown) => {
        reportCheckError(error);
      });
  }

  function commitBriefDone(jobId: string, result: BriefRun): void {
    const error = result.ok ? null : checkErrorText(result.error);
    appendEvent({
      userId: ctx.userId,
      type: "job_done",
      payload: {
        job: "material",
        jobId,
        ok: result.ok,
        result: {
          output: result.ok ? result.output : null,
          sources: result.ok ? result.sources : [],
          tokens: result.tokens,
          ...blockedOf(result),
        },
        error,
      },
    });
  }

  function handleBriefDue(payload: { targetId: string | null; scheduledFor: string }): void {
    const todo = findOwnTodo(payload.targetId);
    if (todo === null || !isLiveBriefTodo(todo, readWatchesFile().items)) return;
    if (leaving || runningBackground() !== null) {
      enqueueWork({
        kind: "material",
        targetId: todo.id,
        attempt: 1,
        retryOf: null,
        scheduledFor: payload.scheduledFor,
      });
      return;
    }
    beginMaterial(todo);
  }

  function readMaterials(): Material[] {
    return ctx.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items;
  }

  function findOwnGoal(goalId: string | null): Goal | null {
    if (goalId === null) return null;
    const goal = readGoals().items.find((item) => item.id === goalId && item.userId === ctx.userId);
    return goal ?? null;
  }

  function beginList(goal: Goal): boolean {
    const now = ctx.clock.now();
    const iso = now.toISOString();
    const jobs = readJobs();
    const jobId = allocate("j", new Set(jobs.items.map((item) => item.id)));
    const assembled = buildListJobInput({
      jobId,
      today: localDate(now),
      goal,
      watches: readWatchesFile().items,
      rules: chatRules(),
    });
    if (assembled === null) return false;
    const job: Job = {
      id: jobId,
      userId: ctx.userId,
      kind: "material",
      status: "running",
      progress: { stage: "search", pagesRead: 0 },
      messageId: null,
      targetId: goal.id,
      attempt: 1,
      startedAt: iso,
      endedAt: null,
      tokens: 0,
    };
    ctx.store.write("jobs", jobsFileSchema, { version: 1, items: [...jobs.items, job] });
    launchList(jobId, assembled);
    return true;
  }

  function launchList(jobId: string, input: ListJobInput): void {
    let pending: Promise<ListRun>;
    try {
      const run = ctx.runList;
      pending =
        run === undefined
          ? Promise.resolve({ ok: false, error: MATERIAL_UNCONFIGURED, tokens: 0 })
          : Promise.resolve(run(input));
    } catch (error) {
      pending = Promise.resolve({ ok: false, error: errorText(error), tokens: 0 });
    }
    watchList(jobId, pending);
  }

  function watchList(jobId: string, job: Promise<ListRun>): void {
    let chain = job.then(
      (result) => result,
      (error: unknown) => ({ ok: false as const, error: errorText(error), tokens: 0 }),
    );
    for (let hop = 0; hop < 2; hop += 1) {
      chain = chain.then((result) => result);
    }
    void chain
      .then((result) => {
        try {
          commitListDone(jobId, result);
        } catch (error) {
          reportCheckError(error);
        }
        kick();
      })
      .catch((error: unknown) => {
        reportCheckError(error);
      });
  }

  function commitListDone(jobId: string, result: ListRun): void {
    const error = result.ok ? null : checkErrorText(result.error);
    appendEvent({
      userId: ctx.userId,
      type: "job_done",
      payload: {
        job: "material",
        jobId,
        ok: result.ok,
        result: {
          output: result.ok ? result.output : null,
          sources: result.ok ? result.sources : [],
          tokens: result.tokens,
          ...blockedOf(result),
        },
        error,
      },
    });
  }

  function handleListDue(payload: { targetId: string | null; scheduledFor: string }): void {
    const goal = findOwnGoal(payload.targetId);
    const at = new Date(payload.scheduledFor).getTime();
    const when = Number.isFinite(at) ? at : ctx.clock.now().getTime();
    if (goal === null || !isScheduledListGoal(goal, readWatchesFile().items, readMaterials(), when)) return;
    if (leaving || runningBackground() !== null) {
      enqueueWork({
        kind: "material",
        targetId: goal.id,
        attempt: 1,
        retryOf: null,
        scheduledFor: payload.scheduledFor,
      });
      return;
    }
    beginList(goal);
  }

  function queueBriefRewrite(run: Run, now: Date): void {
    if (run.status !== "ok" || run.outcome !== "relevant") return;
    const watch = readWatchesFile().items.find((item) => item.id === run.watchId && item.userId === ctx.userId);
    if (watch === undefined || watch.todoId === null) return;
    if (findBrief(watch.todoId) === null) return;
    const scheduledFor = now.toISOString();
    appendEvent({
      userId: ctx.userId,
      type: "timer_due",
      payload: { kind: "brief", targetId: watch.todoId, scheduledFor },
      dedupeKey: timerDedupeKey("brief", watch.todoId, scheduledFor),
    });
  }

  function readRetryOf(value: unknown): string | null {
    if (typeof value !== "string") return null;
    return /^r_[a-z0-9]{12}$/.test(value) ? value : null;
  }

  function readSuggestions() {
    return ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] });
  }

  /** 查到几处改期问几处：每件待办一组，同一件的几个新时间一起问 */
  function addTimeChanges(run: Run, more: readonly FoundChange[], now: Date): void {
    if (run.status !== "ok") return;
    const linked = readWatchesFile().items.find((item) => item.id === run.watchId && item.userId === ctx.userId)?.todoId ?? null;
    const changes = [...(linked === null || run.timeChange === null ? [] : [{ todoId: linked, ...run.timeChange }]), ...more];
    for (const todoId of new Set(changes.map((change) => change.todoId))) {
      askNewTimes(run, todoId, changes.filter((change) => change.todoId === todoId), todoId === linked, now);
    }
  }

  function askNewTimes(run: Run, todoId: string, changes: readonly FoundChange[], linked: boolean, now: Date): void {
    const todo = findOwnTodo(todoId);
    if (todo === null) return;
    const file = readSuggestions();
    const drafts: TimeChangeDraft[] = [];
    for (const { date, time } of changes) {
      const draft = buildTimeChangeDraft(todo, run, now, { date, time }, linked);
      if (draft === null || drafts.some((item) => item.proposedDate === date && item.proposedTime === time)) continue;
      drafts.push(draft);
    }
    const fresh = drafts.filter((draft) => !alreadyAskedTimeChange(file.items, ctx.userId, todo.id, draft.proposedDate, draft.proposedTime));
    if (fresh.length === 0) return;
    const items: Suggestion[] = file.items.map((item) => {
      if (item.userId !== ctx.userId || item.todoId !== todo.id || (item.kind !== "time_change" && item.kind !== "overdue")) return item;
      if (item.status !== "queued" && item.status !== "shown") return item;
      // 这次又查到的那个时间还作数，留着和新的一起问
      if (item.kind === "time_change" && drafts.some((draft) => draft.proposedDate === item.proposedDate && draft.proposedTime === item.proposedTime)) return item;
      return { ...item, status: "expired" as const };
    });
    const placed = askNow(now);
    for (const draft of fresh) {
      const parsed = suggestionSchema.safeParse({
        id: allocate("s", new Set(items.map((item) => item.id))),
        userId: ctx.userId,
        ...draft,
        ...placed,
        resolution: null,
        createdAt: now.toISOString(),
        resolvedAt: null,
      });
      if (!parsed.success) return;
      items.push(parsed.data);
    }
    ctx.store.write("suggestions", suggestionsFileSchema, { version: file.version, items });
  }

  /** 队列里存的那几处；是自己写的，读的时候照样核对 */
  function readMoreChanges(value: unknown): FoundChange[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((item: unknown) => (isRecord(item) && typeof item.todoId === "string" && typeof item.date === "string" && (item.time === null || typeof item.time === "string") ? [{ todoId: item.todoId, date: item.date, time: item.time }] : []));
  }

  function handleTrimDue(): void {
    const now = ctx.clock.now();
    const book = chatRules();
    const todos = readTodos();
    const monday = nextMonday(localDate(now));
    if (monday === null) return;
    const candidates = trimCandidates(todos.items, ctx.userId, now, book.trim.idleDays).sort((left, right) => {
      if (left.id < right.id) return -1;
      if (left.id > right.id) return 1;
      return 0;
    });
    if (candidates.length === 0) return;
    const file = readSuggestions();
    const taken = new Set(file.items.map((item) => item.id));
    const iso = now.toISOString();
    const created: Suggestion[] = [];
    const asked = new Set<string>();
    for (const todo of candidates) {
      const placed = askNow(now);
      const headline = clipChars(todo.title, 40);
      const id = allocate("s", taken);
      taken.add(id);
      const parsed = suggestionSchema.safeParse({
        id,
        userId: ctx.userId,
        kind: "trim" as const,
        todoId: todo.id,
        goalId: null,
        materialId: null,
        runId: null,
        headline,
        proposedDate: monday,
        proposedTime: null,
        status: placed.status,
        queuedFor: placed.queuedFor,
        resolution: null,
        createdAt: iso,
        shownAt: placed.shownAt,
        resolvedAt: null,
      });
      if (!parsed.success) continue;
      created.push(parsed.data);
      asked.add(todo.id);
    }
    if (created.length === 0) return;
    ctx.store.write("suggestions", suggestionsFileSchema, { version: file.version, items: [...file.items, ...created] });
    ctx.store.write("todos", todosFileSchema, {
      version: todos.version,
      items: todos.items.map((item) => (asked.has(item.id) ? { ...item, trimAsked: true } : item)),
    });
  }

  function handleSuggestion(event: Event): boolean {
    if (event.type !== "suggestion_act") return false;
    if (actOnDecision(event, { ...ctx, now: ctx.clock.now(), remember })) {
      succeed(event.id);
      return true;
    }
    const action = event.payload.action;
    const file = readSuggestions();
    const current = file.items.find((item) => item.id === event.payload.suggestionId && item.userId === ctx.userId);
    const open = current !== undefined && (current.status === "queued" || current.status === "shown");
    const keep = action === "keep" && current?.kind === "time_change";
    const retain = action === "retain" && current?.kind === "trim";
    const view = action === "view" && current?.kind === "ready";
    if (open && current !== undefined && (keep || retain || view)) {
      const resolution = keep ? ("kept" as const) : retain ? ("retained" as const) : ("viewed" as const);
      const parsed = suggestionSchema.safeParse({
        ...current,
        status: "resolved",
        resolution,
        resolvedAt: ctx.clock.now().toISOString(),
      });
      if (parsed.success) {
        ctx.store.write("suggestions", suggestionsFileSchema, {
          version: file.version,
          items: file.items.map((item) => (item.id === current.id ? parsed.data : item)),
        });
      }
    }
    succeed(event.id);
    return true;
  }

  /** 盯数字的：和起点比，记下新的起点。不是盯数字的，或者查完以前停掉了，返回 null */
  function countNumber(watchId: string, raw: unknown, now: Date): NumberOutcome | null {
    const watch = ownActiveWatch(watchId);
    const rule = watch === null ? null : numberRuleOf(watch.query);
    if (watch === null || rule === null || !Array.isArray(raw)) return null;
    const counted = settleNumber(rule, watch.number, raw as FoundReading[], now, localDate(now));
    if (counted.state !== null) writeWatch({ ...watch, number: counted.state });
    return counted;
  }

  function handleCheckDone(event: Event): void {
    if (event.type !== "job_done" || event.payload.job !== "check") return;
    const payload = event.payload;
    const job = readJobs().items.find((item) => item.id === payload.jobId && item.userId === ctx.userId);
    const stopped = checking.get(payload.jobId)?.controller.signal.aborted === true;
    checking.delete(payload.jobId);
    if (job !== undefined && job.kind === "check" && job.status === "running" && job.targetId !== null) {
      const now = ctx.clock.now();
      const iso = now.toISOString();
      const raw = isRecord(payload.result) ? payload.result : {};
      const tokens = tokenCount(raw.tokens);
      if ((stopped || raw.ended === true) && !payload.ok) {
        // 用户叫停的，或者邀请停用、到期了，不是没查成：不留失败记录，恢复以后接着查
        replaceJob(finishJob(job, false, tokens, iso));
        succeed(event.id);
        pumpQueue();
        return;
      }
      if (noteStop(job.targetId, raw, iso)) {
        // 额度拦下的不是没查成：不留失败记录，也不重试
        replaceJob(finishJob(job, true, tokens, iso));
        succeed(event.id);
        pumpQueue();
        return;
      }
      const retryOf = readRetryOf(raw.retryOf);
      const runs = readRuns();
      const counted = payload.ok ? countNumber(job.targetId, raw.readings, now) : null;
      const looked = materializeCheckRun({
        userId: ctx.userId,
        watchId: job.targetId,
        jobId: job.id,
        scheduledFor: job.startedAt,
        ok: payload.ok,
        output: counted === null ? raw.output : { outcome: counted.outcome, timeChange: null, body: counted.body },
        sources: counted === null ? raw.sources : readBriefSources(raw.sources)?.filter((source) => source.id === counted.sourceId),
        retryOf,
        createdAt: iso,
        runId: freshRunId(new Set(runs.items.map((item) => item.id))),
      });
      const noted = raw.empty === true && looked.outcome === "no_change" ? { ...looked, body: NOTHING_READ } : looked;
      const run: Run = counted === null || looked.status === "failed" ? noted : { ...looked, number: counted.number };
      ctx.store.write("runs", runsFileSchema, { version: 1, items: [...runs.items, run] });
      replaceJob(finishJob(job, run.status === "ok", tokens, iso));
      const settled = run.number === undefined ? null : ownActiveWatch(job.targetId);
      const rest = settled === null ? null : numberRest(settled);
      if (settled !== null && rest !== null) writeWatch({ ...settled, nextCheckAt: rest });
      if (run.status === "failed" && job.attempt === 1) {
        const watch = ownActiveWatch(job.targetId);
        if (watch !== null) {
          const minutes = chatRules().watch.retryMinutes;
          const current = watch.nextCheckAt ?? nextWatchCheck(now, chatRules().watch.checkAt);
          writeWatch({ ...watch, nextCheckAt: failedRetryNextCheckAt(now, current, minutes) });
        }
      }
      addTimeChanges(run, readMoreChanges(raw.more), now);
      queueBriefRewrite(run, now);
    }
    succeed(event.id);
    pumpQueue();
  }

  function saveMaterial(next: Material, created: boolean): void {
    const file = ctx.store.read("materials", materialsFileSchema, { version: 1, items: [] });
    const items = created ? [...file.items, next] : file.items.map((item) => (item.id === next.id ? next : item));
    ctx.store.write("materials", materialsFileSchema, { version: file.version, items });
  }

  function finishListJob(job: Job, payload: { ok: boolean; result: unknown }): void {
    const now = ctx.clock.now();
    const iso = now.toISOString();
    const raw = isRecord(payload.result) ? payload.result : {};
    const tokens = tokenCount(raw.tokens);
    const output = payload.ok ? listOutputSchema.safeParse(raw.output) : null;
    const sources = payload.ok ? readBriefSources(raw.sources) : null;
    const goal = job.targetId === null ? null : findOwnGoal(job.targetId);
    const accepted =
      output !== null && output.success && sources !== null && goal !== null && goal.status === "active";
    if (!accepted || output === null || !output.success || sources === null || goal === null) {
      replaceJob(finishJob(job, false, tokens, iso));
      return;
    }
    const existing = latestListMaterial(goal, readMaterials()) ?? null;
    const taken = new Set(readMaterials().map((item) => item.id));
    const material = writeListMaterial({
      existing,
      id: existing?.id ?? allocate("m", taken),
      userId: ctx.userId,
      goalId: goal.id,
      now: iso,
      draft: output.data,
      sources,
    });
    const parsedMaterial = materialSchema.safeParse(material);
    if (!parsedMaterial.success) {
      replaceJob(finishJob(job, false, tokens, iso));
      return;
    }
    if (!shouldCreateReadySuggestion(existing)) {
      saveMaterial(parsedMaterial.data, false);
      replaceJob(finishJob(job, true, tokens, iso));
      return;
    }
    const file = readSuggestions();
    const suggestion = suggestionSchema.safeParse({
      id: allocate("s", new Set(file.items.map((item) => item.id))),
      userId: ctx.userId,
      kind: "ready",
      todoId: null,
      goalId: goal.id,
      materialId: parsedMaterial.data.id,
      runId: null,
      headline: LIST_HEADLINE,
      proposedDate: null,
      proposedTime: null,
      status: "shown",
      queuedFor: null,
      resolution: null,
      createdAt: iso,
      shownAt: iso,
      resolvedAt: null,
    });
    if (!suggestion.success) {
      replaceJob(finishJob(job, false, tokens, iso));
      return;
    }
    saveMaterial(parsedMaterial.data, true);
    ctx.store.write("suggestions", suggestionsFileSchema, {
      version: file.version,
      items: [...file.items, suggestion.data],
    });
    replaceJob(finishJob(job, true, tokens, iso));
  }

  function handleMaterialDone(event: Event): void {
    if (event.type !== "job_done" || event.payload.job !== "material") return;
    const payload = event.payload;
    const job = readJobs().items.find((item) => item.id === payload.jobId && item.userId === ctx.userId);
    if (job !== undefined && job.kind === "material" && job.status === "running" && job.targetId !== null) {
      const at = ctx.clock.now().toISOString();
      const facts = isRecord(payload.result) ? payload.result : {};
      if (facts.ended === true) {
        replaceJob(finishJob(job, false, tokenCount(facts.tokens), at));
        succeed(event.id);
        pumpQueue();
        return;
      }
      if (noteStop(job.targetId, facts, at)) {
        replaceJob(finishJob(job, true, tokenCount(facts.tokens), at));
        succeed(event.id);
        pumpQueue();
        return;
      }
      if (job.targetId.startsWith("g_")) {
        finishListJob(job, payload);
        succeed(event.id);
        pumpQueue();
        return;
      }
      const now = ctx.clock.now();
      const iso = now.toISOString();
      const raw = isRecord(payload.result) ? payload.result : {};
      const tokens = tokenCount(raw.tokens);
      const output = payload.ok ? briefOutputSchema.safeParse(raw.output) : null;
      const sources = payload.ok ? readBriefSources(raw.sources) : null;
      const todo = findOwnTodo(job.targetId);
      const ready =
        output !== null && output.success && sources !== null && todo !== null && todo.status === "open";
      if (!ready || output === null || !output.success || sources === null || todo === null) {
        replaceJob(finishJob(job, false, tokens, iso));
      } else {
        const existing = findBrief(todo.id);
        const taken = new Set(
          ctx.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items.map((item) => item.id),
        );
        const material = writeBriefMaterial({
          existing,
          id: existing?.id ?? allocate("m", taken),
          userId: ctx.userId,
          todoId: todo.id,
          now: iso,
          draft: output.data,
          sources,
        });
        const parsedMaterial = materialSchema.safeParse(material);
        if (!parsedMaterial.success) {
          replaceJob(finishJob(job, false, tokens, iso));
        } else if (shouldCreateReadySuggestion(existing)) {
          const file = readSuggestions();
          const suggestion = suggestionSchema.safeParse({
            id: allocate("s", new Set(file.items.map((item) => item.id))),
            userId: ctx.userId,
            kind: "ready",
            todoId: todo.id,
            goalId: null,
            materialId: parsedMaterial.data.id,
            runId: null,
            headline: READY_HEADLINE,
            proposedDate: null,
            proposedTime: null,
            status: "shown",
            queuedFor: null,
            resolution: null,
            createdAt: iso,
            shownAt: iso,
            resolvedAt: null,
          });
          if (!suggestion.success) {
            replaceJob(finishJob(job, false, tokens, iso));
          } else {
            saveMaterial(parsedMaterial.data, existing === null);
            ctx.store.write("suggestions", suggestionsFileSchema, {
              version: file.version,
              items: [...file.items, suggestion.data],
            });
            replaceJob(finishJob(job, true, tokens, iso));
          }
        } else {
          saveMaterial(parsedMaterial.data, false);
          replaceJob(finishJob(job, true, tokens, iso));
        }
      }
    }
    succeed(event.id);
    pumpQueue();
  }

  function handleReminder(event: Event): boolean {
    if (event.type === "timer_due") {
      if (event.payload.kind === "remind" || event.payload.kind === "repeat") applyDue(event.payload);
      if (event.payload.kind === "watch") handleWatchDue(event.payload);
      if (event.payload.kind === "trim") handleTrimDue();
      if (event.payload.kind === "overdue") askOverdue({ ...ctx, now: ctx.clock.now() }, chatRules());
      if (event.payload.kind === "goal_due") askGoalDue({ ...ctx, now: ctx.clock.now() });
      if (event.payload.kind === "brief") handleBriefDue(event.payload);
      if (event.payload.kind === "list") handleListDue(event.payload);
      succeed(event.id);
      return true;
    }
    if (event.type === "repeat_tick") {
      const { todo } = ownTodo(event.payload.todoId);
      if (todo.kind !== "repeat" || todo.status !== "open" || todo.repeat === null) {
        throw new TodoTransitionError("这条待办不能计次");
      }
      const now = ctx.clock.now();
      tickTodo(todo, now);
      if (event.payload.noticeId !== null) dismissNotice(event.payload.noticeId, now.toISOString());
      succeed(event.id);
      return true;
    }
    if (event.type === "notice_dismiss") {
      if (!dismissHit(event.payload.noticeId)) dismissNotice(event.payload.noticeId, ctx.clock.now().toISOString());
      succeed(event.id);
      return true;
    }
    if (event.type === "clock") {
      handleClock(event.payload.action);
      succeed(event.id);
      return true;
    }
    return false;
  }

  function enqueueTimer(point: DuePoint): void {
    appendEvent({
      userId: ctx.userId,
      type: "timer_due",
      payload: { kind: point.kind, targetId: point.targetId, scheduledFor: point.scheduledFor },
      dedupeKey: timerDedupeKey(point.kind, point.targetId, point.scheduledFor),
    });
  }

  function readGoals(): GoalsFile {
    return ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] });
  }

  function ownGoal(goalId: string): { file: GoalsFile; goal: Goal } {
    const file = readGoals();
    const goal = file.items.find((item) => item.id === goalId && item.userId === ctx.userId);
    if (goal === undefined) throw new GoalTransitionError("没有这个目标");
    return { file, goal };
  }

  function endGoalWatches(goalId: string, iso: string): void {
    const file = ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] });
    const items = file.items.map((watch) => {
      if (watch.userId !== ctx.userId || watch.goalId !== goalId || watch.source !== "with_goal" || watch.status !== "active") {
        return watch;
      }
      return { ...watch, status: "ended" as const, endReason: "goal_ended" as const, endedAt: iso };
    });
    ctx.store.write("watches", watchesFileSchema, { version: 1, items });
  }

  function expireGoalReady(goalId: string): void {
    const file = ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] });
    let changed = false;
    const items = file.items.map((item) => {
      if (item.userId !== ctx.userId || item.goalId !== goalId || item.kind !== "ready") return item;
      if (item.status !== "queued" && item.status !== "shown") return item;
      changed = true;
      return { ...item, status: "expired" as const };
    });
    if (!changed) return;
    ctx.store.write("suggestions", suggestionsFileSchema, { version: file.version, items });
  }

  function resolveGoalSuggestions(goalId: string, resolution: "achieved" | "ended" | "changed", iso: string): void {
    const file = ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] });
    const items = file.items.map((item) => {
      if (item.userId !== ctx.userId || item.goalId !== goalId || item.kind !== "goal_due") return item;
      if (item.status !== "queued" && item.status !== "shown") return item;
      return { ...item, status: "resolved" as const, resolution, resolvedAt: iso };
    });
    ctx.store.write("suggestions", suggestionsFileSchema, { version: 1, items });
  }

  /** 目标页上点的、对话里确认的，都走这里 */
  function endGoal(goalId: string, how: GoalEnd, now: Date): void {
    const iso = now.toISOString();
    const { file, goal } = ownGoal(goalId);
    ctx.store.write("goals", goalsFileSchema, how === "achieved" ? achieveGoal(file, goal.id, now) : abandonGoal(file, goal.id, now));
    endGoalWatches(goal.id, iso);
    resolveGoalSuggestions(goal.id, how === "achieved" ? "achieved" : "ended", iso);
    expireGoalReady(goal.id);
  }

  function handleGoal(event: Event): boolean {
    const now = ctx.clock.now();
    const iso = now.toISOString();
    if (event.type === "goal_edit") {
      const { file, goal } = ownGoal(event.payload.goalId);
      ctx.store.write("goals", goalsFileSchema, editGoal(file, goal.id, event.payload.fields, now, ctx.random));
      succeed(event.id);
      return true;
    }
    if (event.type === "goal_achieve" || event.type === "goal_abandon") {
      endGoal(event.payload.goalId, event.type === "goal_achieve" ? "achieved" : "abandoned", now);
      succeed(event.id);
      return true;
    }
    if (event.type === "date_change" && event.payload.target.kind === "goal") {
      const { file, goal } = ownGoal(event.payload.target.id);
      ctx.store.write("goals", goalsFileSchema, setGoalDeadline(file, goal.id, event.payload.date, now));
      resolveGoalSuggestions(goal.id, "changed", iso);
      succeed(event.id);
      return true;
    }
    return false;
  }

  function chatRules(): Rules {
    return {
      ...DEFAULT_RULES,
      undo: { ...DEFAULT_RULES.undo, ...rules.undo },
      assistant: rules.assistant ?? DEFAULT_RULES.assistant,
      watch: rules.watch ?? DEFAULT_RULES.watch,
      memory: { ...DEFAULT_RULES.memory, ...(rules.memory ?? {}) },
      trim: { ...DEFAULT_RULES.trim, ...(rules.trim ?? {}) },
      overdue: { ...DEFAULT_RULES.overdue, ...(rules.overdue ?? {}) },
    };
  }

  function readMemoryText(): string {
    return ctx.store.readText?.("memory_md", EMPTY_MEMORY_MD) ?? EMPTY_MEMORY_MD;
  }

  function writeMemoryText(text: string): void {
    if (ctx.store.writeText === undefined) throw new Error("文本存储不可用");
    ctx.store.writeText("memory_md", text);
  }

  function normalizeNewlines(text: string): string {
    return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  }

  function readMessages(): MessagesFile {
    return ctx.store.read("messages", messagesFileSchema, { version: 1, items: [] });
  }

  function readJobs(): JobsFile {
    return ctx.store.read("jobs", jobsFileSchema, { version: 1, items: [] });
  }

  function allocate(prefix: "c" | "j" | "s" | "m", taken: ReadonlySet<string>): string {
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const id = newId(prefix, randomShifted(attempt + taken.size));
      if (!taken.has(id)) return id;
    }
    throw new Error("无法分配编号");
  }

  function chatBuild(messages: Message[]): ChatBuildData {
    const loaded = loadForModel(readMemoryText(), chatRules().memory.loadLines);
    return {
      userId: ctx.userId,
      aboutYou: loaded.aboutYou,
      memory: loaded.memory.map((row) => ({ line: row.line, text: row.text })),
      messages,
      goals: ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items,
      todos: readTodos().items,
      watches: ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items,
      readReport: ctx.readReport,
    };
  }

  function lumiMessage(id: string, text: string, jobId: string, card: Message["card"], iso: string): Message {
    return {
      id,
      userId: ctx.userId,
      role: "lumi",
      text,
      context: null,
      card,
      jobId,
      createdAt: iso,
    };
  }

  function appendMessage(message: Message): void {
    const file = readMessages();
    ctx.store.write("messages", messagesFileSchema, { version: 1, items: [...file.items, message] });
  }

  function replaceJob(next: Job): void {
    const file = readJobs();
    ctx.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: file.items.map((item) => (item.id === next.id ? next : item)),
    });
  }

  function replaceMessage(next: Message): void {
    const file = readMessages();
    ctx.store.write("messages", messagesFileSchema, {
      version: 1,
      items: file.items.map((item) => (item.id === next.id ? next : item)),
    });
  }

  function tokenCount(value: unknown): number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
  }

  function commitChatDone(jobId: string, result: ChatRun): void {
    const error = result.ok ? null : clip(result.error, ERROR_CHARS);
    const payload = result.ok
      ? { job: "chat" as const, jobId, ok: true, result: { output: result.output, tokens: result.tokens }, error }
      : { job: "chat" as const, jobId, ok: false, result: { tokens: result.tokens, ...(result.busy === true ? { busy: true } : {}), ...(result.down === true ? { down: true } : {}), ...(result.closed === true ? { closed: true } : {}), ...(result.unsaved === true ? { unsaved: true } : {}), ...(result.blocked === undefined ? {} : { blocked: result.blocked }) }, error };
    appendEvent({ userId: ctx.userId, type: "job_done", payload });
  }

  function reportChatError(error: unknown): void {
    const message = clean(errorText(error));
    const line = JSON.stringify({
      level: "error",
      run_id: null,
      component: "pa.worker",
      msg: "对话 job_done 入队失败",
      error: message,
    });
    try {
      ctx.stderr?.(`${line}\n`);
    } catch {
      // 日志输出失败时不再抛,避免变成未处理拒绝。
    }
  }

  function watchChat(jobId: string, job: Promise<ChatRun>): void {
    let chain = job.then(
      (result) => result,
      (error: unknown) => ({ ok: false as const, error: errorText(error), tokens: 0 }),
    );
    // 和晨会长任务一样,晚两个微任务再入队,本轮 runOnce 不会立刻消费。
    for (let hop = 0; hop < 2; hop += 1) {
      chain = chain.then((result) => result);
    }
    void chain
      .then((result) => {
        try {
          commitChatDone(jobId, result);
        } catch (error) {
          reportChatError(error);
        }
        kick();
      })
      .catch((error: unknown) => {
        reportChatError(error);
      });
  }

  function handleChatSend(event: Event): void {
    if (event.type !== "chat_send") return;
    const running = readJobs().items.some(
      (job) => job.userId === ctx.userId && job.kind === "chat" && job.status === "running",
    );
    if (running) {
      succeed(event.id);
      return;
    }
    const text = event.payload.text.trim();
    if (text.length === 0) {
      succeed(event.id);
      return;
    }
    const now = ctx.clock.now();
    const iso = now.toISOString();
    const messages = readMessages();
    const jobs = readJobs();
    const messageId = allocate("c", new Set(messages.items.map((item) => item.id)));
    const jobId = allocate("j", new Set(jobs.items.map((item) => item.id)));
    const message: Message = {
      id: messageId,
      userId: ctx.userId,
      role: "user",
      text,
      context: event.payload.context,
      card: null,
      jobId,
      createdAt: iso,
    };
    ctx.store.write("messages", messagesFileSchema, { version: 1, items: [...messages.items, message] });
    ctx.store.write("jobs", jobsFileSchema, { version: 1, items: [...jobs.items, newChatJob(jobId, ctx.userId, messageId, iso)] });
    succeed(event.id);
    const input = { ...buildChatInput(chatBuild([...messages.items, message]), message, jobId, chatRules(), now), auditTaskId: event.dedupeKey?.replace(/^form:/, "chat:") ?? `chat:${jobId}` };
    let pending: Promise<ChatRun>;
    try {
      const run = ctx.runChat;
      pending = run === undefined ? Promise.resolve({ ok: false, error: "未配置对话", tokens: 0 }) : run(input);
    } catch (error) {
      pending = Promise.resolve({ ok: false, error: errorText(error), tokens: 0 });
    }
    watchChat(jobId, pending);
  }

  function applyMemory(
    memory: { text: string; replaceLine: number | null },
    jobId: string,
    iso: string,
    now: Date,
  ): boolean {
    const body = memoryBody(memory.text);
    if (body.length === 0) return false;
    const before = readMemoryText();
    const loaded = loadForModel(before, chatRules().memory.loadLines);
    const replaceNo = memory.replaceLine;
    const canReplace = replaceNo !== null && loaded.memory.some((row) => row.line === replaceNo);
    const next = canReplace && replaceNo !== null
      ? replaceLine(before, replaceNo, memory.text, now)
      : insertMemory(before, memory.text, now);
    if (next === before) return true;
    writeMemoryText(next);
    const undoId = newId("u", ctx.random);
    remember(undoId, "已记下", [{ store: "memory_md", id: "memory_md", before }], now);
    const prefix = canReplace ? "改了一条记忆" : "记下了";
    const noteId = allocate("c", new Set(readMessages().items.map((item) => item.id)));
    appendMessage(lumiMessage(noteId, `${prefix}：${body}`, jobId, {
      kind: "memory_saved",
      status: "confirmed",
      data: { undoId },
      resultIds: [],
    }, iso));
    return true;
  }

  function applyForget(
    said: string,
    request: { lines: readonly number[]; contextIds: readonly string[] },
    messageId: string,
    jobId: string,
    iso: string,
    now: Date,
  ): void {
    const before = readMemoryText();
    const loaded = loadForModel(before, chatRules().memory.loadLines);
    const loadedLines = new Set(loaded.memory.map((row) => row.line));
    const lineNos = request.lines.filter((line) => loadedLines.has(line));
    const goalsFile = ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] });
    const wanted = new Set(request.contextIds);
    const hits: { text: string }[] = [];
    const beforeGoals = new Map<string, Goal>();
    for (const goal of goalsFile.items) {
      if (goal.userId !== ctx.userId || goal.status !== "active") continue;
      for (const entry of goal.context) {
        if (!wanted.has(entry.id)) continue;
        if (!beforeGoals.has(goal.id)) beforeGoals.set(goal.id, structuredClone(goal));
        hits.push({ text: entry.text });
      }
    }
    const deleted = deleteLines(before, lineNos);
    const total = deleted.removed.length + hits.length;
    if (total === 0) {
      const name = forgetName(said);
      const unseen = loadForModel(before, Number.MAX_SAFE_INTEGER).memory.length > loaded.memory.length;
      const text = `没找到${name === null ? "" : `「${name}」`}这条记忆，所以没有删。${unseen ? "更早的记忆，在「关于 Lumi」里也能删。" : ""}`;
      appendMessage(lumiMessage(messageId, text, jobId, null, iso));
      return;
    }
    if (deleted.text !== before) writeMemoryText(deleted.text);
    if (beforeGoals.size > 0) {
      const items = goalsFile.items.map((goal) => {
        if (!beforeGoals.has(goal.id)) return goal;
        return { ...goal, context: goal.context.filter((entry) => !wanted.has(entry.id)) };
      });
      ctx.store.write("goals", goalsFileSchema, { version: goalsFile.version, items });
    }
    const undoId = newId("u", ctx.random);
    const restore: RestoreItem[] = [
      { store: "memory_md", id: "memory_md", before },
      ...[...beforeGoals.entries()].map(([id, goal]) => ({ store: "goals" as const, id, before: goal })),
    ];
    remember(undoId, "已忘掉", restore, now);
    const pieces = [...deleted.removed.map(bareContent), ...hits.map((hit) => hit.text)];
    const reply = clip(`已忘掉${total === 1 ? "" : ` ${String(total)} 条`}：${pieces.join("、")}`, 500);
    appendMessage(lumiMessage(messageId, reply, jobId, {
      kind: "forgotten",
      status: "confirmed",
      data: { undoId },
      resultIds: [],
    }, iso));
  }

  function handleChatDone(event: Event): void {
    if (event.type !== "job_done" || event.payload.job !== "chat") return;
    const payload = event.payload;
    const job = readJobs().items.find((item) => item.id === payload.jobId && item.userId === ctx.userId);
    if (job === undefined || job.status !== "running") {
      succeed(event.id);
      return;
    }
    const now = ctx.clock.now();
    const iso = now.toISOString();
    const raw = isRecord(payload.result) ? payload.result : {};
    const tokens = tokenCount(raw.tokens);
    const parsed = payload.ok ? chatOutputSchema.safeParse(raw.output) : null;
    const answer = parsed !== null && parsed.success ? parsed.data : null;
    const source = readMessages().items.find((item) => item.id === job.messageId);
    const said = source?.text ?? "";
    const picked = answer === null ? null : pickedAct(answer, source);
    const output = answer === null ? null : picked !== null && "intent" in picked ? picked : fitAnswer(withoutUnclear(refuseUnseen({ ...answer, reply: plainDates(answer.reply, localDate(now), datesIn(answer)) })));
    replaceJob(finishJob(job, output !== null, tokens, iso));
    const messageId = allocate("c", new Set(readMessages().items.map((item) => item.id)));
    if (output === null) {
      appendMessage(lumiMessage(messageId, chatFailText(raw), job.id, null, iso));
      succeed(event.id);
      return;
    }
    if (picked !== null && "text" in picked) {
      appendMessage(lumiMessage(messageId, picked.text, job.id, picked.card, iso));
      succeed(event.id);
      return;
    }
    const auto = output.autoWatch ?? null;
    if (output.intent === "forget") {
      applyForget(said, output.forget ?? { lines: [], contextIds: [] }, messageId, job.id, iso, now);
      if (auto !== null) applyAutoWatch(auto, job.id, iso, now);
      succeed(event.id);
      return;
    }
    const progress = output.card?.kind === "progress" ? output.card.goalId : null;
    const post = postman(job.id, now);
    const { did, asking } = runActs(output.acts ?? [], said, source?.context?.id ?? null, progress, post, now, picked !== null, droppedTalk(source));
    let answered: { message: Message; pending: boolean } | null = null;
    // 只说了做完、不用盯、删掉的，结果由上面说，模型写的那句不用
    if (output.intent !== "done" && output.intent !== "stop" && output.intent !== "delete") answered = postAnswer(output, source?.context ?? null, said, post, now);
    const kind = source?.context?.kind;
    const memory = output.memory ?? null;
    if (memory !== null && kind !== "news" && kind !== "material" && applyMemory(memory, job.id, iso, now)) did.add("save");
    if (auto !== null && applyAutoWatch(auto, job.id, iso, now)) did.add("watch");
    if (answered !== null) keepHonest(answered.message, answered.pending || asking, said, did);
    succeed(event.id);
  }

  type Post = (text: string, card: Message["card"]) => Message;

  /** 一次回复里的几条消息：先后按时间排，所以每条晚 1 毫秒 */
  function postman(jobId: string, now: Date): Post {
    let step = 0;
    return (text, card) => {
      const id = allocate("c", new Set(readMessages().items.map((item) => item.id)));
      const message = lumiMessage(id, clip(text, 500), jobId, card, new Date(now.getTime() + step).toISOString());
      step += 1;
      appendMessage(message);
      return message;
    };
  }

  /** 刚问完是哪一件，用户只答「第二个」「是」「不是」：照刚才问的那几件办，不看模型填的编号 */
  function pickedAct(answer: ChatOutput, source: Message | undefined): ChatOutput | { text: string; card: Message["card"] } | null {
    if (source === undefined) return null;
    const items = readMessages().items;
    const asked = items.slice(0, items.findIndex((item) => item.id === source.id)).filter((item) => item.userId === ctx.userId && item.role === "lumi").at(-1);
    const which = asked?.card?.kind === WHICH ? readWhichCard(asked.card.data) : null;
    if (asked === undefined || which === null) return null;
    if (saysNo(source.text)) return { text: "好，没有动。", card: null };
    if (which.do === "goal") {
      const how = clearEnding(source.text);
      if (how === null) return saysYes(source.text) ? { text: asked.text, card: asked.card } : null;
      return pickedGoals(answer.reply, how === "abandoned" ? "stop" : "done", which.ids, source.text);
    }
    const kind = which.do;
    const yes = saysYes(source.text);
    // 列了几件，只答「是」分不清是哪件：同一张单子再问一次
    if (yes && which.ids.length > 1) return { text: ["是哪一条？说「第一个」「第二个」就行。", ...asked.text.split("\n").filter((line) => /^\d+\. /.test(line))].join("\n"), card: asked.card };
    const picked = yes ? [0] : pickFrom(source.text, which.ids.length);
    if (picked === null) return null;
    const ids = picked.flatMap((index) => which.ids[index] ?? []);
    if (ids.some(isGoalId)) return pickedGoals(answer.reply, kind, ids, source.text);
    // 问完以后，那件已经在看板上点掉了
    const live = kind === "stop"
      ? readWatchesFile().items.filter((item) => item.userId === ctx.userId && item.status === "active")
      : readTodos().items.filter((item) => item.userId === ctx.userId && item.status === "open");
    if (!ids.some((id) => live.some((item) => item.id === id))) return { text: NOT_ACTIVE, card: null };
    return { reply: answer.reply, intent: kind, card: null, acts: ids.map((id) => ({ do: kind, name: clip(source.text, 60), ids: [id] })) };
  }

  /** 这一轮卡片上、看板上有的日期：回复里的「12-16」是不是日期，照它们认 */
  function datesIn(answer: ChatOutput): string[] {
    const cards = [...(answer.card === null ? [] : [answer.card]), ...(answer.more ?? [])].map((card) =>
      card.kind === "todo" ? card.date : card.kind === "goal" ? card.deadline : card.kind === "watch" ? card.until : card.kind === "edit" ? (card.changes.date ?? card.changes.deadline ?? card.changes.until) : null);
    return [...cards, ...readTodos().items.map((todo) => todo.date), ...readGoals().items.map((goal) => goal.deadline)].filter((date) => typeof date === "string");
  }

  /** 上一句还在问盯哪个、没有建追踪，用户说算了：返回刚才说的那几句，别的情况是 null */
  function droppedTalk(source: Message | undefined): string | null {
    if (source === undefined || !/算了|不用了|不用盯|不盯了|先不|不管/.test(source.text)) return null;
    const mine = readMessages().items.filter((item) => item.userId === ctx.userId);
    const before = mine.slice(0, mine.findIndex((item) => item.id === source.id));
    const jobId = before.at(-1)?.jobId ?? null;
    if (jobId === null) return null;
    const last = before.filter((item) => item.jobId === jobId);
    const replies = last.filter((item) => item.role === "lumi");
    const watching = replies.some(({ card }) => card !== null && (card.kind === "watch" || card.kind === "auto_watch" || card.kind === WHICH || (isRecord(card.data) && (card.data.watchQuery ?? card.data.withGoalWatch ?? null) !== null)));
    return watching || !replies.some((item) => asksWhich(item.text).length > 0) ? null : last.map((item) => item.text).join("\n");
  }

  function pickedGoals(reply: string, kind: ChatAct["do"], ids: readonly string[], said: string): ChatOutput | { text: string; card: null } {
    if (!ids.some((id) => findOwnGoal(id)?.status === "active")) return { text: NOT_ACTIVE, card: null };
    return { reply, intent: kind, card: null, acts: [{ do: kind, name: clip(said, 60), ids: [...ids] }] };
  }

  /** 同一句里内容一样的追踪只留一条 */
  function fitAnswer(answer: ChatOutput): ChatOutput {
    const mine = readWatchesFile().items.filter((watch) => watch.userId === ctx.userId);
    return fitWatches(answer, (auto) => {
      const link = linkAutoWatch(auto, readTodos().items, readGoals().items, ctx.userId);
      return (link.todoId !== null || link.goalId !== null) && gateAutoWatch(auto, mine, chatRules().watch).ok;
    });
  }

  /** 做完了、不用盯了：对上一条就当场做，带撤销；删除待办、结束目标先出确认卡。返回真的做了哪些，有没有等着确认的 */
  function runActs(acts: readonly ChatAct[], said: string, entryId: string | null, progressGoal: string | null, post: Post, now: Date, picked: boolean, dropped: string | null): { did: Set<Claim>; asking: boolean } {
    const did = new Set<Claim>();
    const done: ActedData["items"] = [];
    const restore: RestoreItem[] = [];
    const extra: string[] = [];
    const asks: { do: ChatAct["do"] | "goal"; ids: string[] }[] = [];
    const removing: Todo[] = [];
    const ending: { how: GoalEnd; goal: Goal; removing: boolean }[] = [];
    let ask = false;
    const steps = resolveActs(acts, said, { userId: ctx.userId, todos: readTodos().items, watches: readWatchesFile().items, goals: readGoals().items, entryId, now, picked, numbers: numbersOn(chatRules()) });
    for (const step of steps) {
      if ("text" in step) {
        // 刚在这一句里做完的又说了一遍，不用再说没找到
        if (step.do !== "stop" && step.ask === undefined && done.some((item) => sharedWords(step.name, item.title) > 0)) continue;
        // 说的是刚才还没建起来的那条：不是没找到，是不盯了
        const text = step.do === "stop" && step.ask === undefined && dropped !== null && (sharedWords(dropped, step.name) > 0 || /^(?:它|[那这][个条款])/.test(step.name)) ? "好，先不盯了。" : step.text;
        if (!extra.includes(text)) extra.push(text);
        if (step.ask !== undefined) asks.push({ do: step.do, ids: step.ask });
        continue;
      }
      if (step.do === "end") {
        if (!ending.some((item) => item.goal.id === step.hit.id)) ending.push({ how: step.how, goal: step.hit, removing: step.removing });
        continue;
      }
      if (done.some((item) => item.id === step.hit.id)) continue;
      if (step.do === "stop") {
        // 停掉一件待办时，挂着的追踪可能已经一起停了
        const watch = readWatchesFile().items.find((item) => item.id === step.hit.id && item.status === "active");
        if (watch === undefined) continue;
        restore.push(...endWatch(watch, watch.source === "auto" ? "removed" : "stopped", now));
        done.push({ do: "stop", id: watch.id, title: watch.query, goalId: null });
        did.add("stop");
        continue;
      }
      const todo = step.hit;
      if (step.do === "delete") {
        if (!removing.some((item) => item.id === todo.id)) removing.push(todo);
        continue;
      }
      did.add("done");
      if (todo.kind === "repeat" && todo.repeat !== null) {
        const today = localDate(now);
        if (repeatTimes(todo.repeat, today) === 0) {
          extra.push(`「${todo.title}」今天不用做，没有改动。`);
          continue;
        }
        if (repeatToday(todo, today).state === "achieved") {
          extra.push(`「${todo.title}」今天已经达成了。`);
          continue;
        }
        restore.push(...tickTodo(todo, now));
        done.push({ do: "tick", id: todo.id, title: todo.title, goalId: null });
        continue;
      }
      restore.push(...finishTodo(todo, now));
      const goal = findOwnGoal(todo.goalId);
      const goalId = goal !== null && goal.status === "active" ? goal.id : null;
      done.push({ do: "done", id: todo.id, title: todo.title, goalId });
      if (goalId !== null && goalId !== progressGoal) ask = true;
    }
    if (done.length > 0) {
      const undoId = newId("u", ctx.random);
      const names = (kind: ActedData["items"][number]["do"]): string => done.filter((item) => item.do === kind).map((item) => item.title).join("、");
      const lines = [["已完成", names("done")], ["已完成这次", names("tick")], ["已停止追踪", names("stop")]]
        .filter(([, list]) => list !== "")
        .map(([label, list]) => `${label ?? ""}：${list ?? ""}`);
      remember(undoId, clip(lines.join("；"), 200), restore, now);
      const text = [...lines, ...(ask ? [ASK_HOW] : [])].join("\n");
      post(text, { kind: "acted", status: "confirmed", data: { undoId, items: done }, resultIds: done.map((item) => item.id) });
    }
    // 只问了一件事时，记下列的先后，用户答「第二个」才对得上
    const which = asks.length === 1 ? asks[0] : undefined;
    if (extra.length > 0) post(extra.join("\n"), which === undefined ? null : { kind: WHICH, status: "declined", data: which, resultIds: [] });
    if (removing.length > 0) {
      const watches = readWatchesFile().items;
      const materials = readMaterials();
      const items = removing.map((todo) => ({
        id: todo.id,
        title: todo.title,
        watches: watches.filter((watch) => watch.userId === ctx.userId && watch.todoId === todo.id && watch.status === "active").length,
        materials: materials.filter((item) => item.userId === ctx.userId && item.todoId === todo.id).map((item) => item.title),
      }));
      post(removing.length === 1 ? "要删掉这条待办吗？" : `要删掉这 ${String(removing.length)} 条待办吗？`, { kind: "delete", status: "pending", data: { items }, resultIds: [] });
    }
    for (const how of ["achieved", "abandoned"] as const) askEnding(how, ending.filter((item) => item.how === how), post);
    return { did, asking: removing.length + ending.length > 0 };
  }

  /** 结束目标的确认卡：写清会停掉哪些追踪、会留下哪些待办 */
  function askEnding(how: GoalEnd, list: readonly { goal: Goal; removing: boolean }[], post: Post): void {
    if (list.length === 0) return;
    const watches = readWatchesFile().items.filter((watch) => watch.userId === ctx.userId && watch.source === "with_goal" && watch.status === "active");
    const todos = readTodos().items.filter((todo) => todo.userId === ctx.userId && todo.status === "open");
    const data: GoalEndData = { how, items: list.map(({ goal }) => ({
      id: goal.id, title: goal.title,
      watches: watches.filter((watch) => watch.goalId === goal.id).map((watch) => watch.query),
      todos: todos.filter((todo) => todo.goalId === goal.id).map((todo) => todo.title),
    })) };
    const them = list.length === 1 ? "这个目标" : `这 ${String(list.length)} 个目标`;
    const first = list.some((item) => item.removing) ? "目标还不能删除，可以先结束，之后收在「已结束的目标」里。" : "";
    post(first + (how === "achieved" ? `${them}达成了吗？确认后标成达成。` : `要结束${them}吗？`), { kind: "goal_end", status: "pending", data, resultIds: [] });
  }

  /** 模型的回复和卡片。几件待办、几处修改各出一张卡，再加一条一次都确认的 */
  function postAnswer(output: ChatOutput, context: Message["context"], said: string, post: Post, now: Date): { message: Message; pending: boolean } {
    const more = output.more ?? [];
    const main = output.card;
    // 只改一处的，卡片跟着回复走
    const first = main?.kind === "todo" || (main?.kind === "edit" && more.some((item) => item.kind === "edit")) ? main : null;
    const all = [...(first === null ? [] : [first]), ...more];
    const items = mergeEdits(withoutMemory(all, context?.kind === "news" || context?.kind === "material" ? null : (output.memory?.text ?? null), said));
    const taken = items.slice(0, CARDS_AT_ONCE);
    const titles = items.map(itemTitle);
    const goals = readGoals().items;
    const missed: string[] = [];
    let ranged = false;
    const cards = taken.flatMap((item): { kind: "todo" | "edit"; title: string; data: unknown; notes: string[] }[] => {
      if (item.kind === "edit") {
        const title = itemTitle(item);
        const plan = prepareEditCard(item, { userId: ctx.userId, todos: readTodos().items, goals, watches: readWatchesFile().items }, now);
        if (plan.ok) return [{ kind: "edit", title, data: plan.card, notes: plan.note === null ? [] : [plan.note] }];
        missed.push(title === "" ? plan.text : `「${title}」没有改：${plan.text}`);
        return [];
      }
      const plan = planTodoCard(item, goals, ctx.userId, now);
      // 还不会的重复只记下一次，模型没说清楚时由这里补上
      const once = plan.card.repeat === undefined ? onceNote({ title: item.title, when: plan.card.date === null ? null : nearLabel(plan.card.date, null, now) }, said, output.reply, titles) : null;
      ranged ||= once !== null;
      return [{ kind: "todo", title: plan.card.title, data: plan.card, notes: [...(plan.note === null ? [] : [plan.note]), ...(once === null ? [] : [once])] }];
    });
    const other = main !== null && first === null ? replyCard(output, context, said, now) : null;
    const reply = ranged ? withoutDaily(output.reply) : output.reply;
    const only = cards[0];
    if (other === null && cards.length === 1 && only !== undefined && items.length === 1) {
      return { message: post(reply + only.notes.join(""), { kind: only.kind, status: "pending", data: only.data, resultIds: [] }), pending: true };
    }
    // 一张卡都没有时，「确认后我就记下」没有东西可确认
    const lead = other?.text ?? (cards.length > 0 ? reply : missed.length > 0 ? "" : all.length > items.length ? withoutConfirm(reply, "好的。") : reply);
    const message = post(lead + (other?.notes ?? []).join("") + [...new Set(missed)].join("") + leftOut(taken, items.slice(CARDS_AT_ONCE)), other?.card ?? null);
    const ids = cards.map((card) => post(cardLead(card.title, card.notes), { kind: card.kind, status: "pending", data: card.data, resultIds: [] }).id);
    if (ids.length > 1) {
      const edits = cards.some((card) => card.kind === "edit");
      post(`一共 ${String(ids.length)} 件，可以一次都${edits ? "确认" : "加入"}，也可以一件一件选。`, { kind: edits ? "edit_all" : "todo_all", status: "pending", data: { messageIds: ids }, resultIds: [] });
    }
    return { message, pending: ids.length > 0 || (other?.card ?? null) !== null };
  }

  /** 要改的那一条叫什么；找不到是空的 */
  function itemTitle(item: NonNullable<ChatOutput["more"]>[number]): string {
    if (item.kind === "todo") return item.title;
    const own = <T extends { id: string; userId: string }>(list: readonly T[]): T | undefined => list.find((one) => one.id === item.id && one.userId === ctx.userId);
    if (item.target === "watch") return own(readWatchesFile().items)?.query ?? "";
    return (item.target === "goal" ? own(readGoals().items) : own(readTodos().items))?.title ?? "";
  }

  /** 超过 10 件：说清先列了哪几件、哪几件没列 */
  function leftOut(taken: readonly NonNullable<ChatOutput["more"]>[number][], left: readonly NonNullable<ChatOutput["more"]>[number][]): string {
    if (left.length === 0) return "";
    const names = (items: typeof left): string => items.map(itemTitle).filter((title) => title !== "").map((title) => `「${clip(title, 20)}」`).join("");
    if (![...taken, ...left].some((item) => item.kind === "edit")) return `一次先列 ${String(CARDS_AT_ONCE)} 件，还有${names(left)}没有列，等这几件定了再跟我说一遍。`;
    return `一次先改 ${String(CARDS_AT_ONCE)} 件：${names(taken)}。还有${names(left)}没有改，等这几件定了再跟我说一遍。`;
  }

  function cardLead(title: string, notes: readonly string[]): string {
    return notes.length === 0 ? `「${title}」` : `「${title}」：${notes.join("")}`;
  }

  /** 说做了却没做的，换成老实话 */
  function keepHonest(message: Message, pendingCard: boolean, said: string, did: ReadonlySet<Claim>): void {
    const own = <T extends { userId: string }>(items: readonly T[]): T[] => items.filter((item) => item.userId === ctx.userId);
    const todos = own(readTodos().items);
    const watches = own(readWatchesFile().items);
    const goals = own(readGoals().items);
    const earlier = own(readMessages().items).filter((item) => item.id !== message.id && item.card !== null && item.card.status === "confirmed").slice(-3);
    const about = `${said} ${message.text}`;
    const near = (title: string): boolean => sharedWords(about, title) > 0;
    const backed = (claim: Claim): boolean => {
      if (did.has(claim)) return true;
      if (pendingCard) return false;
      if (claim === "done") return todos.some((todo) => todo.status === "done" && near(todo.title));
      if (claim === "delete") return todos.some((todo) => todo.status === "deleted" && near(todo.title));
      if (claim === "stop") return watches.some((watch) => watch.status === "ended" && near(watch.query));
      if (claim === "watch") return watches.some((watch) => watch.status === "active" && near(watch.query));
      if (claim === "change") return earlier.some((item) => item.card?.kind === "edit");
      return todos.some((todo) => todo.status === "open" && near(todo.title))
        || goals.some((goal) => near(goal.title))
        || earlier.some((item) => item.card?.kind === "todo" || item.card?.kind === "goal" || item.card?.kind === "progress" || item.card?.kind === "memory_saved");
    };
    const titles = [...todos.filter((todo) => todo.status === "open").map((todo) => todo.title), ...watches.filter((watch) => watch.status === "active").map((watch) => watch.query)];
    const text = withoutSettled(honestReply({ reply: message.text, said, titles, backed, pendingCard }), did, pendingCard);
    if (text !== message.text) replaceMessage({ ...message, text: clip(text, 500) });
  }

  /** 待办以外的卡片。卡片对不上任何东西时没有卡，也不照着模型说「确认后就改」 */
  function replyCard(output: ChatOutput, context: Message["context"], said: string, now: Date): { card: Message["card"]; text: string; notes: string[] } {
    const { card, reply } = output;
    const pending = (kind: string, data: unknown, notes: string[] = []) => ({ card: { kind, status: "pending" as const, data, resultIds: [] }, text: reply, notes });
    if (card === null) return { card: null, text: reply, notes: [] };
    if (card.kind === "note") {
      const data = acceptNoteCard(card, context, findOwnTodo(card.todoId), ctx.readReport);
      return data === null ? { card: null, text: reply, notes: [] } : pending("note", data);
    }
    if (card.kind === "edit") {
      const plan = prepareEditCard(card, { userId: ctx.userId, todos: readTodos().items, goals: readGoals().items, watches: readWatchesFile().items }, now);
      return plan.ok ? pending("edit", plan.card, plan.note === null ? [] : [plan.note]) : { card: null, text: plan.text, notes: [] };
    }
    if (card.kind === "progress") {
      const plan = prepareProgressCard(card, readGoals().items, ctx.userId, now);
      return plan === null ? { card: null, text: PROGRESS_MISSING, notes: [] } : pending("progress", plan.card, plan.notes);
    }
    return pending(card.kind, card.kind === "watch" && numbersOn(chatRules()) ? { ...card, query: keepCondition(card.query, said) } : card);
  }

  function logAutoBlock(jobId: string, reason: string): void {
    const line = JSON.stringify({
      level: "info",
      run_id: jobId,
      component: "pa.worker",
      msg: "自动添加追踪被挡下",
      reason,
    });
    try {
      ctx.stderr?.(`${line}\n`);
    } catch {
      // 日志失败不再抛。
    }
  }

  function applyAutoWatch(auto: NonNullable<ChatOutput["autoWatch"]>, jobId: string, iso: string, now: Date): boolean {
    const book = chatRules();
    const watchesFile = ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] });
    const mine = watchesFile.items.filter((watch) => watch.userId === ctx.userId);
    const gate = gateAutoWatch(auto, mine, book.watch);
    const goals = ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items;
    const link = linkAutoWatch(auto, readTodos().items, goals, ctx.userId);
    if (!gate.ok) {
      logAutoBlock(jobId, gate.reason);
      if (gate.reason === "auto_max") {
        const id = allocate("c", new Set(readMessages().items.map((item) => item.id)));
        // 和哪件事有关先记在 resultIds：点了「开始追踪」照样挂在那件事下面，旧版本不看这里
        const about = [link.todoId, link.goalId].flatMap((one) => (one === null ? [] : [one]));
        appendMessage(lumiMessage(id, autoFull(book.watch.autoMax), jobId, { kind: "watch", status: "pending", data: { kind: "watch", query: auto.query, until: null }, resultIds: about }, iso));
      }
      return gate.reason === "duplicate_query";
    }
    const created = createAutoWatch(watchesFile, auto, link, ctx.userId, now, ctx.random, book.watch);
    ctx.store.write("watches", watchesFileSchema, created.watches);
    const id = allocate("c", new Set(readMessages().items.map((item) => item.id)));
    appendMessage(lumiMessage(id, AUTO_INFORM, jobId, {
      kind: "auto_watch",
      status: "confirmed",
      data: { query: auto.query, reason: auto.reason },
      resultIds: [created.watch.id],
    }, iso));
    enqueueConfirmedWatch(watchesFile.items, created.watches.items, now);
    return true;
  }

  function pendingCard(messageId: string): Message | null {
    const message = readMessages().items.find((item) => item.id === messageId && item.userId === ctx.userId);
    if (message === undefined || message.role !== "lumi" || message.card === null || message.card.status !== "pending") {
      return null;
    }
    return message;
  }

  function enqueueConfirmedWatch(before: readonly Watch[], after: readonly Watch[], now: Date): void {
    const known = new Set(before.map((item) => item.id));
    const created = after.find((item) => item.userId === ctx.userId && !known.has(item.id));
    if (created === undefined) return;
    enqueueTimer({ kind: "watch", targetId: created.id, scheduledFor: now.toISOString() });
  }

  function todoForWatchConfirm(message: Message): Todo | null {
    if (message.jobId === null) return null;
    const job = readJobs().items.find((item) => item.id === message.jobId && item.userId === ctx.userId);
    if (job === undefined || job.messageId === null) return null;
    const source = readMessages().items.find((item) => item.id === job.messageId);
    if (source === undefined || source.context === null || source.context.kind !== "todo") return null;
    return findOwnTodo(source.context.id);
  }

  function addTodoFrom(message: Message, now: Date): void {
    if (message.card === null) return;
    const card = parseTodoCard(message.card.data);
    if (card === null) return;
    const watchesFile = readWatchesFile();
    const planned = confirmTodoCard(readTodos(), watchesFile, readGoals().items, card, message.id, ctx.userId, now, ctx.random, chatRules().watch);
    ctx.store.write("todos", todosFileSchema, planned.todos);
    ctx.store.write("watches", watchesFileSchema, planned.watches);
    replaceMessage({ ...message, card: { ...message.card, status: "confirmed", data: planned.card, resultIds: planned.resultIds } });
    enqueueConfirmedWatch(watchesFile.items, planned.watches.items, now);
  }

  function editFrom(message: Message, now: Date): void {
    if (message.card === null) return;
    const card = readEditCard(message.card.data);
    if (card === null) return;
    const planned = confirmEditCard(readTodos(), readGoals(), readWatchesFile(), card, ctx.userId, now, ctx.random);
    if (!planned.ok) return;
    ctx.store.write("todos", todosFileSchema, planned.todos);
    ctx.store.write("goals", goalsFileSchema, planned.goals);
    ctx.store.write("watches", watchesFileSchema, planned.watches);
    replaceMessage({ ...message, card: { ...message.card, status: "confirmed", resultIds: planned.resultIds } });
  }

  function endGoalsFrom(message: Message, now: Date): void {
    if (message.card === null) return;
    const data = readGoalEndCard(message.card.data);
    if (data === null) return;
    const live = data.items.filter((item) => findOwnGoal(item.id)?.status === "active");
    for (const item of live) endGoal(item.id, data.how, now);
    // 出卡以后在目标页点掉了：不说是这次办的
    const card = live.length > 0
      ? { ...message.card, status: "confirmed" as const, resultIds: live.map((item) => item.id) }
      : { ...message.card, status: "declined" as const, data: { ...data, gone: true } };
    replaceMessage({ ...message, card });
  }

  /** 已经开始的追踪，卡片上还能点「跌 1% 才说」：只改条件，起点不动 */
  function changeStarted(messageId: string, query: string | undefined): void {
    const message = readMessages().items.find((item) => item.id === messageId && item.userId === ctx.userId);
    if (query === undefined || message?.card?.kind !== "watch" || message.card.status !== "confirmed") return;
    const card = readWatchCard(message.card.data);
    const watch = ownActiveWatch(message.card.resultIds[0] ?? null);
    if (card === null || watch === null) return;
    writeWatch({ ...watch, query });
    replaceMessage({ ...message, card: { ...message.card, data: { ...card, query } } });
  }

  function handleCardConfirm(event: Event): void {
    if (event.type !== "card_confirm") return;
    const message = pendingCard(event.payload.messageId);
    if (message === null || message.card === null) {
      changeStarted(event.payload.messageId, event.payload.edits?.query);
      succeed(event.id);
      return;
    }
    const now = ctx.clock.now();
    const book = chatRules();
    const goalsFile = ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] });
    const watchesFile = ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] });
    if (message.card.kind === "goal") {
      const card = parseGoalCard(message.card.data);
      if (card === null) {
        succeed(event.id);
        return;
      }
      const planned = confirmGoalCard(
        goalsFile,
        watchesFile,
        card,
        message.id,
        ctx.userId,
        now,
        ctx.random,
        book.watch.checkAt,
      );
      ctx.store.write("goals", goalsFileSchema, planned.goals);
      ctx.store.write("watches", watchesFileSchema, planned.watches);
      replaceMessage({ ...message, card: { ...message.card, status: "confirmed", resultIds: planned.resultIds } });
      enqueueConfirmedWatch(watchesFile.items, planned.watches.items, now);
      succeed(event.id);
      return;
    }
    if (message.card.kind === "todo") {
      addTodoFrom(message, now);
      succeed(event.id);
      return;
    }
    if (ALL_CARDS.has(message.card.kind)) {
      for (const id of readAllTodosCard(message.card.data)) {
        const one = pendingCard(id);
        if (one?.card?.kind === "todo") addTodoFrom(one, now);
        if (one?.card?.kind === "edit") editFrom(one, now);
      }
      replaceMessage({ ...message, card: { ...message.card, status: "confirmed" } });
      succeed(event.id);
      return;
    }
    if (message.card.kind === "delete") {
      const data = readDeleteCard(message.card.data);
      const restore: RestoreItem[] = [];
      for (const item of data?.items ?? []) {
        const todo = findOwnTodo(item.id);
        if (todo !== null && todo.status !== "deleted") restore.push(...removeTodo(todo, now));
      }
      const undoId = newId("u", ctx.random);
      if (restore.length > 0) remember(undoId, clip(`已删除${(data?.items ?? []).map((item) => `「${item.title}」`).join("")}`, 200), restore, now);
      replaceMessage({ ...message, card: { ...message.card, status: "confirmed", data: { ...data, undoId } } });
      succeed(event.id);
      return;
    }
    if (message.card.kind === "watch") {
      const drafted = readWatchCard(message.card.data);
      if (drafted === null) {
        succeed(event.id);
        return;
      }
      const card = { ...drafted, query: event.payload.edits?.query ?? drafted.query };
      const planned = confirmWatchCard(
        watchesFile,
        card,
        ctx.userId,
        now,
        ctx.random,
        book.watch,
        findOwnTodo(message.card.resultIds.find((id) => id.startsWith("t_")) ?? "") ?? todoForWatchConfirm(message),
        goalsFile.items.find((goal) => goal.userId === ctx.userId && goal.status === "active" && message.card?.resultIds.includes(goal.id) === true)?.id ?? null,
      );
      ctx.store.write("watches", watchesFileSchema, planned.watches);
      replaceMessage({ ...message, card: { ...message.card, status: "confirmed", ...(card.query === drafted.query ? {} : { data: card }), resultIds: planned.resultIds } });
      enqueueConfirmedWatch(watchesFile.items, planned.watches.items, now);
      succeed(event.id);
      return;
    }
    if (message.card.kind === "edit") {
      editFrom(message, now);
      succeed(event.id);
      return;
    }
    if (message.card.kind === "goal_end") {
      endGoalsFrom(message, now);
      succeed(event.id);
      return;
    }
    if (message.card.kind === "progress") {
      const card = readProgressCard(message.card.data);
      if (card === null) {
        succeed(event.id);
        return;
      }
      const planned = confirmProgressCard(goalsFile, readTodos(), card, message.id, ctx.userId, now, ctx.random);
      if (!planned.ok) {
        succeed(event.id);
        return;
      }
      ctx.store.write("goals", goalsFileSchema, planned.goals);
      ctx.store.write("todos", todosFileSchema, planned.todos);
      replaceMessage({ ...message, card: { ...message.card, status: "confirmed", resultIds: planned.resultIds } });
      succeed(event.id);
      return;
    }
    if (message.card.kind === "note") {
      applyNoteConfirm(message, now);
      succeed(event.id);
      return;
    }
    succeed(event.id);
  }

  function applyNoteConfirm(message: Message, now: Date): void {
    if (message.card === null || message.card.kind !== "note") return;
    const stored = readStoredNote(message.card.data);
    if (stored === null) return;
    const todo = findOwnTodo(stored.todoId);
    if (todo === null || todo.status !== "open" || todo.kind !== "once") return;
    const news = readNewsCard(stored.newsId, ctx.readReport);
    if (news === null) return;
    const existing = findBrief(todo.id);
    const taken = new Set(readMaterials().map((item) => item.id));
    const material = addBriefNote({
      existing,
      id: existing?.id ?? allocate("m", taken),
      userId: ctx.userId,
      todoId: todo.id,
      now: now.toISOString(),
      text: stored.text,
      sources: citedCardSources(news.report, news.card.body),
    });
    if (material === null) return;
    const parsed = materialSchema.safeParse(material);
    if (!parsed.success) return;
    saveMaterial(parsed.data, existing === null);
    replaceMessage({ ...message, card: { ...message.card, status: "confirmed", resultIds: [parsed.data.id] } });
  }

  function handleWatchEnd(event: Event): boolean {
    if (event.type !== "watch_stop" && event.type !== "watch_remove") return false;
    const now = ctx.clock.now();
    const file = ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] });
    const watch = file.items.find((item) => item.id === event.payload.watchId && item.userId === ctx.userId);
    if (watch === undefined || watch.status !== "active") {
      succeed(event.id);
      return true;
    }
    const text = event.type === "watch_stop" ? stoppedNotice(watch.query) : `已移除「${watch.query}」`;
    remember(event.payload.undoId, text, endWatch(watch, event.type === "watch_stop" ? "stopped" : "removed", now), now);
    succeed(event.id);
    return true;
  }

  function handleCardDecline(event: Event): void {
    if (event.type !== "card_decline") return;
    const message = pendingCard(event.payload.messageId);
    if (message === null || message.card === null) {
      succeed(event.id);
      return;
    }
    if (ALL_CARDS.has(message.card.kind)) {
      for (const id of readAllTodosCard(message.card.data)) {
        const one = pendingCard(id);
        if (one !== null && one.card !== null) replaceMessage({ ...one, card: { ...one.card, status: "declined" } });
      }
    }
    replaceMessage({ ...message, card: { ...message.card, status: "declined" } });
    succeed(event.id);
  }

  function settleStaleJobs(): void {
    const iso = ctx.clock.now().toISOString();
    const file = readJobs();
    const stale = staleJobs(file.items, ctx.userId);
    if (stale.length === 0) return;
    const failed = new Map(stale.map((job) => [job.id, finishJob(job, false, job.tokens, iso)]));
    ctx.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: file.items.map((job) => failed.get(job.id) ?? job),
    });
    const messages = readMessages();
    const taken = new Set(messages.items.map((item) => item.id));
    const extra: Message[] = [];
    for (const job of stale) {
      if (job.kind !== "chat") continue;
      const id = allocate("c", taken);
      taken.add(id);
      extra.push(lumiMessage(id, CHAT_RESTARTED, job.id, null, iso));
    }
    if (extra.length === 0) return;
    ctx.store.write("messages", messagesFileSchema, { version: 1, items: [...messages.items, ...extra] });
  }

  function applyJobProgress(event: Event): void {
    if (event.type !== "job_progress") return;
    const job = readJobs().items.find((item) => item.id === event.payload.jobId && item.userId === ctx.userId);
    if (job !== undefined && job.status === "running") {
      replaceJob({
        ...job,
        progress: {
          stage: event.payload.stage,
          pagesRead: Math.max(job.progress.pagesRead, event.payload.pagesRead),
        },
      });
    }
    succeed(event.id);
  }

  function hasTodayBriefing(): boolean {
    const today = localDate(ctx.clock.now());
    const file = ctx.store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    return file.items.some((item) => item.userId === ctx.userId && item.date === today);
  }

  function startBriefing(eventId: string): void {
    if (jobState.running) {
      succeed(eventId);
      return;
    }
    // 同步抛错也算长任务失败:收成失败结果后照常标 done 并走 watch,从而入队 job_done。
    let job: Promise<BriefingJobResult>;
    try {
      job = startJob();
    } catch (error) {
      job = Promise.resolve({ reportId: null, error: errorText(error) });
    }
    jobState = { running: true, startedAt: ctx.clock.now().toISOString() };
    succeed(eventId);
    watch(job);
  }

  function handle(event: Event): void {
    if (handleTodo(event)) return;
    if (handleGoal(event)) return;
    if (event.type === "timer_due" && event.payload.kind === "briefing") {
      if (hasTodayBriefing()) {
        succeed(event.id);
        return;
      }
      startBriefing(event.id);
      return;
    }
    if (handleReminder(event)) return;
    if (handleWatchEnd(event)) return;
    if (event.type === "generate_briefing") {
      startBriefing(event.id);
      return;
    }
    if (event.type === "job_done" && event.payload.job === "briefing") {
      writeBriefing(event.payload.reportId);
      succeed(event.id);
      return;
    }
    if (event.type === "chat_send") {
      handleChatSend(event);
      return;
    }
    if (event.type === "card_confirm") {
      handleCardConfirm(event);
      return;
    }
    if (event.type === "card_decline") {
      handleCardDecline(event);
      return;
    }
    if (event.type === "job_done" && event.payload.job === "chat") {
      handleChatDone(event);
      return;
    }
    if (event.type === "job_done" && event.payload.job === "check") {
      handleCheckDone(event);
      return;
    }
    if (event.type === "job_done" && event.payload.job === "material") {
      handleMaterialDone(event);
      return;
    }
    if (event.type === "job_progress") {
      applyJobProgress(event);
      return;
    }
    if (handleSuggestion(event)) return;
    if (event.type === "memory_edit" && event.payload.action === "set_markdown") {
      writeMemoryText(normalizeNewlines(event.payload.text));
      succeed(event.id);
      return;
    }
    fail(event.id, `暂不支持的事件类型:${event.type}`);
  }

  async function runOnce(): Promise<boolean> {
    const file = readEvents();
    if (file === idleFile) return false;
    const event = nextOwn(file);
    if (event === null) {
      idleFile = file;
      return false;
    }
    try {
      handle(event);
    } catch (error) {
      fail(event.id, errorText(error));
    }
    return true;
  }

  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
      while (started && kickAgain) {
        kickAgain = false;
        while (started) {
          const did = await runOnce();
          if (!did) break;
        }
      }
    } finally {
      pumping = false;
      if (started && kickAgain) void pump();
    }
  }

  function kick(): void {
    if (!started) return;
    kickAgain = true;
    void pump();
  }

  function waitFor(eventId: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve) => {
      const check = (): void => {
        const event = readEvents().items.find((item) => item.id === eventId);
        if (event !== undefined && event.status !== "pending") {
          resolve();
          return;
        }
        const left = deadline - Date.now();
        if (left <= 0) {
          resolve();
          return;
        }
        setTimeout(check, Math.min(20, left));
      };
      check();
    });
  }

  function start(): void {
    if (started) return;
    settleStaleJobs();
    rollWatchSchedule(ctx.clock.now().getTime());
    started = true;
    timer = setInterval(() => {
      kick();
    }, 1000);
    timer.unref();
    kick();
  }

  function stop(): void {
    started = false;
    kickAgain = false;
    if (timer !== null) clearInterval(timer);
    timer = null;
  }

  return {
    runOnce,
    kick,
    leave() {
      leaving = true;
    },
    settleInterrupted: settleStaleJobs,
    waitFor,
    queued: () => workQueue.map((item) => item.targetId),
    start,
    stop,
    briefingJobState: () => ({ ...jobState }),
    enqueueTimer,
  };
}
