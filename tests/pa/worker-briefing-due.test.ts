import { describe, expect, it } from "vitest";
import { createWorker, enqueue, localDate, type WorkerContext } from "../../src/pa/index.js";
import { briefingsFileSchema, eventsFileSchema, type Briefing } from "../../src/schemas/index.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";

const USER = "me";
const NOW = new Date(2026, 11, 16, 8, 5, 0, 0);
const TODAY = localDate(NOW);

function emptyEvents() {
  return { version: 1 as const, items: [] };
}

function sequence(): () => number {
  let n = 0;
  return () => {
    n += 1;
    return (n % 36) / 36;
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flush(): Promise<void> {
  for (let hop = 0; hop < 6; hop += 1) await Promise.resolve();
}

function briefing(input: { id: string; userId: string; date: string; reportId: string | null }): Briefing {
  return {
    id: input.id,
    userId: input.userId,
    date: input.date,
    reportId: input.reportId,
    digestNoticeIds: [],
    askNoticeIds: [],
    createdAt: NOW.toISOString(),
  };
}

function workerFor(store: Store, runBriefingJob: WorkerContext["runBriefingJob"]) {
  return createWorker({
    store,
    clock: { now: () => NOW },
    userId: USER,
    random: () => 0,
    runBriefingJob,
  });
}

function pushDue(store: Store, random: () => number): string {
  const file = store.read("events", eventsFileSchema, emptyEvents());
  const next = enqueue(
    file,
    {
      userId: USER,
      type: "timer_due",
      payload: { kind: "briefing", targetId: null, scheduledFor: NOW.toISOString() },
    },
    NOW,
    random,
  );
  store.write("events", eventsFileSchema, next.file);
  return next.event.id;
}

function statusOf(store: Store, id: string): string | undefined {
  return store.read("events", eventsFileSchema, emptyEvents()).items.find((item) => item.id === id)?.status;
}

describe("timer_due briefing", () => {
  it("AC-2: 今天还没有自己的早报时调一次 runBriefingJob,并多一条今天的记录", async () => {
    const store = createMemoryStore();
    store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [
        briefing({ id: "b_2026-12-15_yyyy", userId: USER, date: "2026-12-15", reportId: "2026-12-15-ai" }),
        briefing({ id: "b_2026-12-16_zzzz", userId: "other", date: TODAY, reportId: "2026-12-16-ai" }),
      ],
    });
    const job = deferred<{ reportId: string | null }>();
    let calls = 0;
    const worker = workerFor(store, () => {
      calls += 1;
      return job.promise;
    });
    const id = pushDue(store, sequence());
    expect(await worker.runOnce()).toBe(true);
    expect(calls).toBe(1);
    expect(statusOf(store, id)).toBe("done");
    job.resolve({ reportId: "2026-12-16-ai" });
    await flush();
    await worker.runOnce();
    await worker.runOnce();
    const mine = store
      .read("briefings", briefingsFileSchema, { version: 1, items: [] })
      .items.filter((item) => item.userId === USER && item.date === TODAY);
    expect(calls).toBe(1);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.reportId).toBe("2026-12-16-ai");
  });

  it("AC-3: 今天已有成功或失败的早报时不调 runBriefingJob,事件标为完成", async () => {
    for (const reportId of ["2026-12-16-ai", null]) {
      const store = createMemoryStore();
      store.write("briefings", briefingsFileSchema, {
        version: 1,
        items: [briefing({ id: "b_2026-12-16_abcd", userId: USER, date: TODAY, reportId })],
      });
      let calls = 0;
      const worker = workerFor(store, async () => {
        calls += 1;
        return { reportId: "2026-12-16-ai" };
      });
      const id = pushDue(store, sequence());
      expect(await worker.runOnce()).toBe(true);
      expect(calls).toBe(0);
      expect(statusOf(store, id)).toBe("done");
      expect(store.read("briefings", briefingsFileSchema, { version: 1, items: [] }).items).toHaveLength(1);
    }
  });

  it("AC-4: 已有早报在生成时再来 timer_due 不再调第二次", async () => {
    const store = createMemoryStore();
    const job = deferred<{ reportId: string | null }>();
    let calls = 0;
    const random = sequence();
    const worker = workerFor(store, () => {
      calls += 1;
      return job.promise;
    });
    const first = pushDue(store, random);
    expect(await worker.runOnce()).toBe(true);
    const second = pushDue(store, random);
    expect(await worker.runOnce()).toBe(true);
    expect(calls).toBe(1);
    expect(statusOf(store, first)).toBe("done");
    expect(statusOf(store, second)).toBe("done");
    job.resolve({ reportId: null });
    await flush();
  });
});
