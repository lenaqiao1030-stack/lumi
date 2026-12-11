import { readFileSync } from "node:fs";
import type { Limits, ModelClient } from "../agent/index.js";
import type { CliDeps } from "../cli/run.js";
import {
  briefingsFileSchema,
  clockFileSchema,
  eventsFileSchema,
  goalSchema,
  goalsFileSchema,
  type Goal,
  type GoalsFile,
  materialSchema,
  materialsFileSchema,
  memoryFactSchema,
  memoryFileSchema,
  noticeSchema,
  noticesFileSchema,
  reportSchema,
  suggestionSchema,
  suggestionsFileSchema,
  timerDedupeKey,
  todoSchema,
  todosFileSchema,
  watchSchema,
  watchesFileSchema,
  type Briefing,
  type Event,
  type EventsFile,
  type Material,
  type MemoryFile,
  type Notice,
  type NoticesFile,
  type Suggestion,
  type Todo,
  type TodosFile,
  type Watch,
} from "../schemas/index.js";
import type { Store } from "../store/index.js";
import type { SearchProvider } from "../tools/index.js";
import type { ClockOffset } from "./clock.js";
import { localDate } from "./clock.js";
import { newBriefingId, newId } from "./ids.js";
import { enqueue, markDone, markFailed, type EnqueueInput } from "./inbox.js";
import { repeatToday } from "./repeat.js";
import { DEFAULT_RULES, type Rules } from "./rules.js";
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
  editTodo,
  moveTodo,
  setTodoDate,
  timeLabel,
  undoDone,
  type TodoEditFields,
} from "./todos.js";
import { createUndoRegistry, type RestoreItem, type UndoRegistry } from "./undo.js";

