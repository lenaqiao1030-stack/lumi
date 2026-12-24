import { describe, expect, it } from "vitest";
import {
  createAdjustableClock,
  createClockOffset,
  enqueue,
  localDate,
  reminderSources,
} from "../../src/pa/index.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { runDaily } from "../../src/cli/daily.js";
import { createWorker, type WorkerContext } from "../../src/pa/worker.js";
import { createUndoRegistry, type UndoRegistry } from "../../src/pa/undo.js";
import {
  briefingsFileSchema,
  clockFileSchema,
  defaultSettings,
  eventsFileSchema,
  noticeSchema,
  noticesFileSchema,
  goalsFileSchema,
  jobsFileSchema,
  materialsFileSchema,
  suggestionsFileSchema,
  todoSchema,
  todosFileSchema,
  watchesFileSchema,
  type Event,
  type EventsFile,
  type Goal,
  type Material,
  type Suggestion,
  type Todo,
  type Watch,
} from "../../src/schemas/index.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";
import { createHarness, getRequest } from "../server/helpers/harness.js";

const USER = "me";
const NOW = new Date(2026, 11, 3, 8, 0, 0, 0);

function emptyEvents(): EventsFile {
  return { version: 1, items: [] };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function baseCtx(overrides: Partial<WorkerContext> = {}): WorkerContext {
  const store = overrides.store ?? createMemoryStore();
  return {
    store,
    clock: overrides.clock ?? { now: () => NOW },
    userId: USER,
    random: () => 0,
    redactSecrets: ["secret-key-9f3c"],
    runBriefingJob: async () => ({ reportId: null }),
    ...overrides,
  };
}

describe("pa worker", () => {
  it("AC-6: generate_briefing 启动一次假长任务;运行中再入队不重复启动", async () => {
    const store = createMemoryStore();
    const pending = deferred<{ reportId: string | null; error?: string }>();
    let calls = 0;
    const worker = createWorker(
      baseCtx({
        store,
        runBriefingJob: () => {
          calls += 1;
          return pending.promise;
        },
      }),
    );

    const first = enqueue(emptyEvents(), { userId: USER, type: "generate_briefing", payload: {} }, NOW, () => 0);
    store.write("events", eventsFileSchema, first.file);
    expect(await worker.runOnce()).toBe(true);
    expect(calls).toBe(1);
    const afterFirst = store.read("events", eventsFileSchema, emptyEvents());
    expect(afterFirst.items[0]?.status).toBe("done");

    const second = enqueue(afterFirst, { userId: USER, type: "generate_briefing", payload: {} }, NOW, () => 0.1);
    store.write("events", eventsFileSchema, second.file);
    expect(await worker.runOnce()).toBe(true);
    expect(calls).toBe(1);
    expect(store.read("events", eventsFileSchema, emptyEvents()).items[1]?.status).toBe("done");
    pending.resolve({ reportId: "2026-12-03-ai" });
    await flushMicrotasks();
  });

  it("AC-7: 假长任务结束后入队 job_done 并写入 briefings.json", async () => {
    const store = createMemoryStore();
    const job = deferred<{ reportId: string | null; error?: string }>();
    const worker = createWorker(
      baseCtx({
        store,
        runBriefingJob: () => job.promise,
      }),
    );

    const seeded = enqueue(emptyEvents(), { userId: USER, type: "generate_briefing", payload: {} }, NOW, () => 0);
    store.write("events", eventsFileSchema, seeded.file);
    await worker.runOnce();
    job.resolve({ reportId: "2026-12-03-ai" });
    await flushMicrotasks();
    await worker.runOnce();

    const events = store.read("events", eventsFileSchema, emptyEvents());
    expect(events.items.some((item) => item.type === "job_done" && item.status === "pending")).toBe(true);
    await worker.runOnce();

    const briefings = store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    expect(briefings.items).toHaveLength(1);
    const record = briefings.items[0];
    expect(record?.reportId).toBe("2026-12-03-ai");
    expect(record?.digestNoticeIds).toEqual([]);
    expect(record?.askNoticeIds).toEqual([]);
    expect(record?.id).toMatch(/^b_2026-12-03_[a-z0-9]{4}$/);
    expect(record?.date).toBe("2026-12-03");
  });

  it("AC-8: 假长任务失败或 reportId 为 null 时写入空 reportId;错误遮蔽密钥", async () => {
    const secret = "secret-key-9f3c";
    const store = createMemoryStore();
    const worker = createWorker(
      baseCtx({
        store,
        runBriefingJob: async () => {
          throw new Error(`boom ${secret}`);
        },
      }),
    );
    const seeded = enqueue(emptyEvents(), { userId: USER, type: "generate_briefing", payload: {} }, NOW, () => 0);
    store.write("events", eventsFileSchema, seeded.file);
    await worker.runOnce();
    await flushMicrotasks();
    await worker.runOnce();

    const briefings = store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    expect(briefings.items[0]?.reportId).toBeNull();
    const events = store.read("events", eventsFileSchema, emptyEvents());
    const done = events.items.find((item) => item.type === "job_done");
    expect(done?.payload).toMatchObject({ job: "briefing", reportId: null });
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(secret);

    const store2 = createMemoryStore();
    const worker2 = createWorker(
      baseCtx({
        store: store2,
        runBriefingJob: async () => ({ reportId: null, error: `缺报告 ${secret}` }),
      }),
    );
    const seeded2 = enqueue(emptyEvents(), { userId: USER, type: "generate_briefing", payload: {} }, NOW, () => 0.2);
    store2.write("events", eventsFileSchema, seeded2.file);
    await worker2.runOnce();
    await flushMicrotasks();
    await worker2.runOnce();
    const briefings2 = store2.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    expect(briefings2.items[0]?.reportId).toBeNull();

    const harness = createHarness();
    harness.store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [
        {
          id: "b_2026-12-03_aaaa",
          userId: USER,
          date: "2026-12-03",
          reportId: null,
          digestNoticeIds: [],
          askNoticeIds: [],
          createdAt: "2026-12-03T08:00:00.000Z",
        },
      ],
    });
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).toContain("今天的早报没写成，明天再来看。");
  });

  it("AC-8: 假长任务同步抛错时入队 job_done 且晨会 reportId 为 null;错误遮蔽密钥", async () => {
    const secret = "secret-key-9f3c";
    const store = createMemoryStore();
    const worker = createWorker(
      baseCtx({
        store,
        runBriefingJob: () => {
          throw new Error(`boom ${secret}`);
        },
      }),
    );
    const seeded = enqueue(emptyEvents(), { userId: USER, type: "generate_briefing", payload: {} }, NOW, () => 0);
    store.write("events", eventsFileSchema, seeded.file);
    await worker.runOnce();
    await flushMicrotasks();
    await worker.runOnce();
    let events = store.read("events", eventsFileSchema, emptyEvents());
    if (events.items.some((item) => item.type === "job_done" && item.status === "pending")) {
      await worker.runOnce();
      events = store.read("events", eventsFileSchema, emptyEvents());
    }

    const briefings = store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    expect(briefings.items).toHaveLength(1);
    expect(briefings.items[0]?.reportId).toBeNull();
    const done = events.items.find((item) => item.type === "job_done");
    expect(done?.payload).toMatchObject({ job: "briefing", reportId: null });
    expect(JSON.stringify(events)).not.toContain(secret);
  });

  it("AC-8: 入队 job_done 时 store.write 抛错不产生未处理拒绝,复位后仍可继续", async () => {
    const secret = "secret-key-9f3c";
    const memory = createMemoryStore();
    const logs: string[] = [];
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onRejection);
    const store: Store = {
      read(name, schema, empty) {
        return memory.read(name, schema, empty);
      },
      write(name, schema, value) {
        if (name === "events" && JSON.stringify(value).includes('"job_done"')) {
          throw new Error(`写入失败 ${secret}`);
        }
        memory.write(name, schema, value);
      },
    };
    try {
      const worker = createWorker(
        baseCtx({
          store,
          stderr: (text) => {
            logs.push(text);
          },
          runBriefingJob: async () => ({ reportId: "2026-12-03-ai" }),
        }),
      );
      const seeded = enqueue(emptyEvents(), { userId: USER, type: "generate_briefing", payload: {} }, NOW, () => 0);
      store.write("events", eventsFileSchema, seeded.file);
      await worker.runOnce();
      expect(worker.briefingJobState().running).toBe(true);
      await flushMicrotasks();
      await flushMicrotasks();
      await flushMicrotasks();

      expect(worker.briefingJobState()).toEqual({ running: false, startedAt: null });
      const logged = logs.join("");
      expect(logged).toContain("晨会 job_done 入队失败");
      expect(logged).toContain("***");
      expect(logged).not.toContain(secret);
      expect(rejections).toEqual([]);

      const current = memory.read("events", eventsFileSchema, emptyEvents());
      const follow = enqueue(
        current,
        {
          userId: USER,
          type: "settings_save",
          payload: { briefing: { time: "08:00", interests: "", relatedFirst: true } },
        },
        NOW,
        () => 0.4,
      );
      memory.write("events", eventsFileSchema, follow.file);
      expect(await worker.runOnce()).toBe(true);
      const after = memory.read("events", eventsFileSchema, emptyEvents());
      const continued = after.items.find((item) => item.type === "settings_save");
      expect(continued?.status).toBe("failed");
      expect(continued?.error).toContain("暂不支持的事件类型:settings_save");
      await flushMicrotasks();
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  it("AC-9: 未知类型标 failed;单条抛错不阻塞下一条", async () => {
    const store = createMemoryStore();

    const unknown = enqueue(
      emptyEvents(),
      {
        userId: USER,
        type: "settings_save",
        payload: { briefing: { time: "08:00", interests: "", relatedFirst: true } },
      },
      NOW,
      () => 0,
    );
    store.write("events", eventsFileSchema, unknown.file);
    const worker = createWorker(
      baseCtx({
        store,
        runBriefingJob: async () => ({ reportId: "2026-12-03-ai" }),
      }),
    );
    await worker.runOnce();
    const failed = store.read("events", eventsFileSchema, emptyEvents()).items[0];
    expect(failed?.status).toBe("failed");
    expect(failed?.error).toContain("暂不支持的事件类型:settings_save");

    const memory = createMemoryStore();
    const broken = enqueue(
      emptyEvents(),
      { userId: USER, type: "job_done", payload: { job: "briefing", reportId: null } },
      NOW,
      () => 0,
    );
    const next = enqueue(broken.file, { userId: USER, type: "generate_briefing", payload: {} }, NOW, () => 0.1);
    const ordered: EventsFile = {
      version: 1,
      items: [
        { ...broken.event, id: "e_aaaaaaaaaaaa", createdAt: "2026-12-03T07:58:00.000Z" },
        { ...next.event, id: "e_bbbbbbbbbbbb", createdAt: "2026-12-03T07:59:00.000Z" },
      ],
    };
    memory.write("events", eventsFileSchema, ordered);
    let writes = 0;
    const store2: Store = {
      read(name, schema, empty) {
        return memory.read(name, schema, empty);
      },
      write(name, schema, value) {
        writes += 1;
        if (writes === 1) throw new Error("处理中断");
        memory.write(name, schema, value);
      },
    };
    const stub = createWorker(
      baseCtx({
        store: store2,
        runBriefingJob: async () => ({ reportId: "2026-12-03-ai" }),
      }),
    );
    expect(await stub.runOnce()).toBe(true);
    const afterThrow = store2.read("events", eventsFileSchema, emptyEvents());
    expect(afterThrow.items[0]?.status).toBe("failed");
    expect(afterThrow.items[0]?.error).toContain("处理中断");
    expect(await stub.runOnce()).toBe(true);
    expect(store2.read("events", eventsFileSchema, emptyEvents()).items[1]?.status).toBe("done");
  });

  it("AC-14: runDaily 使用的 now 等于 clock.now(含 clock.json 偏移)", async () => {
    const store = createMemoryStore();
    const offsetMs = 86_400_000;
    store.write("clock", clockFileSchema, { version: 1, offsetMs });
    const clockNow = new Date(new Date(2026, 11, 3, 8, 0, 0, 0).getTime() + offsetMs);
    let seen: Date | undefined;
    const worker = createWorker(
      baseCtx({
        store,
        clock: { now: () => clockNow },
        runDaily: async (input: Parameters<typeof runDaily>[0]) => {
          seen = input.deps.now();
          return 0;
        },
      }),
    );
    const seeded = enqueue(emptyEvents(), { userId: USER, type: "generate_briefing", payload: {} }, clockNow, () => 0);
    store.write("events", eventsFileSchema, seeded.file);
    await worker.runOnce();
    await flushMicrotasks();
    let events = store.read("events", eventsFileSchema, emptyEvents());
    const jobDone = events.items.find((item) => item.type === "job_done");
    if (jobDone?.status === "pending") {
      await worker.runOnce();
      events = store.read("events", eventsFileSchema, emptyEvents());
    }
    expect(seen?.toISOString()).toBe(clockNow.toISOString());
    expect(localDate(clockNow)).toBe("2026-12-04");
    expect(events.items.some((item) => item.type === "job_done")).toBe(true);
  });
});

