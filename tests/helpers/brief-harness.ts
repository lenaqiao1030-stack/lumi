import {
  createAdjustableClock,
  createClockOffset,
  enqueue,
  newId,
} from "../../src/pa/index.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { createWorker, type WorkerContext } from "../../src/pa/worker.js";
import type { BriefJobInput, BriefRun } from "../../src/assistant/material.js";
import {
  defaultSettings,
  eventsFileSchema,
  goalsFileSchema,
  materialsFileSchema,
  suggestionsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Goal,
  type Material,
  type Suggestion,
  type Todo,
  type Watch,
} from "../../src/schemas/index.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";
import { reminderSources, watchSource, type TimerSource } from "../../src/pa/timers.js";
import {
  emptyEvents,
  flushMicrotasks,
  jobsOf,
  localIso,
  makeActiveWatch,
  makeLinkedTodo,
  makeRunningCheckJob,
  USER,
} from "./watch-check-harness.js";

export {
  USER,
  emptyEvents,
  flushMicrotasks,
  jobsOf,
  localIso,
  makeActiveWatch,
  makeLinkedTodo,
  makeRunningCheckJob,
};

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

export const BRIEF_TODAY = "2026-12-14";
export const BRIEF_URL = "https://jobs.example/anthropic";

export function validBriefJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    recent: [{ text: "岗位仍在招[s1]", sourceIds: ["s1"], needsDecision: false }],
    questions: [{ text: "可能被问到的产品案例" }],
    ...overrides,
  });
}

export function briefMaterial(todoId: string, overrides: Partial<Material> = {}): Material {
  const now = new Date(2026, 11, 14, 9, 0, 0).toISOString();
  return {
    id: "m_brief0000001",
    userId: USER,
    todoId,
    goalId: null,
    type: "brief",
    title: "速览",
    content: {
      type: "brief",
      recent: [{ text: "已有速览内容[s1]", sourceIds: ["s1"], needsDecision: true }],
      questions: [{ text: "准备作品集" }],
    },
    sources: [{ id: "s1", url: BRIEF_URL, title: "招聘页" }],
    updatedAt: now,
    createdAt: now,
    ...overrides,
  };
}

export function readySuggestion(todoId: string, materialId: string, overrides: Partial<Suggestion> = {}): Suggestion {
  const now = new Date(2026, 11, 14, 9, 0, 0).toISOString();
  return {
    id: "s_ready0000001",
    userId: USER,
    kind: "ready",
    todoId,
    goalId: null,
    materialId,
    runId: null,
    headline: "速览写好了",
    proposedDate: null,
    proposedTime: null,
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: now,
    shownAt: now,
    resolvedAt: null,
    ...overrides,
  };
}

export function briefTodo(overrides: Partial<Todo> = {}): Todo {
  return {
    ...makeLinkedTodo("t_brief0000001"),
    date: "2026-12-16",
    time: "10:00",
    title: "Anthropic 面试",
    ...overrides,
  };
}

export function briefWatch(todoId: string, overrides: Partial<Watch> = {}): Watch {
  return {
    ...makeActiveWatch({ id: "w_brief0000001", source: "with_todo", todoId, goalId: null }),
    query: "Anthropic 产品经理招聘",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

export function sampleGoal(): Goal {
  return {
    id: "g_brief0000001",
    userId: USER,
    title: "拿到 AI 产品经理 offer",
    context: [
      {
        id: "k_briefctx0001",
        label: "方向",
        text: "AI 产品",
        sourceMessageId: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    deadline: "2027-06-01",
    status: "active",
    endedAt: null,
    sourceMessageId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
  };
}

export type BriefWorkerContext = WorkerContext & {
  runBrief?: (input: BriefJobInput) => Promise<BriefRun>;
  runCheck?: WorkerContext["runCheck"];
};

export interface BriefHarness {
  store: Store;
  clock: ReturnType<typeof createAdjustableClock>;
  worker: ReturnType<typeof createWorker>;
  push: (type: import("../../src/schemas/index.js").Event["type"], payload: import("../../src/schemas/index.js").Event["payload"]) => void;
  runBriefCalls: BriefJobInput[];
}

export function bootBriefWorker(options: {
  real?: Date;
  sources?: readonly TimerSource[];
  runBrief?: (input: BriefJobInput) => Promise<BriefRun>;
  runCheck?: BriefWorkerContext["runCheck"];
} = {}): BriefHarness {
  const real = options.real ?? new Date(2026, 11, 14, 9, 0, 0, 0);
  const offset = createClockOffset(0);
  const clock = createAdjustableClock(() => real, offset);
  const store = createMemoryStore();
  const random = countingRandom();
  withUniqueEventIds(store, random);
  const cursor = { ms: null as number | null };
  let serial = 0;
  const runBriefCalls: BriefJobInput[] = [];
  const runBrief =
    options.runBrief ??
    (async (input: BriefJobInput) => {
      runBriefCalls.push(input);
      return { ok: false as const, error: "测试桩未配置", tokens: 0 };
    });
  const worker = createWorker({
    store,
    clock,
    userId: USER,
    random,
    rules: DEFAULT_RULES,
    runBrief,
    runCheck: options.runCheck,
    clockDrive: {
      realNow: () => real,
      offset,
      rules: DEFAULT_RULES,
      sources: options.sources ?? [...reminderSources, watchSource],
      readData: () => ({
        todos: store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
        goals: store.read("goals", goalsFileSchema, { version: 1, items: [] }).items,
        watches: store.read("watches", watchesFileSchema, { version: 1, items: [] }).items,
        settings: defaultSettings(),
      }),
      setLastScanMs(ms: number) {
        cursor.ms = ms;
      },
    },
  } as BriefWorkerContext);

  function push(type: import("../../src/schemas/index.js").Event["type"], payload: import("../../src/schemas/index.js").Event["payload"]): void {
    serial += 1;
    const file = store.read("events", eventsFileSchema, emptyEvents());
    const next = enqueue(file, { userId: USER, type, payload }, clock.now(), () => serial / 36);
    store.write("events", eventsFileSchema, next.file);
  }

  return { store, clock, worker, push, runBriefCalls };
}

export function materialsOf(store: Store): Material[] {
  return store.read("materials", materialsFileSchema, { version: 1, items: [] }).items;
}

export function suggestionsOf(store: Store): Suggestion[] {
  return store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
}

export function todosOf(store: Store): Todo[] {
  return store.read("todos", todosFileSchema, { version: 1, items: [] }).items;
}

export function goalsOf(store: Store): Goal[] {
  return store.read("goals", goalsFileSchema, { version: 1, items: [] }).items;
}

export function watchesOf(store: Store): Watch[] {
  return store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
}

export function makeRunningMaterialJob(todoId: string, overrides: Partial<import("../../src/schemas/index.js").Job> = {}) {
  return {
    id: "j_materialrun1",
    userId: USER,
    kind: "material" as const,
    status: "running" as const,
    progress: { stage: "search" as const, pagesRead: 0 },
    messageId: null,
    targetId: todoId,
    attempt: 1,
    startedAt: localIso(2026, 12, 14, 9, 0),
    endedAt: null,
    tokens: 0,
    ...overrides,
  };
}

export function freshJobId(store: Store): string {
  const taken = new Set(jobsOf(store).map((job) => job.id));
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = newId("j", () => attempt / 8);
    if (!taken.has(id)) return id;
  }
  return "j_fallback0001";
}