import { describe, expect, it } from "vitest";
import { createScanner, watchSource } from "../../src/pa/timers.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import {
  defaultSettings,
  eventsFileSchema,
  watchesFileSchema,
  type Event,
} from "../../src/schemas/index.js";
import {
  bootWatchCheck,
  emptyEvents,
  expectedNextNine,
  jobsOf,
  localIso,
  makeActiveWatch,
  runsOf,
} from "../helpers/watch-check-harness.js";

function watchesOf(store: ReturnType<typeof bootWatchCheck>["store"]) {
  return store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
}

function eventsOf(store: ReturnType<typeof bootWatchCheck>["store"]): Event[] {
  return store.read("events", eventsFileSchema, emptyEvents()).items;
}

describe("worker watch schedule", () => {
  it("AC-5: start 把早于当前时钟的进行中追踪改成下一个 checkAt，不新增 Job、Run、事件", () => {
    const now = new Date(2026, 11, 16, 10, 0, 0, 0);
    const live = bootWatchCheck({ real: now, sources: [watchSource] });
    const past = makeActiveWatch({ id: "w_past00000001", nextCheckAt: localIso(2026, 12, 12, 9, 0) });
    const retryAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
    const retry = makeActiveWatch({ id: "w_retry0000001", nextCheckAt: retryAt });
    const ended = makeActiveWatch({
      id: "w_ended0000001",
      status: "ended",
      endReason: "stopped",
      endedAt: localIso(2026, 12, 1, 9, 0),
      nextCheckAt: localIso(2026, 12, 1, 9, 0),
    });
    const other = makeActiveWatch({
      id: "w_other0000001",
      userId: "other",
      nextCheckAt: localIso(2026, 12, 1, 9, 0),
    });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [past, retry, ended, other] });
    try {
      live.worker.start();
      const items = watchesOf(live.store);
      expect(items.find((item) => item.id === past.id)).toMatchObject({
        query: past.query,
        status: "active",
        nextCheckAt: expectedNextNine(now),
      });
      expect(items.find((item) => item.id === retry.id)?.nextCheckAt).toBe(retryAt);
      expect(items.find((item) => item.id === ended.id)?.nextCheckAt).toBe(ended.nextCheckAt);
      expect(items.find((item) => item.id === other.id)?.nextCheckAt).toBe(other.nextCheckAt);
      expect(jobsOf(live.store)).toEqual([]);
      expect(runsOf(live.store)).toEqual([]);
      expect(eventsOf(live.store)).toEqual([]);
    } finally {
      live.worker.stop();
    }
  });

  it("AC-6: 回到现在后，10 天后的 nextCheckAt 改成真实时间的下一个 checkAt", async () => {
    const real = new Date(2026, 11, 16, 15, 0, 0, 0);
    const live = bootWatchCheck({ real, sources: [watchSource] });
    live.offset.set(10 * 86_400_000);
    const far = makeActiveWatch({
      id: "w_far000000001",
      nextCheckAt: expectedNextNine(live.clock.now()),
    });
    const soonAt = new Date(real.getTime() + 60 * 60 * 1000).toISOString();
    const soon = makeActiveWatch({ id: "w_soon00000001", nextCheckAt: soonAt });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [far, soon] });
    live.push("clock", { action: "reset" });
    await live.worker.runOnce();
    expect(live.clock.now().toISOString()).toBe(real.toISOString());
    expect(live.cursor.ms).toBe(real.getTime());
    const items = watchesOf(live.store);
    expect(items.find((item) => item.id === far.id)?.nextCheckAt).toBe(expectedNextNine(real));
    expect(new Date(expectedNextNine(real)).getTime()).toBeLessThan(new Date(far.nextCheckAt ?? 0).getTime());
    expect(items.find((item) => item.id === soon.id)?.nextCheckAt).toBe(soonAt);
    expect(jobsOf(live.store)).toEqual([]);
    expect(runsOf(live.store)).toEqual([]);
    expect(eventsOf(live.store).map((item) => item.type)).toEqual(["clock"]);
  });

  it("AC-7: plus_day 之后顺延没派发且落在游标前的追踪，已派发的仍进入检查", async () => {
    const real = new Date(2026, 11, 16, 10, 0, 0, 0);
    const live = bootWatchCheck({ real, sources: [watchSource] });
    const dueAt = localIso(2026, 12, 17, 9, 0);
    const missedAt = localIso(2026, 12, 16, 8, 0);
    const keptAt = localIso(2026, 12, 17, 15, 0);
    const due = makeActiveWatch({ id: "w_due000000001", nextCheckAt: dueAt });
    const missed = makeActiveWatch({ id: "w_miss00000001", nextCheckAt: missedAt });
    const kept = makeActiveWatch({ id: "w_kept00000001", nextCheckAt: keptAt });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [due, missed, kept] });
    live.push("clock", { action: "plus_day" });
    await live.worker.runOnce();
    expect(live.clock.now().toISOString()).toBe(localIso(2026, 12, 17, 10, 0));
    const next = expectedNextNine(live.clock.now());
    expect(next).toBe(localIso(2026, 12, 18, 9, 0));
    let items = watchesOf(live.store);
    expect(items.find((item) => item.id === missed.id)?.nextCheckAt).toBe(next);
    expect(items.find((item) => item.id === kept.id)?.nextCheckAt).toBe(keptAt);
    expect(jobsOf(live.store)).toEqual([]);
    expect(runsOf(live.store)).toEqual([]);
    const dueEvents = eventsOf(live.store).filter((item) => item.type === "timer_due");
    expect(dueEvents).toHaveLength(1);
    const dueEvent = dueEvents[0];
    if (dueEvent?.type !== "timer_due") throw new Error("缺少到点");
    expect(dueEvent.payload).toMatchObject({ kind: "watch", targetId: due.id, scheduledFor: dueAt });

    await live.worker.runOnce();
    const jobs = jobsOf(live.store).filter((job) => job.kind === "check");
    expect(jobs.map((job) => job.targetId)).toEqual([due.id]);
    items = watchesOf(live.store);
    expect(items.find((item) => item.id === due.id)?.nextCheckAt).toBe(next);
    expect(items.find((item) => item.id === missed.id)?.nextCheckAt).toBe(next);
    expect(items.find((item) => item.id === kept.id)?.nextCheckAt).toBe(keptAt);
  });

  it("AC-7: next_due 之后顺延没派发且落在游标前的追踪，已派发的仍进入检查", async () => {
    const real = new Date(2026, 11, 16, 10, 0, 0, 0);
    const live = bootWatchCheck({ real, sources: [watchSource] });
    const dueAt = localIso(2026, 12, 18, 9, 0);
    const missedAt = localIso(2026, 12, 15, 9, 0);
    const keptAt = localIso(2026, 12, 18, 12, 0);
    const due = makeActiveWatch({ id: "w_due000000001", nextCheckAt: dueAt });
    const missed = makeActiveWatch({ id: "w_miss00000001", nextCheckAt: missedAt });
    const kept = makeActiveWatch({ id: "w_kept00000001", nextCheckAt: keptAt });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [due, missed, kept] });
    live.push("clock", { action: "next_due" });
    await live.worker.runOnce();
    expect(live.clock.now().toISOString()).toBe(dueAt);
    expect(live.cursor.ms).toBe(new Date(dueAt).getTime());
    const next = expectedNextNine(live.clock.now());
    expect(next).toBe(localIso(2026, 12, 19, 9, 0));
    let items = watchesOf(live.store);
    expect(items.find((item) => item.id === missed.id)?.nextCheckAt).toBe(next);
    expect(items.find((item) => item.id === kept.id)?.nextCheckAt).toBe(keptAt);
    const dueEvents = eventsOf(live.store).filter((item) => item.type === "timer_due");
    expect(dueEvents).toHaveLength(1);
    const dueEvent = dueEvents[0];
    if (dueEvent?.type !== "timer_due") throw new Error("缺少到点");
    expect(dueEvent.payload.targetId).toBe(due.id);
    expect(dueEvent.payload.scheduledFor).toBe(dueAt);

    await live.worker.runOnce();
    expect(jobsOf(live.store).filter((job) => job.kind === "check").map((job) => job.targetId)).toEqual([due.id]);
    items = watchesOf(live.store);
    expect(items.find((item) => item.id === due.id)?.nextCheckAt).toBe(next);
    expect(items.find((item) => item.id === missed.id)?.nextCheckAt).toBe(next);
    expect(runsOf(live.store)).toEqual([]);
  });

  it("AC-8: 过去的 nextCheckAt 经 start 顺延后，扫描器在下一个 09:00 选中并建 check Job", async () => {
    const real = new Date(2026, 11, 16, 10, 0, 0, 0);
    const live = bootWatchCheck({ real, sources: [watchSource] });
    const watch = makeActiveWatch({ id: "w_past00000001", nextCheckAt: localIso(2026, 12, 12, 9, 0) });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    const cursor = { ms: null as number | null };
    const scanner = createScanner({
      sources: [watchSource],
      readData: () => ({
        todos: [],
        goals: [],
        watches: watchesOf(live.store),
        settings: defaultSettings(),
      }),
      rules: DEFAULT_RULES,
      nowMs: () => live.clock.now().getTime(),
      enqueue: (point) => {
        live.worker.enqueueTimer(point);
      },
      kick: () => {
        live.worker.kick();
      },
      cursor,
      schedule: () => ({ stop() {} }),
    });
    try {
      live.worker.start();
      const expected = expectedNextNine(real);
      expect(watchesOf(live.store)[0]?.nextCheckAt).toBe(expected);
      expect(jobsOf(live.store).some((job) => job.kind === "check")).toBe(false);
      scanner.start();
      expect(cursor.ms).toBe(real.getTime());
      live.offset.set(new Date(expected).getTime() - real.getTime());
      expect(live.clock.now().toISOString()).toBe(expected);
      scanner.scanOnce();
      const deadline = Date.now() + 2000;
      let job = jobsOf(live.store).find((item) => item.kind === "check" && item.targetId === watch.id);
      while (job === undefined && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        job = jobsOf(live.store).find((item) => item.kind === "check" && item.targetId === watch.id);
      }
      expect(job?.targetId).toBe(watch.id);
      expect(eventsOf(live.store).some((item) => item.type === "timer_due" && item.payload.kind === "watch")).toBe(true);
    } finally {
      scanner.stop();
      live.worker.stop();
    }
  });
});