const ISO = "2026-12-01T01:00:00.000Z";
const T0 = Date.parse("2026-12-14T01:00:00.000Z");
const GOAL = "g_aaaaaaaaaaaa";
const ENDED_GOAL = "g_bbbbbbbbbbbb";
const TODO_ID = "t_aaaaaaaaaaaa";
const WATCH_ID = "w_aaaaaaaaaaaa";
const MATERIAL_ID = "m_aaaaaaaaaaaa";
const SUGGESTION_ID = "s_aaaaaaaaaaaa";
const KEPT_SUGGESTION = "s_bbbbbbbbbbbb";
const UNDO_ID = "u_aaaaaaaaaaaa";
const SOURCE = { id: "s1", url: "https://example.com/a", title: "来源" };

function goal(id: string, status: Goal["status"]): Goal {
  return {
    id,
    userId: USER,
    title: status === "active" ? "拿到 AI 产品经理 offer" : "已经结束",
    deadline: "2026-12-31",
    status,
    context: [],
    endedAt: status === "active" ? null : ISO,
    sourceMessageId: null,
    createdAt: ISO,
  };
}

function openTodo(overrides: Partial<Todo> = {}): Todo {
  return {
    id: TODO_ID,
    userId: USER,
    title: "修改简历第二版",
    kind: "once",
    date: "2026-12-16",
    time: "10:00",
    remind: "none",
    repeat: null,
    repeatLog: null,
    goalId: GOAL,
    order: 3,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: ISO,
    trimAsked: false,
    sourceMessageId: null,
    createdAt: ISO,
    ...overrides,
  };
}

