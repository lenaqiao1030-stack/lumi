import { describe, expect, it } from "vitest";
import { firstCheckSteps } from "../../src/pa/check-steps.js";
import { latestLine } from "../../src/pa/watch-view.js";
import { COPY, clock } from "../../src/server/copy.js";
import { makeActiveWatch, makeFailedRun, makeRunningCheckJob } from "../helpers/watch-check-harness.js";

const NOW = new Date(2026, 11, 13, 12, 0, 0);
const WAIT = 10;

describe("first check steps", () => {
  it("AC-6: 没有 Job 时，追踪仍在等待窗口内显示准备，超时或已结束则没有步骤", () => {
    const recent = makeActiveWatch({ createdAt: new Date(NOW.getTime() - 5 * 60_000).toISOString() });
    const waiting = firstCheckSteps(recent, [], [], NOW, WAIT);
    expect(waiting).toEqual({
      steps: [{ state: "doing", text: "Lumi 准备去查了…" }],
      live: true,
    });

    const onTheDot = makeActiveWatch({ createdAt: new Date(NOW.getTime() - WAIT * 60_000).toISOString() });
    expect(firstCheckSteps(onTheDot, [], [], NOW, WAIT)?.live).toBe(true);

    const late = makeActiveWatch({ createdAt: new Date(NOW.getTime() - 11 * 60_000).toISOString() });
    expect(firstCheckSteps(late, [], [], NOW, WAIT)).toBeNull();

    const ended = makeActiveWatch({
      createdAt: recent.createdAt,
      status: "ended",
      endReason: "stopped",
      endedAt: NOW.toISOString(),
    });
    expect(firstCheckSteps(ended, [], [], NOW, WAIT)).toBeNull();
  });

  it("AC-7: running 的 search、write、verify 按阶段给出步骤，pagesRead 为 0 时不出现看过", () => {
    const watch = makeActiveWatch({ createdAt: new Date(NOW.getTime() - 60_000).toISOString() });
    const searchEmpty = makeRunningCheckJob(watch.id, {
      id: "j_search000001",
      startedAt: NOW.toISOString(),
      progress: { stage: "search", pagesRead: 0 },
    });
    expect(firstCheckSteps(watch, [searchEmpty], [], NOW, WAIT)).toEqual({
      steps: [{ state: "doing", text: "Lumi 正在到处翻资料…" }],
      live: true,
    });

    const search = makeRunningCheckJob(watch.id, {
      id: "j_search000002",
      startedAt: NOW.toISOString(),
      progress: { stage: "search", pagesRead: 2 },
    });
    expect(firstCheckSteps(watch, [search], [], NOW, WAIT)).toEqual({
      steps: [{ state: "doing", text: "Lumi 正在到处翻资料… 已看了 2 个网页" }],
      live: true,
    });

    const write = makeRunningCheckJob(watch.id, {
      id: "j_write0000001",
      startedAt: NOW.toISOString(),
      progress: { stage: "write", pagesRead: 3 },
    });
    expect(firstCheckSteps(watch, [write], [], NOW, WAIT)).toEqual({
      steps: [
        { state: "done", text: "看了 3 个网页" },
        { state: "doing", text: "Lumi 正在比对有没有新变化…" },
      ],
      live: true,
    });

    const verify = makeRunningCheckJob(watch.id, {
      id: "j_verify000001",
      startedAt: NOW.toISOString(),
      progress: { stage: "verify", pagesRead: 3 },
    });
    expect(firstCheckSteps(watch, [verify], [], NOW, WAIT)).toEqual({
      steps: [
        { state: "done", text: "看了 3 个网页" },
        { state: "done", text: "比对过了" },
        { state: "doing", text: "Lumi 正在一条条核对来源…" },
      ],
      live: true,
    });

    const writeEmpty = makeRunningCheckJob(watch.id, {
      id: "j_write0000002",
      startedAt: NOW.toISOString(),
      progress: { stage: "write", pagesRead: 0 },
    });
    const verifyEmpty = makeRunningCheckJob(watch.id, {
      id: "j_verify000002",
      startedAt: NOW.toISOString(),
      progress: { stage: "verify", pagesRead: 0 },
    });
    const writeView = firstCheckSteps(watch, [writeEmpty], [], NOW, WAIT);
    const verifyView = firstCheckSteps(watch, [verifyEmpty], [], NOW, WAIT);
    expect(writeView?.steps.map((step) => step.text)).toEqual(["Lumi 正在比对有没有新变化…"]);
    expect(verifyView?.steps.map((step) => step.text)).toEqual(["比对过了", "Lumi 正在一条条核对来源…"]);
    expect(JSON.stringify(writeView)).not.toContain("看了");
    expect(JSON.stringify(verifyView)).not.toContain("看了");
    expect(writeView?.live).toBe(true);
    expect(verifyView?.live).toBe(true);
  });

  it("AC-8: Job done 且有 Run 时，最后一步是 latestLine，页面不再刷新", () => {
    const watch = makeActiveWatch({ createdAt: new Date(NOW.getTime() - 60_000).toISOString() });
    const job = makeRunningCheckJob(watch.id, {
      id: "j_donecheck001",
      status: "done",
      progress: { stage: "done", pagesRead: 2 },
      startedAt: NOW.toISOString(),
      endedAt: NOW.toISOString(),
    });
    const quiet = makeFailedRun(watch.id, {
      id: "r_quietrun0001",
      status: "ok",
      outcome: "no_change",
      body: null,
      jobId: job.id,
      createdAt: NOW.toISOString(),
    });
    const quietView = firstCheckSteps(watch, [job], [quiet], NOW, WAIT);
    expect(quietView?.live).toBe(false);
    expect(quietView?.steps.at(-1)?.text).toBe(`今天 ${clock(NOW)} 查过：翻了一圈，暂时没有新消息。`);
    expect(quietView?.steps.at(-1)?.state).toBe("done");

    const body = "面试改到 12月18日 [s1]";
    const relevant = makeFailedRun(watch.id, {
      id: "r_relevant0001",
      status: "ok",
      outcome: "relevant",
      body,
      jobId: job.id,
      createdAt: NOW.toISOString(),
    });
    const relevantView = firstCheckSteps(watch, [job], [relevant], NOW, WAIT);
    const line = latestLine([relevant], NOW);
    expect(line).toBe(COPY.watchSeenLine(COPY.watchToday, clock(NOW), "面试改到 12月18日 "));
    expect(relevantView?.live).toBe(false);
    expect(relevantView?.steps.at(-1)?.text).toBe(`今天 ${clock(NOW)} 查过：面试改到 12月18日`);
    expect(relevantView?.steps.at(-1)?.text).not.toContain("[s1]");
    expect(relevantView?.steps.at(-1)?.text.endsWith(" ")).toBe(false);
  });

  it("AC-9: Job failed 或 done 但没有 Run 时，最后一步是没查成，不再刷新", () => {
    const watch = makeActiveWatch({ createdAt: new Date(NOW.getTime() - 60_000).toISOString() });
    const failed = makeRunningCheckJob(watch.id, {
      id: "j_failedchk001",
      status: "failed",
      progress: { stage: "failed", pagesRead: 2 },
      startedAt: NOW.toISOString(),
      endedAt: NOW.toISOString(),
    });
    const done = makeRunningCheckJob(watch.id, {
      id: "j_donenorun001",
      status: "done",
      progress: { stage: "done", pagesRead: 1 },
      startedAt: NOW.toISOString(),
      endedAt: NOW.toISOString(),
    });
    const missed = `今天 ${clock(NOW)} 没查成，晚点我再去翻翻。`;
    const failedView = firstCheckSteps(watch, [failed], [], NOW, WAIT);
    const doneView = firstCheckSteps(watch, [done], [], NOW, WAIT);
    expect(failedView?.live).toBe(false);
    expect(doneView?.live).toBe(false);
    expect(failedView?.steps.at(-1)).toEqual({ state: "done", text: missed });
    expect(doneView?.steps.at(-1)).toEqual({ state: "done", text: missed });
    expect(failedView?.steps[0]?.text).toBe("看了 2 个网页");
  });

  it("AC-10: 只按 startedAt 最早且不早于追踪创建时间的 check Job 算步骤", () => {
    const createdAt = "2026-12-13T04:00:00.000Z";
    const watch = makeActiveWatch({ createdAt });
    const earlier = makeRunningCheckJob(watch.id, {
      id: "j_beforewatch1",
      startedAt: "2026-12-13T03:59:00.000Z",
      progress: { stage: "verify", pagesRead: 8 },
    });
    const first = makeRunningCheckJob(watch.id, {
      id: "j_firstcheck01",
      startedAt: "2026-12-13T04:01:00.000Z",
      progress: { stage: "search", pagesRead: 1 },
    });
    const retry = makeRunningCheckJob(watch.id, {
      id: "j_retrycheck01",
      startedAt: "2026-12-13T05:01:00.000Z",
      progress: { stage: "write", pagesRead: 9 },
    });
    const view = firstCheckSteps(watch, [retry, earlier, first], [], NOW, WAIT);
    expect(view).toEqual({
      steps: [{ state: "doing", text: "Lumi 正在到处翻资料… 已看了 1 个网页" }],
      live: true,
    });

    const onlyEarlier = makeActiveWatch({ createdAt: new Date(NOW.getTime() - 5 * 60_000).toISOString() });
    const ignored = makeRunningCheckJob(onlyEarlier.id, {
      id: "j_ignored00001",
      startedAt: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
      progress: { stage: "verify", pagesRead: 4 },
    });
    expect(firstCheckSteps(onlyEarlier, [ignored], [], NOW, WAIT)).toEqual({
      steps: [{ state: "doing", text: "Lumi 准备去查了…" }],
      live: true,
    });
  });
});
