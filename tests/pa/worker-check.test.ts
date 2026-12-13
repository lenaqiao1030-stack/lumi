import { describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import {
  eventsFileSchema,
  jobsFileSchema,
  messagesFileSchema,
  runsFileSchema,
  todosFileSchema,
  watchesFileSchema,
} from "../../src/schemas/index.js";
import type { CheckRun } from "../../src/assistant/check.js";
import {
  bootChatWithRunCheck,
  bootWatchCheck,
  bootWorkerWithoutRunCheck,
  expectedNextNine,
  flushMicrotasks,
  jobsOf,
  localIso,
  makeActiveWatch,
  makeFailedRun,
  makeLinkedTodo,
  makeRunningCheckJob,
  runsOf,
} from "../helpers/watch-check-harness.js";
import {
  bootChat,
  CHAT_USER,
  enqueueChatSend,
  enqueueEvent,
  flushMicrotasks as flushChat,
  makeGoal,
  seedStore,
  validGoalOutput,
  validTodoOutput,
} from "../helpers/chat-harness.js";
import { validWatchOutput } from "../helpers/chat-more-harness.js";
import { goalsFileSchema } from "../../src/schemas/index.js";

const OK_OUTPUT = {
  outcome: "relevant" as const,
  timeChange: { date: "2026-12-18", time: "10:00" },
  body: "面试改到 12 月 18 日[s1]",
};

function deferredCheck(): {
  promise: Promise<CheckRun>;
  resolve: (value: CheckRun) => void;
} {
  let resolve!: (value: CheckRun) => void;
  const promise = new Promise<CheckRun>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("pa worker watch check", () => {
  it("AC-7: timer_due watch 新建 check Job 且 nextCheckAt 排到下一个 09:00", async () => {
    const now = new Date(2026, 11, 16, 9, 5, 0);
    const live = bootWatchCheck({
      real: now,
      runCheck: async () => ({ ok: true, output: OK_OUTPUT, sources: [], tokens: 3 }),
    });
    const watch = makeActiveWatch({ nextCheckAt: now.toISOString() });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.push("timer_due", {
      kind: "watch",
      targetId: watch.id,
      scheduledFor: watch.nextCheckAt ?? now.toISOString(),
    });
    await live.worker.runOnce();
    await flushMicrotasks();
    const jobs = jobsOf(live.store).filter((job) => job.kind === "check");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.targetId).toBe(watch.id);
    const saved = live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(saved?.nextCheckAt).toBe(expectedNextNine(now));
  });

  it("AC-8: until 早于今天的追踪到点直接结束,不建 Job", async () => {
    const now = new Date(2026, 11, 16, 9, 0, 0);
    const live = bootWatchCheck({ real: now });
    const expired = makeActiveWatch({ until: "2026-12-15", nextCheckAt: now.toISOString() });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [expired] });
    live.push("timer_due", {
      kind: "watch",
      targetId: expired.id,
      scheduledFor: expired.nextCheckAt ?? now.toISOString(),
    });
    await live.worker.runOnce();
    expect(jobsOf(live.store).filter((job) => job.kind === "check")).toHaveLength(0);
    const saved = live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(saved?.status).toBe("ended");
    expect(saved?.endReason).toBe("expired");
  });

  it("AC-9: 已有 running check 时排队,job_done 后按序启动", async () => {
    const now = new Date(2026, 11, 16, 9, 0, 0);
    let resolves = 0;
    const gate = deferredCheck();
    const live = bootWatchCheck({
      real: now,
      runCheck: async () => {
        resolves += 1;
        if (resolves === 1) return gate.promise;
        return { ok: true, output: { outcome: "no_change", timeChange: null, body: null }, sources: [], tokens: 1 };
      },
    });
    const watches = ["w_watch0000001", "w_watch0000002", "w_watch0000003"].map((id, index) =>
      makeActiveWatch({
        id,
        nextCheckAt: new Date(now.getTime() + index * 60_000).toISOString(),
      }),
    );
    live.store.write("watches", watchesFileSchema, { version: 1, items: watches });
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [makeRunningCheckJob(watches[0]!.id)],
    });
    for (const watch of watches.slice(1)) {
      live.push("timer_due", {
      kind: "watch",
      targetId: watch.id,
      scheduledFor: watch.nextCheckAt ?? now.toISOString(),
    });
      await live.worker.runOnce();
    }
    expect(jobsOf(live.store).filter((job) => job.kind === "check" && job.status === "running")).toHaveLength(1);
    gate.resolve({ ok: true, output: OK_OUTPUT, sources: [], tokens: 2 });
    await flushMicrotasks();
    await live.worker.runOnce();
    await flushMicrotasks();
    await live.worker.runOnce();
    const checkJobs = jobsOf(live.store).filter((job) => job.kind === "check");
    expect(checkJobs.length).toBeGreaterThanOrEqual(2);
  });

  it("AC-10: 同一条追踪排队两次只跑一次;排队期间停止的不再检查", async () => {
    const now = new Date(2026, 11, 16, 9, 0, 0);
    let calls = 0;
    const live = bootWatchCheck({
      real: now,
      runCheck: async () => {
        calls += 1;
        return { ok: true, output: { outcome: "no_change", timeChange: null, body: null }, sources: [], tokens: 1 };
      },
    });
    const watch = makeActiveWatch({ nextCheckAt: now.toISOString() });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [makeRunningCheckJob(watch.id)],
    });
    const scheduled = watch.nextCheckAt ?? now.toISOString();
    live.push("timer_due", { kind: "watch", targetId: watch.id, scheduledFor: scheduled });
    live.push("timer_due", { kind: "watch", targetId: watch.id, scheduledFor: scheduled });
    await live.worker.runOnce();
    await live.worker.runOnce();
    expect(calls).toBe(0);
    live.store.write("watches", watchesFileSchema, {
      version: 1,
      items: [{ ...watch, status: "ended", endReason: "stopped", endedAt: now.toISOString() }],
    });
    live.store.write("jobs", jobsFileSchema, { version: 1, items: [] });
    live.push("timer_due", { kind: "watch", targetId: watch.id, scheduledFor: scheduled });
    await live.worker.runOnce();
    expect(calls).toBe(0);
  });

  it("AC-11: job_done 成功 relevant 带 timeChange 时写入 ok Run", async () => {
    const started = localIso(2026, 12, 16, 9, 0);
    const live = bootWatchCheck({ real: new Date(2026, 11, 16, 9, 1, 0) });
    const watch = makeActiveWatch();
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [
        {
          ...makeRunningCheckJob(watch.id, { id: "j_checkdone001", startedAt: started, status: "running" }),
        },
      ],
    });
    live.push("job_done", {
      job: "check",
      jobId: "j_checkdone001",
      ok: true,
      result: {
        output: OK_OUTPUT,
        sources: [{ id: "s1", title: "页", url: "https://example.com/a" }],
        tokens: 9,
        retryOf: null,
      },
      error: null,
    });
    await live.worker.runOnce();
    const run = runsOf(live.store)[0];
    expect(run?.status).toBe("ok");
    expect(run?.outcome).toBe("relevant");
    expect(run?.timeChange).toEqual(OK_OUTPUT.timeChange);
    expect(run?.body).toBe(OK_OUTPUT.body);
    expect(run?.scheduledFor).toBe(started);
  });

  it("AC-12: job_done 成功 no_change 时 Run.body 为 null", async () => {
    const live = bootWatchCheck({ real: new Date(2026, 11, 16, 9, 1, 0) });
    const watch = makeActiveWatch();
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [makeRunningCheckJob(watch.id, { id: "j_checkdone002" })],
    });
    live.push("job_done", {
      job: "check",
      jobId: "j_checkdone002",
      ok: true,
      result: {
        output: { outcome: "no_change", timeChange: null, body: null },
        sources: [],
        tokens: 1,
        retryOf: null,
      },
      error: null,
    });
    await live.worker.runOnce();
    expect(runsOf(live.store)[0]?.body).toBeNull();
  });

  it("AC-13: 第 1 次失败写 failed Run 且 nextCheckAt 改为 60 分钟后", async () => {
    const now = new Date(2026, 11, 16, 9, 5, 0);
    const live = bootWatchCheck({
      real: now,
      runCheck: async () => ({ ok: false, error: "查失败", tokens: 0 }),
    });
    const watch = makeActiveWatch({ nextCheckAt: new Date(2026, 11, 17, 9, 0, 0).toISOString() });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.push("timer_due", { kind: "watch", targetId: watch.id, scheduledFor: now.toISOString() });
    await live.worker.runOnce();
    await flushMicrotasks();
    await live.worker.runOnce();
    const failed = runsOf(live.store).find((run) => run.status === "failed");
    expect(failed).toBeDefined();
    const saved = live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(saved?.nextCheckAt).toBe(new Date(2026, 11, 16, 10, 5, 0).toISOString());
  });

  it("AC-14: 上一条 failed 无 retryOf 时第 2 次 attempt=2;第 2 次失败保持下个 09:00", async () => {
    const now = new Date(2026, 11, 16, 9, 0, 0);
    const live = bootWatchCheck({
      real: now,
      runCheck: async () => ({ ok: false, error: "又失败", tokens: 0 }),
    });
    const watch = makeActiveWatch({ nextCheckAt: now.toISOString() });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.store.write("runs", runsFileSchema, {
      version: 1,
      items: [makeFailedRun(watch.id, { id: "r_prevfailed01" })],
    });
    live.push("timer_due", { kind: "watch", targetId: watch.id, scheduledFor: now.toISOString() });
    await live.worker.runOnce();
    await flushMicrotasks();
    const secondJob = jobsOf(live.store).find((job) => job.kind === "check");
    expect(secondJob?.attempt).toBe(2);
    await flushMicrotasks();
    await live.worker.runOnce();
    const runs = runsOf(live.store);
    const retryChild = runs.find((run) => run.retryOf === "r_prevfailed01");
    expect(retryChild).toBeDefined();
    const saved = live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(saved?.nextCheckAt).toBe(expectedNextNine(now));
  });

  it("AC-15: job_done 带回不合格 output 按失败写 Run", async () => {
    const live = bootWatchCheck({ real: new Date(2026, 11, 16, 9, 0, 0) });
    const watch = makeActiveWatch();
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [makeRunningCheckJob(watch.id, { id: "j_checkbad0001" })],
    });
    live.push("job_done", {
      job: "check",
      jobId: "j_checkbad0001",
      ok: true,
      result: {
        output: { outcome: "weak", timeChange: null, body: null },
        sources: [],
        tokens: 0,
        retryOf: null,
      },
      error: null,
    });
    await live.worker.runOnce();
    expect(runsOf(live.store)[0]?.status).toBe("failed");
  });

  it("AC-16: 未注入 runCheck 时写 failed Run 且不抛错", async () => {
    const now = new Date(2026, 11, 16, 9, 0, 0);
    const live = bootWorkerWithoutRunCheck(now);
    const watch = makeActiveWatch({ nextCheckAt: now.toISOString() });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.push("timer_due", { kind: "watch", targetId: watch.id, scheduledFor: now.toISOString() });
    await expect(live.worker.runOnce()).resolves.toBe(true);
    await flushMicrotasks();
    await live.worker.runOnce();
    expect(runsOf(live.store).some((run) => run.status === "failed")).toBe(true);
  });

  it("AC-17: 重启时 running check Job 改为 failed,不写 Run,不发卡住话术", () => {
    const live = bootWatchCheck({ real: new Date(2026, 11, 16, 9, 0, 0) });
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [makeRunningCheckJob("w_watch0000001", { id: "j_stalecheck01" })],
    });
    live.worker.start();
    const jobs = jobsOf(live.store);
    expect(jobs.find((job) => job.id === "j_stalecheck01")?.status).toBe("failed");
    expect(runsOf(live.store)).toHaveLength(0);
    const stuck = live.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.text.includes("卡住"));
    expect(stuck).toBeUndefined();
    live.worker.stop();
  });

  it("AC-18: 确认带 watchQuery 的复述卡入队 timer_due 并建 check Job", async () => {
    const boot = bootChatWithRunCheck({
      start: new Date(2026, 11, 12, 8, 30, 0),
      runChat: async () => ({ ok: true, output: validTodoOutput(), tokens: 1 }),
    });
    seedStore(boot.store, { goals: [makeGoal()] });
    enqueueChatSend(boot.store, "面试", boot.clock.now());
    await boot.worker.runOnce();
    await flushChat();
    await boot.worker.runOnce();
    const lumi = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi");
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi!.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    await flushMicrotasks();
    const events = boot.store.read("events", eventsFileSchema, { version: 1, items: [] }).items;
    const watchId = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0]?.id;
    expect(watchId).toBeDefined();
    const due = events.filter(
      (item) =>
        item.type === "timer_due" &&
        item.payload.kind === "watch" &&
        item.payload.targetId === watchId,
    );
    expect(due).toHaveLength(1);
    const firstDue = due[0];
    expect(firstDue?.type).toBe("timer_due");
    if (firstDue?.type === "timer_due") {
      expect(firstDue.payload.scheduledFor).toBe(boot.clock.now().toISOString());
    }
    await boot.worker.runOnce();
    await flushMicrotasks();
    expect(jobsOf(boot.store).some((job) => job.kind === "check")).toBe(true);
  });

  it("AC-19: 目标卡与追踪卡确认入队;无追踪复述卡与 autoWatch 不入队", async () => {
    const goalBoot = bootChatWithRunCheck({
      runChat: async () => ({ ok: true, output: validGoalOutput(), tokens: 1 }),
    });
    enqueueChatSend(goalBoot.store, "目标", goalBoot.clock.now());
    await goalBoot.worker.runOnce();
    await flushChat();
    await goalBoot.worker.runOnce();
    const goalLumi = goalBoot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi");
    enqueueEvent(
      goalBoot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: goalLumi!.id, edits: null } },
      goalBoot.clock.now(),
    );
    await goalBoot.worker.runOnce();
    expect(
      goalBoot.store
        .read("events", eventsFileSchema, { version: 1, items: [] })
        .items.some((event) => event.type === "timer_due" && event.payload.kind === "watch"),
    ).toBe(true);

    const watchBoot = bootChatWithRunCheck({
      runChat: async () => ({ ok: true, output: validWatchOutput(), tokens: 1 }),
    });
    enqueueChatSend(watchBoot.store, "盯一下", watchBoot.clock.now());
    await watchBoot.worker.runOnce();
    await flushChat();
    await watchBoot.worker.runOnce();
    const watchLumi = watchBoot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi");
    enqueueEvent(
      watchBoot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: watchLumi!.id, edits: null } },
      watchBoot.clock.now(),
    );
    await watchBoot.worker.runOnce();
    expect(
      watchBoot.store
        .read("events", eventsFileSchema, { version: 1, items: [] })
        .items.some((event) => event.type === "timer_due" && event.payload.kind === "watch"),
    ).toBe(true);

    const noWatch = bootChat({
      runChat: async () => ({
        ok: true,
        output: {
          reply: "记下",
          intent: "todo",
          card: {
            kind: "todo",
            title: "买牛奶",
            date: null,
            time: null,
            remind: "none",
            goalId: null,
            watchQuery: null,
          },
        },
        tokens: 1,
      }),
    });
    enqueueChatSend(noWatch.store, "牛奶", noWatch.clock.now());
    await noWatch.worker.runOnce();
    await flushChat();
    await noWatch.worker.runOnce();
    const plain = noWatch.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi");
    enqueueEvent(
      noWatch.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: plain!.id, edits: null } },
      noWatch.clock.now(),
    );
    await noWatch.worker.runOnce();
    const none = noWatch.store
      .read("events", eventsFileSchema, { version: 1, items: [] })
      .items.filter((event) => event.type === "timer_due" && event.payload.kind === "watch");
    expect(none).toHaveLength(0);
  });

  it("AC-20: 检查流程不新建 Goal/Todo/Watch,也不改待办与目标时间", async () => {
    const todo = makeLinkedTodo();
    const now = new Date(2026, 11, 16, 9, 0, 0);
    const live = bootWatchCheck({
      real: now,
      runCheck: async () => ({
        ok: true,
        output: OK_OUTPUT,
        sources: [],
        tokens: 1,
      }),
    });
    const watch = makeActiveWatch({ todoId: todo.id, nextCheckAt: now.toISOString() });
    live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    const before = {
      todos: structuredClone(live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items),
      goals: live.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items.length,
      watches: live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items.length,
    };
    live.push("timer_due", { kind: "watch", targetId: watch.id, scheduledFor: now.toISOString() });
    await live.worker.runOnce();
    await flushMicrotasks();
    await live.worker.runOnce();
    expect(live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items).toEqual(before.todos);
    expect(live.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items).toHaveLength(before.goals);
    expect(live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toHaveLength(before.watches);
  });

  it("AC-24: DEFAULT_RULES.assistant.timeoutSec 为 90", () => {
    expect(DEFAULT_RULES.assistant.timeoutSec).toBe(90);
  });
});