function activeWatch(): Watch {
  return {
    id: WATCH_ID,
    userId: USER,
    query: "跟进面试",
    source: "with_todo",
    todoId: TODO_ID,
    goalId: null,
    reason: null,
    until: "2026-12-16",
    nextCheckAt: ISO,
    status: "active",
    endReason: null,
    endedAt: null,
    createdAt: ISO,
  };
}

function brief(): Material {
  return {
    id: MATERIAL_ID,
    userId: USER,
    todoId: TODO_ID,
    goalId: null,
    type: "brief",
    title: "面试速览",
    content: {
      type: "brief",
      recent: [{ text: "有进展", sourceIds: ["s1"], needsDecision: false }],
      questions: [],
    },
    sources: [SOURCE],
    updatedAt: ISO,
    createdAt: ISO,
  };
}

function suggestion(id: string, kind: Suggestion["kind"], status: Suggestion["status"]): Suggestion {
  return {
    id,
    userId: USER,
    kind,
    todoId: TODO_ID,
    goalId: null,
    materialId: null,
    runId: null,
    headline: "建议",
    proposedDate: "2026-12-17",
    proposedTime: null,
    status,
    queuedFor: status === "queued" ? "2026-12-15" : null,
    resolution: status === "resolved" ? "kept" : null,
    createdAt: ISO,
    shownAt: status === "shown" || status === "resolved" ? ISO : null,
    resolvedAt: status === "resolved" ? ISO : null,
  };
}

