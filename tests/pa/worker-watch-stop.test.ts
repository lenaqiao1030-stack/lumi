import { describe, expect, it } from "vitest";
import { enqueue } from "../../src/pa/inbox.js";
import { createWorker } from "../../src/pa/worker.js";
import { createUndoRegistry, type UndoRegistry } from "../../src/pa/undo.js";
import { eventsFileSchema, watchesFileSchema, type Event, type EventsFile, type Watch } from "../../src/schemas/index.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";

const USER = "me";
const T0 = new Date(2026, 11, 14, 9, 0, 0).getTime();
const UNDO = "u_undostop0001";

function emptyEvents(): EventsFile {
  return { version: 1, items: [] };
}

function watch(overrides: Partial<Watch> = {}): Watch {
  return {
    id: "w_stopstop0001",
    userId: USER,
    query: "OpenAI 发布会日期",
    source: "explicit",
    todoId: null,
    goalId: null,
    reason: null,
    until: "2026-12-31",
    nextCheckAt: "2026-12-14T01:00:00.000Z",
    status: "active",
    endReason: null,
    endedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function harness(): {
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

function saved(store: Store): Watch[] {
  return store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
}

describe("watch stop worker", () => {
  it("AC-10: watch_stop 把进行中的追踪标为 stopped，30 秒内撤销恢复，超过 30 秒不恢复", async () => {
    const live = harness();
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch()] });
    live.push("watch_stop", { watchId: "w_stopstop0001", undoId: UNDO });
    expect(await live.worker.runOnce()).toBe(true);
    const ended = saved(live.store)[0];
    expect(ended?.status).toBe("ended");
    expect(ended?.endReason).toBe("stopped");
    expect(ended?.endedAt).toBe(new Date(T0).toISOString());
    expect(live.undo.isActive(UNDO, T0)?.text).toBe("已停止「OpenAI 发布会日期」");

    live.setNow(T0 + 30_000);
    live.push("undo", { undoId: UNDO });
    expect(await live.worker.runOnce()).toBe(true);
    const restored = saved(live.store)[0];
    expect(restored?.status).toBe("active");
    expect(restored?.endReason).toBeNull();
    expect(restored?.endedAt).toBeNull();

    const late = harness();
    late.store.write("watches", watchesFileSchema, { version: 1, items: [watch()] });
    late.push("watch_stop", { watchId: "w_stopstop0001", undoId: UNDO });
    await late.worker.runOnce();
    late.setNow(T0 + 31_000);
    late.push("undo", { undoId: UNDO });
    await late.worker.runOnce();
    expect(saved(late.store)[0]?.status).toBe("ended");
    expect(saved(late.store)[0]?.endReason).toBe("stopped");
  });

  it("AC-11: 停止已结束、不存在或别人的追踪时数据不变，事件仍完成", async () => {
    const live = harness();
    const ended = watch({
      id: "w_alreadyended",
      status: "ended",
      endReason: "expired",
      endedAt: "2026-12-01T00:00:00.000Z",
    });
    const foreign = watch({ id: "w_foreign00001", userId: "other" });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [ended, foreign] });
    const before = structuredClone(saved(live.store));
    live.push("watch_stop", { watchId: ended.id, undoId: UNDO });
    await live.worker.runOnce();
    live.push("watch_stop", { watchId: "w_missing00001", undoId: "u_undostop0002" });
    await live.worker.runOnce();
    live.push("watch_stop", { watchId: foreign.id, undoId: "u_undostop0003" });
    await live.worker.runOnce();
    expect(saved(live.store)).toEqual(before);
    const events = live.store.read("events", eventsFileSchema, emptyEvents()).items;
    expect(events).toHaveLength(3);
    expect(events.every((item) => item.status === "done")).toBe(true);
  });

  it("AC-12: 移除仍把追踪标为 removed，30 秒内可恢复；已结束或不存在时不改数据", async () => {
    const live = harness();
    live.store.write("watches", watchesFileSchema, {
      version: 1,
      items: [watch({ id: "w_remove000001", query: "移除测试", source: "auto", reason: "自动" })],
    });
    live.push("watch_remove", { watchId: "w_remove000001", undoId: UNDO });
    await live.worker.runOnce();
    expect(saved(live.store)[0]).toMatchObject({ status: "ended", endReason: "removed" });
    expect(live.undo.isActive(UNDO, T0)?.text).toBe("已移除「移除测试」");
    live.setNow(T0 + 30_000);
    live.push("undo", { undoId: UNDO });
    await live.worker.runOnce();
    expect(saved(live.store)[0]).toMatchObject({ status: "active", endReason: null, endedAt: null });

    const kept = harness();
    const closed = watch({
      id: "w_remove000002",
      status: "ended",
      endReason: "stopped",
      endedAt: "2026-12-01T00:00:00.000Z",
    });
    kept.store.write("watches", watchesFileSchema, { version: 1, items: [closed] });
    const before = structuredClone(saved(kept.store));
    kept.push("watch_remove", { watchId: closed.id, undoId: UNDO });
    await kept.worker.runOnce();
    kept.push("watch_remove", { watchId: "w_deadbeefdead", undoId: "u_undostop0002" });
    await kept.worker.runOnce();
    expect(saved(kept.store)).toEqual(before);
  });
});
