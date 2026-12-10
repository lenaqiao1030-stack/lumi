import { describe, expect, it } from "vitest";
import { enqueue, localDate } from "../../src/pa/index.js";
import { runDaily } from "../../src/cli/daily.js";
import { createWorker, type WorkerContext } from "../../src/pa/worker.js";
import {
  briefingsFileSchema,
  clockFileSchema,
  eventsFileSchema,
  type EventsFile,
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