const ERROR_CHARS = 500;
const REPORT_ID = /^\d{4}-\d{2}-\d{2}-ai$/;
const ONCE_FIELDS = new Set(["title", "date", "time", "remind", "goalId"]);
const REPEAT_FIELDS = new Set(["title", "repeat", "goalId"]);
const DATE_KINDS = new Set(["time_change", "overdue", "trim"]);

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
  decide: { dailyMax: number };
  undo: { seconds: number };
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
  random: () => number;
  redactSecrets?: readonly string[];
  stderr?: (text: string) => void;
  undo?: UndoRegistry;
  /** P-04 传入规则。撤销有效期用 undo.seconds。 */
  rules?: WorkerRules;
  clockDrive?: ClockDrive;
  runBriefingJob?: () => Promise<BriefingJobResult>;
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
  start(): void;
  stop(): void;
  briefingJobState(): BriefingJobState;
  enqueueTimer(point: DuePoint): void;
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
  let pumping = false;
  let kickAgain = false;
  let timer: ReturnType<typeof setInterval> | null = null;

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

  function resolveDateSuggestions(todoId: string, iso: string): void {
    const file = ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] });
    const items = file.items.map((item) => {
      if (item.userId !== ctx.userId || item.todoId !== todoId) return item;
      if (item.status !== "queued" && item.status !== "shown") return item;
      if (!DATE_KINDS.has(item.kind)) return item;
      return { ...item, status: "resolved" as const, resolution: "changed" as const, resolvedAt: iso };
    });
    ctx.store.write("suggestions", suggestionsFileSchema, { version: 1, items });
  }

  function remember(undoId: string | null, text: string, restore: RestoreItem[], now: Date): void {
    undo.record({
      id: undoId ?? newId("u", ctx.random),
      text,
      expiresAt: now.getTime() + rules.undo.seconds * 1000,
      restore,
    });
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
    if (item.store === "goals") {
      const file = ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] });
      ctx.store.write("goals", goalsFileSchema, { version: 1, items: mergeById(file.items, item, goalSchema) });
      return;
    }
    const memory = ctx.store.read("memory", memoryFileSchema, EMPTY_MEMORY);
    ctx.store.write("memory", memoryFileSchema, { ...memory, items: mergeById(memory.items, item, memoryFactSchema) });
  }

  function fieldsAllowed(todo: Todo, fields: TodoEditFields): boolean {
    const allow = todo.kind === "once" ? ONCE_FIELDS : REPEAT_FIELDS;
    return Object.keys(fields).every((key) => allow.has(key));
  }

  function isActiveGoal(goalId: string): boolean {
    const file = ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] });
    return file.items.some((goal) => goal.id === goalId && goal.userId === ctx.userId && goal.status === "active");
  }

  function watchRestore(watches: readonly Watch[]): RestoreItem[] {
    return watches.map((watch) => ({ store: "watches", id: watch.id, before: watch }));
  }

  function handleTodo(event: Event): boolean {
    const now = ctx.clock.now();
    const iso = now.toISOString();
    if (event.type === "todo_done") {
      const { file, todo } = ownTodo(event.payload.todoId);
      const beforeTodo = structuredClone(todo);
      ctx.store.write("todos", todosFileSchema, completeTodo(file, todo.id, now));
      const watches = endWatches(todo.id, "todo_done", iso);
      remember(event.payload.undoId, `已完成「${beforeTodo.title}」`, [
        { store: "todos", id: todo.id, before: beforeTodo },
        ...watchRestore(watches),
      ], now);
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
      const fields = event.payload.fields;
      if (!fieldsAllowed(todo, fields)) throw new TodoTransitionError("不能修改这些字段");
      if (fields.goalId !== undefined && fields.goalId !== null && !isActiveGoal(fields.goalId)) {
        throw new TodoTransitionError("只能关联进行中的目标");
      }
      ctx.store.write("todos", todosFileSchema, editTodo(file, todo.id, fields, now));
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
      const { file, todo } = ownTodo(event.payload.todoId);
      const beforeTodo = structuredClone(todo);
      ctx.store.write("todos", todosFileSchema, deleteTodo(file, todo.id, now));
      const watches = endWatches(todo.id, "todo_deleted", iso);
      const materials = removeMaterials(todo.id);
      const suggestions = expireSuggestions(todo.id);
      remember(event.payload.undoId, `已删除「${beforeTodo.title}」`, [
        { store: "todos", id: todo.id, before: beforeTodo },
        ...watchRestore(watches),
        ...materials.map((material) => ({ store: "materials" as const, id: material.id, before: material })),
        ...suggestions.map((suggestion) => ({ store: "suggestions" as const, id: suggestion.id, before: suggestion })),
      ], now);
      succeed(event.id);
      return true;
    }
    if (event.type === "date_change") {
      if (event.payload.target.kind !== "todo") return false;
      const { file, todo } = ownTodo(event.payload.target.id);
      ctx.store.write("todos", todosFileSchema, setTodoDate(file, todo.id, event.payload.date, event.payload.time, now));
      resolveDateSuggestions(todo.id, iso);
      succeed(event.id);
      return true;
    }
    if (event.type === "undo") {
      const entry = undo.take(event.payload.undoId, now.getTime());
      if (entry !== null) {
        try {
          for (const item of entry.restore) applyRestore(item);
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
    if (action === "reset") {
      drive.offset.set(0);
      ctx.store.write("clock", clockFileSchema, { version: 1, offsetMs: 0 });
      drive.setLastScanMs(drive.realNow().getTime());
      return;
    }
    if (action === "next_due") {
      const next = duePoints(drive.sources, drive.readData(), nowMs, nowMs + 30 * 86_400_000, drive.rules)[0];
      if (next === undefined) return;
      const at = new Date(next.scheduledFor).getTime();
      moveClock(at);
      applyDue(next);
      drive.setLastScanMs(at);
      return;
    }
    const nextMs = nowMs + 86_400_000;
    const points = duePoints(drive.sources, drive.readData(), nowMs, nextMs, drive.rules);
    for (const point of points) {
      moveClock(new Date(point.scheduledFor).getTime());
      applyDue(point);
    }
    moveClock(nextMs);
    drive.setLastScanMs(nextMs);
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

  function handleReminder(event: Event): boolean {
    if (event.type === "timer_due") {
      if (event.payload.kind === "remind" || event.payload.kind === "repeat") applyDue(event.payload);
      succeed(event.id);
      return true;
    }
    if (event.type === "repeat_tick") {
      const { file, todo } = ownTodo(event.payload.todoId);
      if (todo.kind !== "repeat" || todo.status !== "open" || todo.repeat === null) {
        throw new TodoTransitionError("这条待办不能计次");
      }
      const today = localDate(ctx.clock.now());
      const count = todo.repeatLog !== null && todo.repeatLog.date === today ? todo.repeatLog.count + 1 : 1;
      const next: Todo = { ...todo, repeatLog: { date: today, count }, lastTouchedAt: ctx.clock.now().toISOString() };
      ctx.store.write("todos", todosFileSchema, {
        version: file.version,
        items: file.items.map((item) => (item.id === todo.id ? next : item)),
      });
      if (event.payload.noticeId !== null) dismissNotice(event.payload.noticeId, ctx.clock.now().toISOString());
      succeed(event.id);
      return true;
    }
    if (event.type === "notice_dismiss") {
      dismissNotice(event.payload.noticeId, ctx.clock.now().toISOString());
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

  function resolveGoalSuggestions(goalId: string, resolution: "achieved" | "ended" | "changed", iso: string): void {
    const file = ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] });
    const items = file.items.map((item) => {
      if (item.userId !== ctx.userId || item.goalId !== goalId || item.kind !== "goal_due") return item;
      if (item.status !== "queued" && item.status !== "shown") return item;
      return { ...item, status: "resolved" as const, resolution, resolvedAt: iso };
    });
    ctx.store.write("suggestions", suggestionsFileSchema, { version: 1, items });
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
      const { file, goal } = ownGoal(event.payload.goalId);
      const next = event.type === "goal_achieve" ? achieveGoal(file, goal.id, now) : abandonGoal(file, goal.id, now);
      ctx.store.write("goals", goalsFileSchema, next);
      endGoalWatches(goal.id, iso);
      resolveGoalSuggestions(goal.id, event.type === "goal_achieve" ? "achieved" : "ended", iso);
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

  function handle(event: Event): void {
    if (handleTodo(event)) return;
    if (handleGoal(event)) return;
    if (handleReminder(event)) return;
    if (event.type === "generate_briefing") {
      if (jobState.running) {
        succeed(event.id);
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
      succeed(event.id);
      watch(job);
      return;
    }
    if (event.type === "job_done" && event.payload.job === "briefing") {
      writeBriefing(event.payload.reportId);
      succeed(event.id);
      return;
    }
    fail(event.id, `暂不支持的事件类型:${event.type}`);
  }

  async function runOnce(): Promise<boolean> {
    const event = nextOwn(readEvents());
    if (event === null) return false;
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
    waitFor,
    start,
    stop,
    briefingJobState: () => ({ ...jobState }),
    enqueueTimer,
  };
}
