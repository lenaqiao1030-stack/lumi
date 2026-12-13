import { createAdjustableClock, createClockOffset, enqueue, newId, nextWatchCheck } from "../../src/pa/index.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { createWorker, type WorkerContext } from "../../src/pa/worker.js";
import type { CheckJobInput, CheckRun } from "../../src/assistant/check.js";
import {
  bootChat,
  type ChatBoot,
  type ChatBootOptions,
  CHAT_USER,
} from "./chat-harness.js";
import { createHandler } from "../../src/server/handler.js";
import { createUndoRegistry } from "../../src/pa/undo.js";
import { DEFAULT_PORT, FIXED_CSRF } from "../server/helpers/harness.js";
import {
  defaultSettings,
  eventsFileSchema,
  jobsFileSchema,
  runsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Event,
  type EventsFile,
  type Job,
  type Run,
  type Todo,
  type Watch,
} from "../../src/schemas/index.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";
import { reminderSources, type TimerSource } from "../../src/pa/timers.js";

export const USER = "me";

function countingRandom(): () => number {
  let n = 0;
  return () => {
    n += 1;
    return (n % 36) / 36;
  };
}

function withUniqueEventIds(store: Store, random: () => number): void {
  const write = store.write.bind(store);
  store.write = ((name, schema, value) => {
    if (name !== "events" || typeof value !== "object" || value === null || !("items" in value)) {
      write(name, schema, value);
      return;
    }
    const file = value as unknown as { version: number; items: { id: string }[] };
    if (!Array.isArray(file.items)) {
      write(name, schema, value);
      return;
    }
    const seen = new Set<string>();
    const items = file.items.map((item) => {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        return item;
      }
      let id = newId("e", random);
      while (seen.has(id)) id = newId("e", random);
      seen.add(id);
      return { ...item, id };
    });
    write(name, schema, { ...file, items } as unknown as typeof value);
  }) as typeof store.write;
}

export function emptyEvents(): EventsFile {
  return { version: 1, items: [] };
}