function todoHarness(): {
  store: Store;
  undo: UndoRegistry;
  worker: ReturnType<typeof createWorker>;
  setNow: (ms: number) => void;
  push: (type: Event["type"], payload: Event["payload"]) => void;
} {
  const store = createMemoryStore();
  let nowMs = T0;
  const undo = createUndoRegistry();
  let salt = 0;
  const worker = createWorker({
    store,
    clock: { now: () => new Date(nowMs) },
    userId: USER,
    random: () => 0.4,
    undo,
  });
  return {
    store,
    undo,
    worker,
    setNow(ms: number) {
      nowMs = ms;
    },
    push(type, payload) {
      salt += 1;
      const file = store.read("events", eventsFileSchema, emptyEvents());
      const next = enqueue(file, { userId: USER, type, payload }, new Date(nowMs), () => salt / 37);
      store.write("events", eventsFileSchema, next.file);
    },
  };
}

describe("todo worker", () => {
  it("AC-8: todo_done 结束追踪;30 秒内 undo 恢复,31 秒后 undo 不改数据", async () => {
    const live = todoHarness();
    live.store.write("todos", todosFileSchema, { version: 1, items: [openTodo()] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [activeWatch()] });
    live.push("todo_done", { todoId: TODO_ID, undoId: UNDO_ID });
    expect(await live.worker.runOnce()).toBe(true);
    expect(live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("done");
    const ended = live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(ended?.status).toBe("ended");
    expect(ended?.endReason).toBe("todo_done");

    live.setNow(T0 + 30_000);
    live.push("undo", { undoId: UNDO_ID });
    expect(await live.worker.runOnce()).toBe(true);
    const restored = live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0];
    const watch = live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(restored?.status).toBe("open");
    expect(restored?.doneAt).toBeNull();
    expect(restored?.order).toBe(3);
    expect(watch?.status).toBe("active");
    expect(watch?.endReason).toBeNull();

    const late = todoHarness();
    late.store.write("todos", todosFileSchema, { version: 1, items: [openTodo()] });
    late.store.write("watches", watchesFileSchema, { version: 1, items: [activeWatch()] });
    late.push("todo_done", { todoId: TODO_ID, undoId: UNDO_ID });
    await late.worker.runOnce();
    late.setNow(T0 + 31_000);
    late.push("undo", { undoId: UNDO_ID });
    await late.worker.runOnce();
    expect(late.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("done");
    expect(late.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("ended");
    const undoEvent = late.store.read("events", eventsFileSchema, emptyEvents()).items.find((item) => item.type === "undo");
    expect(undoEvent?.status).toBe("done");
  });

  it("AC-9: todo_delete 删除资料、结束追踪、让建议过期;30 秒内 undo 全部恢复", async () => {
    const live = todoHarness();
    live.store.write("todos", todosFileSchema, { version: 1, items: [openTodo()] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [activeWatch()] });
    live.store.write("materials", materialsFileSchema, { version: 1, items: [brief()] });
    live.store.write("suggestions", suggestionsFileSchema, {
      version: 1,
      items: [suggestion(SUGGESTION_ID, "time_change", "shown"), suggestion(KEPT_SUGGESTION, "ready", "resolved")],
    });
    live.push("todo_delete", { todoId: TODO_ID, undoId: UNDO_ID });
    await live.worker.runOnce();
    expect(live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("deleted");
    expect(live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0]?.endReason).toBe("todo_deleted");
    expect(live.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items).toHaveLength(0);
    const expired = live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items.find((item) => item.id === SUGGESTION_ID);
    expect(expired?.status).toBe("expired");
    expect(live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items.find((item) => item.id === KEPT_SUGGESTION)?.status).toBe("resolved");

    live.setNow(T0 + 30_000);
    live.push("undo", { undoId: UNDO_ID });
    await live.worker.runOnce();
    expect(live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("open");
    expect(live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("active");
    expect(live.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items[0]?.title).toBe("面试速览");
    expect(live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items.find((item) => item.id === SUGGESTION_ID)?.status).toBe("shown");
  });

  it("AC-14: goalId 指向已结束目标时事件失败;设为 null 成功并更新 lastTouchedAt", async () => {
    const live = todoHarness();
    live.store.write("goals", goalsFileSchema, { version: 1, items: [goal(GOAL, "active"), goal(ENDED_GOAL, "achieved")] });
    live.store.write("todos", todosFileSchema, { version: 1, items: [openTodo()] });
    live.push("todo_edit", { todoId: TODO_ID, fields: { goalId: ENDED_GOAL } });
    await live.worker.runOnce();
    const failed = live.store.read("events", eventsFileSchema, emptyEvents()).items[0];
    expect(failed?.status).toBe("failed");
    expect(failed?.error).toContain("只能关联进行中的目标");
    expect(live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.goalId).toBe(GOAL);
    expect(live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.lastTouchedAt).toBe(ISO);

    live.setNow(T0 + 60_000);
    live.push("todo_edit", { todoId: TODO_ID, fields: { goalId: null } });
    await live.worker.runOnce();
    const edited = live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0];
    expect(edited?.goalId).toBeNull();
    expect(edited?.lastTouchedAt).toBe(new Date(T0 + 60_000).toISOString());
  });

  it("AC-15: date_change 把 shown 的 time_change 建议标成 resolved / changed", async () => {
    const live = todoHarness();
    live.store.write("todos", todosFileSchema, { version: 1, items: [openTodo()] });
    live.store.write("suggestions", suggestionsFileSchema, {
      version: 1,
      items: [
        suggestion(SUGGESTION_ID, "time_change", "shown"),
        suggestion("s_cccccccccccc", "overdue", "queued"),
        suggestion(KEPT_SUGGESTION, "ready", "shown"),
      ],
    });
    live.push("date_change", { target: { kind: "todo", id: TODO_ID }, date: "2026-12-20", time: "12:00" });
    await live.worker.runOnce();
    const items = live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    const changed = items.find((item) => item.id === SUGGESTION_ID);
    expect(changed?.status).toBe("resolved");
    expect(changed?.resolution).toBe("changed");
    expect(items.find((item) => item.id === "s_cccccccccccc")?.resolution).toBe("changed");
    expect(items.find((item) => item.id === KEPT_SUGGESTION)?.status).toBe("shown");
    expect(live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.date).toBe("2026-12-20");
  });

  function localIso(year: number, month: number, day: number, hour: number, minute: number): string {
    return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
  }

  function reminderTodo(fields: Partial<Todo>): Todo {
    return todoSchema.parse({
      id: "t_reminder0001",
      userId: USER,
      title: "Northwind 面试",
      kind: "once",
      date: "2026-12-16",
      time: "10:00",
      remind: "same_day_0800",
      repeat: null,
      repeatLog: null,
      goalId: null,
      order: 1,
      status: "open",
      doneAt: null,
      deletedAt: null,
      lastTouchedAt: ISO,
      trimAsked: false,
      sourceMessageId: null,
      createdAt: ISO,
      ...fields,
    });
  }

  function repeatTodo(title = "起来活动、喝水"): Todo {
    return reminderTodo({
      id: "t_repeat000001",
      title,
      kind: "repeat",
      date: null,
      time: null,
      remind: "none",
      repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" },
    });
  }

  function clockHarness(real: Date) {
    const offset = createClockOffset(0);
    const clock = createAdjustableClock(() => real, offset);
    const store = createMemoryStore();
    const cursor = { ms: null as number | null };
    let serial = 0;
    const worker = createWorker(
      baseCtx({
        store,
        clock,
        clockDrive: {
          realNow: () => real,
          offset,
          rules: DEFAULT_RULES,
          sources: reminderSources,
          readData: () => ({
            todos: store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
            goals: [],
            watches: [],
            settings: defaultSettings(),
          }),
          setLastScanMs(ms: number) {
            cursor.ms = ms;
          },
        },
      }),
    );
    function push(type: Event["type"], payload: Event["payload"]): void {
      serial += 1;
      const file = store.read("events", eventsFileSchema, emptyEvents());
      const next = enqueue(file, { userId: USER, type, payload }, clock.now(), () => serial / 36);
      store.write("events", eventsFileSchema, next.file);
    }
    return { store, clock, worker, cursor, offset, push };
  }

  function noticesOf(store: Store) {
    return store.read("notices", noticesFileSchema, { version: 1, items: [] }).items;
  }

  it("AC-6: remind 到点生成「「Northwind 面试」 · 今天 10:00」;待办已完成时不生成", async () => {
    const live = clockHarness(new Date(2026, 11, 16, 8, 0, 0, 0));
    live.store.write("todos", todosFileSchema, { version: 1, items: [reminderTodo({})] });
    live.push("timer_due", {
      kind: "remind",
      targetId: "t_reminder0001",
      scheduledFor: localIso(2026, 12, 16, 8, 0),
    });
    await live.worker.runOnce();
    expect(noticesOf(live.store).map((item) => item.title)).toEqual(["「Northwind 面试」 · 今天 10:00"]);

    const done = reminderTodo({ status: "done", doneAt: localIso(2026, 12, 16, 8, 0) });
    live.store.write("todos", todosFileSchema, { version: 1, items: [done] });
    live.push("timer_due", {
      kind: "remind",
      targetId: "t_reminder0001",
      scheduledFor: localIso(2026, 12, 16, 8, 1),
    });
    await live.worker.runOnce();
    expect(noticesOf(live.store)).toHaveLength(1);
  });

  it("AC-7: repeat 到点生成「该做「起来活动、喝水」了」,并关闭上一条;今天已达成时不生成", async () => {
    const live = clockHarness(new Date(2026, 11, 14, 9, 0, 0, 0));
    live.store.write("todos", todosFileSchema, { version: 1, items: [repeatTodo()] });
    live.push("timer_due", { kind: "repeat", targetId: "t_repeat000001", scheduledFor: localIso(2026, 12, 14, 9, 0) });
    await live.worker.runOnce();
    live.push("timer_due", { kind: "repeat", targetId: "t_repeat000001", scheduledFor: localIso(2026, 12, 14, 10, 0) });
    await live.worker.runOnce();
    const afterSecond = noticesOf(live.store);
    expect(afterSecond.map((item) => item.title)).toEqual(["该做「起来活动、喝水」了", "该做「起来活动、喝水」了"]);
    expect(afterSecond[0]?.dismissedAt).toBe(localIso(2026, 12, 14, 10, 0));
    expect(afterSecond[1]?.dismissedAt).toBeNull();

    const todo = live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0];
    if (todo === undefined) throw new Error("缺少重复待办");
    live.store.write("todos", todosFileSchema, {
      version: 1,
      items: [{ ...todo, repeatLog: { date: "2026-12-14", count: 9 } }],
    });
    live.push("timer_due", { kind: "repeat", targetId: "t_repeat000001", scheduledFor: localIso(2026, 12, 14, 11, 0) });
    await live.worker.runOnce();
    const afterAchieved = noticesOf(live.store);
    expect(afterAchieved).toHaveLength(2);
    expect(afterAchieved[1]?.dismissedAt).toBe(localIso(2026, 12, 14, 11, 0));
  });

  it("AC-8: repeat_tick 让今天的 count + 1,跨天后从 1 开始;带 noticeId 时那条提醒被关闭", async () => {
    const live = clockHarness(new Date(2026, 11, 14, 10, 0, 0, 0));
    live.store.write("todos", todosFileSchema, { version: 1, items: [repeatTodo()] });
    const notice = noticeSchema.parse({
      id: "n_ticknotice01",
      userId: USER,
      kind: "repeat",
      todoId: "t_repeat000001",
      scheduledFor: localIso(2026, 12, 14, 10, 0),
      title: "该做「起来活动、喝水」了",
      createdAt: localIso(2026, 12, 14, 10, 0),
      dismissedAt: null,
    });
    live.store.write("notices", noticesFileSchema, { version: 1, items: [notice] });
    live.push("repeat_tick", { todoId: "t_repeat000001", noticeId: null });
    await live.worker.runOnce();
    live.push("repeat_tick", { todoId: "t_repeat000001", noticeId: null });
    await live.worker.runOnce();
    const twice = live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0];
    expect(twice?.repeatLog).toEqual({ date: "2026-12-14", count: 2 });
    expect(twice?.lastTouchedAt).toBe(live.clock.now().toISOString());

    live.offset.set(86_400_000);
    live.push("repeat_tick", { todoId: "t_repeat000001", noticeId: "n_ticknotice01" });
    await live.worker.runOnce();
    const nextDay = live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0];
    expect(nextDay?.repeatLog).toEqual({ date: "2026-12-15", count: 1 });
    expect(noticesOf(live.store)[0]?.dismissedAt).toBe(live.clock.now().toISOString());
  });

  it("AC-10: 从周五 12:00 连按 3 次快进到周一 12:00,生成 9 条提醒且只有周一 12:00 未关闭", async () => {
    const live = clockHarness(new Date(2026, 11, 11, 12, 0, 0, 0));
    live.store.write("todos", todosFileSchema, { version: 1, items: [repeatTodo()] });
    for (let step = 0; step < 3; step += 1) {
      live.push("clock", { action: "plus_day" });
      await live.worker.runOnce();
    }
    expect(localDate(live.clock.now())).toBe("2026-12-14");
    expect(live.clock.now().getHours()).toBe(12);
    const items = [...noticesOf(live.store)].sort((left, right) => left.scheduledFor.localeCompare(right.scheduledFor));
    const expected = [13, 14, 15, 16, 17].map((hour) => localIso(2026, 12, 11, hour, 0));
    expected.push(...[9, 10, 11, 12].map((hour) => localIso(2026, 12, 14, hour, 0)));
    expect(items.map((item) => item.scheduledFor)).toEqual(expected);
    expect(items.map((item) => item.title)).toEqual(Array.from({ length: 9 }, () => "该做「起来活动、喝水」了"));
    const open = items.filter((item) => item.dismissedAt === null);
    expect(open).toHaveLength(1);
    expect(open[0]?.scheduledFor).toBe(localIso(2026, 12, 14, 12, 0));
    expect(live.cursor.ms).toBe(live.clock.now().getTime());
  });

  it("AC-11: next_due 跳到最近的到点并处理它;30 天内没有到点时时间不变", async () => {
    const live = clockHarness(new Date(2026, 11, 11, 12, 0, 0, 0));
    live.store.write("todos", todosFileSchema, { version: 1, items: [repeatTodo()] });
    const before = live.clock.now().getTime();
    live.push("clock", { action: "next_due" });
    await live.worker.runOnce();
    expect(live.clock.now().toISOString()).toBe(localIso(2026, 12, 11, 13, 0));
    expect(noticesOf(live.store)).toHaveLength(1);
    expect(live.cursor.ms).toBe(live.clock.now().getTime());

    const quiet = clockHarness(new Date(2026, 11, 11, 12, 0, 0, 0));
    quiet.store.write("todos", todosFileSchema, {
      version: 1,
      items: [reminderTodo({ date: "2027-02-01", time: "08:00", remind: "same_day_0800" })],
    });
    quiet.push("clock", { action: "next_due" });
    await quiet.worker.runOnce();
    expect(quiet.clock.now().getTime()).toBe(before);
    expect(noticesOf(quiet.store)).toEqual([]);
  });

  it("AC-12: reset 后演示时间等于真实时间,不处理任何到点", async () => {
    const real = new Date(2026, 11, 11, 12, 0, 0, 0);
    const live = clockHarness(real);
    live.offset.set(86_400_000);
    live.store.write("todos", todosFileSchema, { version: 1, items: [repeatTodo()] });
    live.push("clock", { action: "reset" });
    await live.worker.runOnce();
    expect(live.clock.now().toISOString()).toBe(real.toISOString());
    expect(noticesOf(live.store)).toEqual([]);
    expect(live.cursor.ms).toBe(real.getTime());
    const saved = live.store.read("clock", clockFileSchema, { version: 1, offsetMs: -1 });
    expect(saved.offsetMs).toBe(0);
  });

  it("AC-12: realNow 每次调用前进 1 毫秒时,reset 后偏移严格为 0", async () => {
    let ms = new Date(2026, 11, 11, 12, 0, 0, 0).getTime();
    const realNow = (): Date => {
      const current = new Date(ms);
      ms += 1;
      return current;
    };
    const offset = createClockOffset(86_400_000);
    const clock = createAdjustableClock(realNow, offset);
    const store = createMemoryStore();
    const worker = createWorker(
      baseCtx({
        store,
        clock,
        clockDrive: {
          realNow,
          offset,
          rules: DEFAULT_RULES,
          sources: reminderSources,
          readData: () => ({
            todos: store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
            goals: [],
            watches: [],
            settings: defaultSettings(),
          }),
          setLastScanMs() {},
        },
      }),
    );
    store.write("todos", todosFileSchema, { version: 1, items: [repeatTodo()] });
    const seeded = enqueue(
      store.read("events", eventsFileSchema, emptyEvents()),
      { userId: USER, type: "clock", payload: { action: "reset" } },
      clock.now(),
      () => 0.2,
    );
    store.write("events", eventsFileSchema, seeded.file);
    await worker.runOnce();
    expect(offset.get()).toBe(0);
    expect(store.read("clock", clockFileSchema, { version: 1, offsetMs: -1 }).offsetMs).toBe(0);
    expect(noticesOf(store)).toEqual([]);
  });

  it("AC-14: watch 的 timer_due 标记事件完成并进入检查流程", async () => {
    const live = clockHarness(new Date(2026, 11, 16, 10, 0, 0, 0));
    const watch = goalWatch("w_watch0000001", "explicit", null, null);
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.push("timer_due", { kind: "watch", targetId: watch.id, scheduledFor: localIso(2026, 12, 16, 10, 0) });
    await live.worker.runOnce();
    const event = live.store.read("events", eventsFileSchema, emptyEvents()).items[0];
    expect(event?.status).toBe("done");
    const jobs = live.store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items;
    expect(jobs.some((job) => job.kind === "check" && job.targetId === watch.id)).toBe(true);
  });
});

