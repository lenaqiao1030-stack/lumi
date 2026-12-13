import { describe, expect, it } from "vitest";
import type { CheckJobInput, CheckRun } from "../../src/assistant/check.js";
import { eventsFileSchema, jobsFileSchema } from "../../src/schemas/index.js";
import {
  bootWatchCheck,
  emptyEvents,
  flushMicrotasks,
  jobsOf,
  makeActiveWatch,
  makeRunningCheckJob,
  runsOf,
} from "../helpers/watch-check-harness.js";
import { watchesFileSchema } from "../../src/schemas/index.js";

const NOW = new Date(2026, 11, 16, 9, 5, 0);
const OK: CheckRun = {
  ok: true,
  output: { outcome: "no_change", timeChange: null, body: null },
  sources: [],
  tokens: 1,
};

type ProgressHooks = {
  onProgress?: (progress: { stage: "search" | "write" | "verify"; pagesRead: number }) => void;
};

function hasPendingProgress(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("items" in value)) return false;
  const items = (value as { items: unknown }).items;
  if (!Array.isArray(items)) return false;
  return items.some((item) => {
    if (typeof item !== "object" || item === null) return false;
    const event = item as { type?: string; status?: string };
    return event.type === "job_progress" && event.status === "pending";
  });
}

describe("job progress", () => {
  it("AC-1: running 的 check Job 用较大的 pagesRead，事件标为完成", async () => {
    const live = bootWatchCheck({ real: NOW });
    const job = makeRunningCheckJob("w_watch0000001", {
      id: "j_progress0001",
      progress: { stage: "search", pagesRead: 0 },
    });
    live.store.write("jobs", jobsFileSchema, { version: 1, items: [job] });
    live.push("job_progress", { jobId: job.id, stage: "write", pagesRead: 3 });
    await live.worker.runOnce();
    expect(jobsOf(live.store)[0]?.progress).toEqual({ stage: "write", pagesRead: 3 });

    live.push("job_progress", { jobId: job.id, stage: "write", pagesRead: 1 });
    await live.worker.runOnce();
    expect(jobsOf(live.store)[0]?.progress).toEqual({ stage: "write", pagesRead: 3 });
    const events = live.store.read("events", eventsFileSchema, emptyEvents()).items;
    const progress = events.filter((item) => item.type === "job_progress");
    expect(progress).toHaveLength(2);
    expect(progress.every((item) => item.status === "done")).toBe(true);
  });

  it("AC-2: 不存在、别人的、已完成或已失败的 Job 不改数据，事件仍标完成", async () => {
    const live = bootWatchCheck({ real: NOW });
    const other = makeRunningCheckJob("w_watch0000001", {
      id: "j_otheruser001",
      userId: "other",
      progress: { stage: "search", pagesRead: 0 },
    });
    const done = makeRunningCheckJob("w_watch0000001", {
      id: "j_donejob00001",
      status: "done",
      progress: { stage: "done", pagesRead: 4 },
      endedAt: NOW.toISOString(),
    });
    const failed = makeRunningCheckJob("w_watch0000001", {
      id: "j_failedjob001",
      status: "failed",
      progress: { stage: "failed", pagesRead: 2 },
      endedAt: NOW.toISOString(),
    });
    live.store.write("jobs", jobsFileSchema, { version: 1, items: [other, done, failed] });
    const before = JSON.stringify(jobsOf(live.store));
    const payloads = [
      { jobId: "j_missing00001", stage: "write" as const, pagesRead: 3 },
      { jobId: other.id, stage: "write" as const, pagesRead: 9 },
      { jobId: done.id, stage: "search" as const, pagesRead: 1 },
      { jobId: failed.id, stage: "verify" as const, pagesRead: 6 },
    ];
    for (const payload of payloads) {
      live.push("job_progress", payload);
      await live.worker.runOnce();
    }
    expect(JSON.stringify(jobsOf(live.store))).toBe(before);
    const events = live.store.read("events", eventsFileSchema, emptyEvents()).items;
    const progress = events.filter((item) => item.type === "job_progress");
    expect(progress).toHaveLength(4);
    expect(progress.every((item) => item.status === "done")).toBe(true);
    expect(events.some((item) => item.status === "failed")).toBe(false);
  });

  it("AC-3: 开始检查时把 onProgress 交给 runCheck，回调入队 job_progress 并写入进度", async () => {
    let hooks: ProgressHooks | undefined;
    const live = bootWatchCheck({
      real: NOW,
      runCheck: (async (_input: CheckJobInput, next?: ProgressHooks) => {
        hooks = next;
        next?.onProgress?.({ stage: "search", pagesRead: 2 });
        return OK;
      }) as (input: CheckJobInput) => Promise<CheckRun>,
    });
    const watch = makeActiveWatch({ nextCheckAt: NOW.toISOString() });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.push("timer_due", {
      kind: "watch",
      targetId: watch.id,
      scheduledFor: watch.nextCheckAt ?? NOW.toISOString(),
    });
    await live.worker.runOnce();
    expect(typeof hooks?.onProgress).toBe("function");
    const queued = live.store.read("events", eventsFileSchema, emptyEvents()).items.find((item) => item.type === "job_progress");
    const job = jobsOf(live.store).find((item) => item.kind === "check");
    expect(queued?.status).toBe("pending");
    if (queued?.type === "job_progress") {
      expect(queued.payload).toEqual({ jobId: job?.id, stage: "search", pagesRead: 2 });
    }
    await live.worker.runOnce();
    expect(jobsOf(live.store).find((item) => item.id === job?.id)?.progress).toEqual({ stage: "search", pagesRead: 2 });
    const done = live.store
      .read("events", eventsFileSchema, emptyEvents())
      .items.find((item) => item.type === "job_progress");
    expect(done?.status).toBe("done");
  });

  it("AC-4: onProgress 抛异常时检查仍结束并写出 Run", async () => {
    let returned = false;
    const live = bootWatchCheck({
      real: NOW,
      runCheck: (async (_input: CheckJobInput, next?: ProgressHooks) => {
        next?.onProgress?.({ stage: "search", pagesRead: 1 });
        returned = true;
        return OK;
      }) as (input: CheckJobInput) => Promise<CheckRun>,
    });
    const watch = makeActiveWatch({ nextCheckAt: NOW.toISOString() });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    const write = live.store.write.bind(live.store);
    live.store.write = ((name, schema, value) => {
      if (name === "events" && hasPendingProgress(value)) throw new Error("进度入队失败");
      write(name, schema, value);
    }) as typeof live.store.write;
    live.push("timer_due", {
      kind: "watch",
      targetId: watch.id,
      scheduledFor: watch.nextCheckAt ?? NOW.toISOString(),
    });
    await live.worker.runOnce();
    expect(returned).toBe(true);
    for (let step = 0; step < 6; step += 1) {
      await flushMicrotasks();
      await live.worker.runOnce();
    }
    expect(runsOf(live.store).some((run) => run.status === "ok")).toBe(true);
  });
});
