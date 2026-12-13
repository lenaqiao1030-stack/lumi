import {
  createAdjustableClock,
  createClockOffset,
  enqueue,
  newId,
} from "../../src/pa/index.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { createWorker, type WorkerContext } from "../../src/pa/worker.js";
import type { ListJobInput, ListRun } from "../../src/assistant/material.js";
import {
  defaultSettings,
  eventsFileSchema,
  goalsFileSchema,
  materialsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Goal,
  type Material,
  type Suggestion,
  type Watch,
} from "../../src/schemas/index.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";
import {
  briefSource,
  listSource,
  reminderSources,
  watchSource,
  type TimerSource,
} from "../../src/pa/timers.js";
import {
  USER,
  emptyEvents,
  flushMicrotasks,
  jobsOf,
  localIso,
  makeRunningCheckJob,
} from "./watch-check-harness.js";
import { sampleGoal, BRIEF_TODAY, makeRunningMaterialJob } from "./brief-harness.js";

export const LIST_TODAY = BRIEF_TODAY;
export const LIST_URL = "https://jobs.example/list-target";

export function validListJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    items: [{ title: "AI 产品经理", meta: "Northwind · 上海", sourceId: "s1" }],
    ...overrides,
  });
}

export function listMaterial(goalId: string, overrides: Partial<Material> = {}): Material {
  const now = new Date(2026, 11, 14, 9, 0, 0).toISOString();
  return {
    id: "m_list00000001",
    userId: USER,
    todoId: null,
    goalId,
    type: "list",
    title: "清单",
    content: {
      type: "list",
      items: [{ title: "AI 产品经理", meta: "Northwind · 上海", sourceId: "s1" }],
    },
    sources: [{ id: "s1", url: LIST_URL, title: "招聘页" }],
    updatedAt: now,
    createdAt: now,
    ...overrides,
  };
}

export function goalListReady(goalId: string, materialId: string, overrides: Partial<Suggestion> = {}): Suggestion {
  const now = new Date(2026, 11, 14, 9, 0, 0).toISOString();
  return {
    id: "s_listready001",
    userId: USER,
    kind: "ready",
    todoId: null,
    goalId,
    materialId,
    runId: null,
    headline: "清单整理好了",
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

export function withGoalWatch(goalId: string, overrides: Partial<Watch> = {}): Watch {
  return {
    id: "w_listgoal0001",
    userId: USER,
    query: "AI 产品经理岗位",
    source: "with_goal",
    todoId: null,
    goalId,
    reason: null,
    until: null,
    nextCheckAt: new Date(2026, 11, 14, 9, 0, 0).toISOString(),
    status: "active",
    endReason: null,
    endedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

export type ListWorkerContext = WorkerContext & {
  runList?: (input: ListJobInput) => Promise<ListRun>;
};

export interface ListHarness {
  store: Store;
  clock: ReturnType<typeof createAdjustableClock>;
  worker: ReturnType<typeof createWorker>;
  push: (type: import("../../src/schemas/index.js").Event["type"], payload: import("../../src/schemas/index.js").Event["payload"]) => void;
  runListCalls: ListJobInput[];
}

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

export function bootListWorker(options: {
  real?: Date;
  sources?: readonly TimerSource[];
  runList?: (input: ListJobInput) => Promise<ListRun>;
} = {}): ListHarness {
  const real = options.real ?? new Date(2026, 11, 14, 9, 0, 0, 0);
  const offset = createClockOffset(0);
  const clock = createAdjustableClock(() => real, offset);
  const store = createMemoryStore();
  const random = countingRandom();
  withUniqueEventIds(store, random);
  const cursor = { ms: null as number | null };
  let serial = 0;
  const runListCalls: ListJobInput[] = [];
  const runList =
    options.runList ??
    (async (input: ListJobInput) => {
      runListCalls.push(input);
      return { ok: false as const, error: "测试桩未配置", tokens: 0 };
    });
  const worker = createWorker({
    store,
    clock,
    userId: USER,
    random,
    rules: DEFAULT_RULES,
    runList,
    clockDrive: {
      realNow: () => real,
      offset,
      rules: DEFAULT_RULES,
      sources: options.sources ?? [...reminderSources, watchSource, briefSource, listSource],
      readData: () => ({
        todos: store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
        goals: store.read("goals", goalsFileSchema, { version: 1, items: [] }).items,
        watches: store.read("watches", watchesFileSchema, { version: 1, items: [] }).items,
        materials: store.read("materials", materialsFileSchema, { version: 1, items: [] }).items,
        settings: defaultSettings(),
      }),
      setLastScanMs(ms: number) {
        cursor.ms = ms;
      },
    },
  } as ListWorkerContext);

  function push(type: import("../../src/schemas/index.js").Event["type"], payload: import("../../src/schemas/index.js").Event["payload"]): void {
    serial += 1;
    const file = store.read("events", eventsFileSchema, emptyEvents());
    const next = enqueue(file, { userId: USER, type, payload }, clock.now(), () => serial / 36);
    store.write("events", eventsFileSchema, next.file);
  }

  return { store, clock, worker, push, runListCalls };
}

export function seedListGoal(live: ListHarness): { goal: Goal; watch: Watch } {
  const goal = sampleGoal();
  const watch = withGoalWatch(goal.id);
  live.store.write("goals", goalsFileSchema, { version: 1, items: [goal] });
  live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
  live.store.write("todos", todosFileSchema, { version: 1, items: [] });
  return { goal, watch };
}

export const OK_LIST: ListRun = {
  ok: true,
  output: {
    items: [{ title: "岗位仍在招", meta: "Northwind · 上海", sourceId: "s1" }],
  },
  sources: [{ id: "s1", title: "招聘页", url: LIST_URL }],
  tokens: 4,
};

export {
  goalsOf,
  materialsOf,
  suggestionsOf,
  todosOf,
  watchesOf,
} from "./brief-harness.js";
export {
  USER,
  flushMicrotasks,
  jobsOf,
  localIso,
  makeRunningCheckJob,
  makeRunningMaterialJob,
  sampleGoal,
};