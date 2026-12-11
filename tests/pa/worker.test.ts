import { describe, expect, it } from "vitest";
import { enqueue, localDate } from "../../src/pa/index.js";
import { runDaily } from "../../src/cli/daily.js";
import { createWorker, type WorkerContext } from "../../src/pa/worker.js";
import { createUndoRegistry, type UndoRegistry } from "../../src/pa/undo.js";
import {
  briefingsFileSchema,
  clockFileSchema,
  eventsFileSchema,
  goalsFileSchema,
  materialsFileSchema,
  suggestionsFileSchema,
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
    expect(page.body).toContain("新闻生成失败");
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
        { userId: USER, type: "chat_send", payload: { text: "继续", context: null } },
        NOW,
        () => 0.4,
      );
      memory.write("events", eventsFileSchema, follow.file);
      expect(await worker.runOnce()).toBe(true);
      const after = memory.read("events", eventsFileSchema, emptyEvents());
      const continued = after.items.find((item) => item.type === "chat_send");
      expect(continued?.status).toBe("failed");
      expect(continued?.error).toContain("暂不支持的事件类型:chat_send");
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
      { userId: USER, type: "chat_send", payload: { text: "测试", context: null } },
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
    expect(failed?.error).toContain("暂不支持的事件类型:chat_send");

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
  it("AC-8: todo_done 结束追踪;5 秒内 undo 恢复,6 秒后 undo 不改数据", async () => {
    const live = todoHarness();
    live.store.write("todos", todosFileSchema, { version: 1, items: [openTodo()] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [activeWatch()] });
    live.push("todo_done", { todoId: TODO_ID, undoId: UNDO_ID });
    expect(await live.worker.runOnce()).toBe(true);
    expect(live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("done");
    const ended = live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(ended?.status).toBe("ended");
    expect(ended?.endReason).toBe("todo_done");

    live.setNow(T0 + 5000);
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
    late.setNow(T0 + 6000);
    late.push("undo", { undoId: UNDO_ID });
    await late.worker.runOnce();
    expect(late.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("done");
    expect(late.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("ended");
    const undoEvent = late.store.read("events", eventsFileSchema, emptyEvents()).items.find((item) => item.type === "undo");
    expect(undoEvent?.status).toBe("done");
  });

  it("AC-9: todo_delete 删除资料、结束追踪、让建议过期;5 秒内 undo 全部恢复", async () => {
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

    live.setNow(T0 + 5000);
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
});