export function localIso(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

export function makeActiveWatch(overrides: Partial<Watch> = {}): Watch {
  const nextCheckAt =
    overrides.nextCheckAt ?? localIso(2026, 12, 16, 8, 30);
  return {
    id: "w_watch0000001",
    userId: USER,
    query: "Anthropic 产品经理岗位",
    source: "explicit",
    todoId: null,
    goalId: null,
    reason: null,
    until: "2027-06-01",
    nextCheckAt,
    status: "active",
    endReason: null,
    endedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

export function linkedTodoWatch(todoId: string, overrides: Partial<Watch> = {}): Watch {
  return makeActiveWatch({
    id: "w_linked000001",
    source: "with_todo",
    todoId,
    goalId: null,
    ...overrides,
  });
}

export function makeLinkedTodo(id = "t_todo00000001"): Todo {
  return {
    id,
    userId: USER,
    title: "Northwind 面试",
    kind: "once",
    date: "2026-12-20",
    time: "10:00",
    remind: "none",
    repeat: null,
    repeatLog: null,
    goalId: null,
    order: 0,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: "2026-12-01T00:00:00.000Z",
    trimAsked: false,
    sourceMessageId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
  };
}

export function makeFailedRun(watchId: string, overrides: Partial<Run> = {}): Run {
  return {
    id: "r_failed000001",
    userId: USER,
    watchId,
    scheduledFor: localIso(2026, 12, 16, 8, 0),
    status: "failed",
    outcome: null,
    timeChange: null,
    body: null,
    sources: [],
    retryOf: null,
    jobId: "j_check0000001",
    createdAt: localIso(2026, 12, 16, 8, 0),
    ...overrides,
  };
}

export function makeRunningCheckJob(watchId: string, overrides: Partial<Job> = {}): Job {
  return {
    id: "j_checkrunning",
    userId: USER,
    kind: "check",
    status: "running",
    progress: { stage: "search", pagesRead: 0 },
    messageId: null,
    targetId: watchId,
    attempt: 1,
    startedAt: localIso(2026, 12, 16, 9, 0),
    endedAt: null,
    tokens: 0,
    ...overrides,
  };
}

export type CheckWorkerContext = WorkerContext & {
  runCheck?: (input: CheckJobInput) => Promise<CheckRun>;
};

export interface WatchCheckHarness {
  store: Store;
  clock: ReturnType<typeof createAdjustableClock>;
  worker: ReturnType<typeof createWorker>;
  offset: ReturnType<typeof createClockOffset>;
  cursor: { ms: number | null };
  push: (type: Event["type"], payload: Event["payload"]) => void;
  runCheckCalls: CheckJobInput[];
}

export function bootWatchCheck(options: {
  real?: Date;
  sources?: readonly TimerSource[];
  runCheck?: (input: CheckJobInput) => Promise<CheckRun>;
  rules?: WorkerContext["rules"];
}): WatchCheckHarness {
  const real = options.real ?? new Date(2026, 11, 16, 9, 0, 0, 0);
  const offset = createClockOffset(0);
  const clock = createAdjustableClock(() => real, offset);
  const store = createMemoryStore();
  const random = countingRandom();
  withUniqueEventIds(store, random);
  const cursor = { ms: null as number | null };
  let serial = 0;
  const runCheckCalls: CheckJobInput[] = [];
  const runCheck =
    options.runCheck ??
    (async (input: CheckJobInput) => {
      runCheckCalls.push(input);
      return { ok: false as const, error: "测试桩未配置", tokens: 0 };
    });
  const worker = createWorker({
    store,
    clock,
    userId: USER,
    random,
    rules: options.rules ?? DEFAULT_RULES,
    runCheck,
    clockDrive: {
      realNow: () => real,
      offset,
      rules: DEFAULT_RULES,
      sources: options.sources ?? reminderSources,
      readData: () => ({
        todos: store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
        goals: [],
        watches: store.read("watches", watchesFileSchema, { version: 1, items: [] }).items,
        settings: defaultSettings(),
      }),
      setLastScanMs(ms: number) {
        cursor.ms = ms;
      },
    },
  } as CheckWorkerContext);

  function push(type: Event["type"], payload: Event["payload"]): void {
    serial += 1;
    const file = store.read("events", eventsFileSchema, emptyEvents());
    const next = enqueue(file, { userId: USER, type, payload }, clock.now(), () => serial / 36);
    store.write("events", eventsFileSchema, next.file);
  }

  return { store, clock, worker, offset, cursor, push, runCheckCalls };
}

export async function flushMicrotasks(rounds = 3): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

export function jobsOf(store: Store): Job[] {
  return store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items;
}

export function runsOf(store: Store): Run[] {
  return store.read("runs", runsFileSchema, { version: 1, items: [] }).items;
}

export function pendingJobDone(store: Store) {
  return store
    .read("events", eventsFileSchema, emptyEvents())
    .items.filter((item) => item.type === "job_done" && item.status === "pending");
}

export function expectedNextNine(now: Date): string {
  return nextWatchCheck(now, DEFAULT_RULES.watch.checkAt);
}

export function bootChatWithRunCheck(
  options: ChatBootOptions & {
    runCheck?: (input: CheckJobInput) => Promise<CheckRun>;
  } = {},
): ChatBoot {
  const boot = bootChat(options);
  const random = options.random ?? countingRandom();
  withUniqueEventIds(boot.store, random);
  const undo = createUndoRegistry();
  const runCheck =
    options.runCheck ??
    (async () => ({
      ok: true as const,
      output: { outcome: "no_change" as const, timeChange: null, body: null },
      sources: [],
      tokens: 1,
    }));
  const worker = createWorker({
    store: boot.store,
    clock: boot.clock,
    userId: CHAT_USER,
    random,
    rules: options.rules ?? DEFAULT_RULES,
    undo,
    runChat: options.runChat,
    runCheck,
    runBriefingJob: async () => ({ reportId: null }),
  } as CheckWorkerContext);
  const handler = createHandler({
    store: boot.store,
    clock: boot.clock,
    userId: CHAT_USER,
    port: DEFAULT_PORT,
    csrfToken: FIXED_CSRF,
    rules: options.rules ?? DEFAULT_RULES,
    worker,
    undoState: {
      isActive(id, now) {
        return undo.isActive(id, now.getTime());
      },
    },
    readReport: () => null,
    briefingJobState: () => ({ running: false, startedAt: null }),
  });
  return { ...boot, worker, handler };
}

export function bootWorkerWithoutRunCheck(now: Date) {
  const store = createMemoryStore();
  const random = countingRandom();
  withUniqueEventIds(store, random);
  const clock = { now: () => now };
  const worker = createWorker({
    store,
    clock,
    userId: USER,
    random,
    runBriefingJob: async () => ({ reportId: null }),
  });
  function push(type: Event["type"], payload: Event["payload"]): void {
    const file = store.read("events", eventsFileSchema, emptyEvents());
    const next = enqueue(file, { userId: USER, type, payload }, clock.now(), () => 0.2);
    store.write("events", eventsFileSchema, next.file);
  }
  return { store, worker, push };
}