function goalWatch(id: string, source: Watch["source"], goalId: string | null, todoId: string | null): Watch {
  return {
    id,
    userId: USER,
    query: "跟这个目标",
    source,
    todoId,
    goalId,
    reason: source === "auto" ? "自动添加" : null,
    until: null,
    nextCheckAt: ISO,
    status: "active",
    endReason: null,
    endedAt: null,
    createdAt: ISO,
  };
}

function goalDue(id: string, goalId: string, status: "queued" | "shown"): Suggestion {
  return {
    id,
    userId: USER,
    kind: "goal_due",
    todoId: null,
    goalId,
    materialId: null,
    runId: null,
    headline: "目标到期",
    proposedDate: "2027-01-31",
    proposedTime: null,
    status,
    queuedFor: status === "queued" ? "2026-12-15" : null,
    resolution: null,
    createdAt: ISO,
    shownAt: status === "shown" ? ISO : null,
    resolvedAt: null,
  };
}

describe("goal worker", () => {
  it("AC-7: goal_achieve 把目标标成达成，只结束 with_goal 的进行中追踪，待办保持原样", async () => {
    const live = todoHarness();
    const open = openTodo();
    const done = openTodo({ id: "t_done00000001", status: "done", doneAt: ISO, title: "已完成的" });
    live.store.write("goals", goalsFileSchema, { version: 1, items: [goal(GOAL, "active")] });
    live.store.write("todos", todosFileSchema, { version: 1, items: [open, done] });
    live.store.write("watches", watchesFileSchema, {
      version: 1,
      items: [
        goalWatch("w_goalwatch001", "with_goal", GOAL, null),
        goalWatch("w_todowatch001", "with_todo", null, TODO_ID),
        goalWatch("w_autowatch001", "auto", GOAL, null),
        goalWatch("w_othergoal001", "with_goal", ENDED_GOAL, null),
      ],
    });
    live.store.write("suggestions", suggestionsFileSchema, {
      version: 1,
      items: [goalDue(SUGGESTION_ID, GOAL, "shown"), goalDue("s_cccccccccccc", GOAL, "queued"), goalDue(KEPT_SUGGESTION, ENDED_GOAL, "shown")],
    });
    const beforeTodos = structuredClone(live.store.read("todos", todosFileSchema, { version: 1, items: [] }));
    live.push("goal_achieve", { goalId: GOAL });
    await live.worker.runOnce();
    const saved = live.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0];
    expect(saved?.status).toBe("achieved");
    expect(saved?.endedAt).toBe(new Date(T0).toISOString());
    const watches = live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
    expect(watches.find((item) => item.id === "w_goalwatch001")).toMatchObject({ status: "ended", endReason: "goal_ended", endedAt: new Date(T0).toISOString() });
    expect(watches.find((item) => item.id === "w_todowatch001")?.status).toBe("active");
    expect(watches.find((item) => item.id === "w_autowatch001")?.status).toBe("active");
    expect(watches.find((item) => item.id === "w_othergoal001")?.status).toBe("active");
    expect(live.store.read("todos", todosFileSchema, { version: 1, items: [] })).toEqual(beforeTodos);
    const suggestions = live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    expect(suggestions.find((item) => item.id === SUGGESTION_ID)).toMatchObject({ status: "resolved", resolution: "achieved" });
    expect(suggestions.find((item) => item.id === "s_cccccccccccc")).toMatchObject({ status: "resolved", resolution: "achieved" });
    expect(suggestions.find((item) => item.id === KEPT_SUGGESTION)?.status).toBe("shown");
  });

  it("AC-8: goal_abandon 把目标标成放弃，追踪结束，建议记为 ended", async () => {
    const live = todoHarness();
    const open = openTodo();
    live.store.write("goals", goalsFileSchema, { version: 1, items: [goal(GOAL, "active")] });
    live.store.write("todos", todosFileSchema, { version: 1, items: [open] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [goalWatch("w_goalwatch001", "with_goal", GOAL, null)] });
    live.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [goalDue(SUGGESTION_ID, GOAL, "shown")] });
    const beforeTodos = structuredClone(live.store.read("todos", todosFileSchema, { version: 1, items: [] }));
    live.push("goal_abandon", { goalId: GOAL });
    await live.worker.runOnce();
    expect(live.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("abandoned");
    expect(live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0]?.endReason).toBe("goal_ended");
    expect(live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items[0]?.resolution).toBe("ended");
    expect(live.store.read("todos", todosFileSchema, { version: 1, items: [] })).toEqual(beforeTodos);
  });

  it("AC-9: 对已结束目标的 goal_edit、goal_achieve、date_change 事件失败，目标、追踪和建议都不变", async () => {
    const live = todoHarness();
    const ended = goal(ENDED_GOAL, "achieved");
    live.store.write("goals", goalsFileSchema, { version: 1, items: [ended] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [goalWatch("w_goalwatch001", "with_goal", ENDED_GOAL, null)] });
    live.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [goalDue(SUGGESTION_ID, ENDED_GOAL, "shown")] });
    const before = structuredClone({
      goals: live.store.read("goals", goalsFileSchema, { version: 1, items: [] }),
      watches: live.store.read("watches", watchesFileSchema, { version: 1, items: [] }),
      suggestions: live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }),
    });
    live.push("goal_edit", { goalId: ENDED_GOAL, fields: { title: "改掉" } });
    live.push("goal_achieve", { goalId: ENDED_GOAL });
    live.push("date_change", { target: { kind: "goal", id: ENDED_GOAL }, date: "2026-12-20", time: "09:00" });
    expect(await live.worker.runOnce()).toBe(true);
    expect(await live.worker.runOnce()).toBe(true);
    expect(await live.worker.runOnce()).toBe(true);
    const events = live.store.read("events", eventsFileSchema, emptyEvents()).items;
    expect(events.map((item) => item.status)).toEqual(["failed", "failed", "failed"]);
    expect(live.store.read("goals", goalsFileSchema, { version: 1, items: [] })).toEqual(before.goals);
    expect(live.store.read("watches", watchesFileSchema, { version: 1, items: [] })).toEqual(before.watches);
    expect(live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] })).toEqual(before.suggestions);
  });

  it("AC-11: date_change 改目标期限并忽略时间，shown 和 queued 的 goal_due 变成 resolved / changed", async () => {
    const live = todoHarness();
    live.store.write("goals", goalsFileSchema, { version: 1, items: [goal(GOAL, "active")] });
    live.store.write("suggestions", suggestionsFileSchema, {
      version: 1,
      items: [
        goalDue(SUGGESTION_ID, GOAL, "shown"),
        goalDue("s_cccccccccccc", GOAL, "queued"),
        suggestion(KEPT_SUGGESTION, "overdue", "shown"),
      ],
    });
    live.push("date_change", { target: { kind: "goal", id: GOAL }, date: "2026-12-20", time: "09:30" });
    await live.worker.runOnce();
    expect(live.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0]?.deadline).toBe("2026-12-20");
    const items = live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    expect(items.find((item) => item.id === SUGGESTION_ID)).toMatchObject({ status: "resolved", resolution: "changed" });
    expect(items.find((item) => item.id === "s_cccccccccccc")).toMatchObject({ status: "resolved", resolution: "changed" });
    expect(items.find((item) => item.id === KEPT_SUGGESTION)?.status).toBe("shown");
    expect(live.store.read("events", eventsFileSchema, emptyEvents()).items[0]?.status).toBe("done");
  });
});