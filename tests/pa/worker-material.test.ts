import { describe, expect, it } from "vitest";
import {
  eventsFileSchema,
  jobsFileSchema,
  materialsFileSchema,
  goalsFileSchema,
  suggestionsFileSchema,
  todosFileSchema,
  watchesFileSchema,
} from "../../src/schemas/index.js";
import type { BriefRun } from "../../src/assistant/material.js";
import type { CheckRun } from "../../src/assistant/check.js";
import {
  bootBriefWorker,
  briefMaterial,
  briefTodo,
  briefWatch,
  flushMicrotasks,
  goalsOf,
  jobsOf,
  makeRunningCheckJob,
  makeRunningMaterialJob,
  materialsOf,
  sampleGoal,
  suggestionsOf,
  todosOf,
  watchesOf,
} from "../helpers/brief-harness.js";

const OK_BRIEF: BriefRun = {
  ok: true,
  output: {
    recent: [{ text: "面试仍进行[s1]", sourceIds: ["s1"], needsDecision: false }],
    questions: [{ text: "准备 STAR 案例" }],
  },
  sources: [{ id: "s1", title: "招聘页", url: "https://jobs.example/anthropic" }],
  tokens: 5,
};

function deferredBrief(): {
  promise: Promise<BriefRun>;
  resolve: (value: BriefRun) => void;
} {
  let resolve!: (value: BriefRun) => void;
  const promise = new Promise<BriefRun>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function seedBrief(live: ReturnType<typeof bootBriefWorker>) {
  const todo = briefTodo();
  const goal = sampleGoal();
  const watch = briefWatch(todo.id);
  live.store.write("todos", todosFileSchema, { version: 1, items: [{ ...todo, goalId: goal.id }] });
  live.store.write("goals", goalsFileSchema, { version: 1, items: [goal] });
  live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
  return { todo, watch, goal };
}

describe("pa worker material brief", () => {
  it("AC-7: timer_due brief 新建 1 个 material Job(targetId = 待办编号)", async () => {
    const now = new Date(2026, 11, 14, 9, 0, 0);
    const live = bootBriefWorker({
      real: now,
      runBrief: async () => OK_BRIEF,
    });
    const { todo } = seedBrief(live);
    live.push("timer_due", { kind: "brief", targetId: todo.id, scheduledFor: now.toISOString() });
    await live.worker.runOnce();
    await flushMicrotasks();
    await live.worker.runOnce();
    const materialJobs = jobsOf(live.store).filter((job) => job.kind === "material");
    expect(materialJobs).toHaveLength(1);
    expect(materialJobs[0]?.targetId).toBe(todo.id);
  });

  it("AC-8: 已有 running check Job 时 brief 到点不新建 Job;check 的 job_done 后开始 material Job", async () => {
    const now = new Date(2026, 11, 14, 9, 0, 0);
    const gate = deferredBrief();
    let resolves = 0;
    const live = bootBriefWorker({
      real: now,
      runCheck: async () => {
        resolves += 1;
        if (resolves === 1) {
          return {
            ok: true,
            output: { outcome: "no_change", timeChange: null, body: null },
            sources: [],
            tokens: 1,
          };
        }
        return { ok: true, output: { outcome: "no_change", timeChange: null, body: null }, sources: [], tokens: 1 };
      },
      runBrief: async () => gate.promise,
    });
    const { todo, watch } = seedBrief(live);
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [makeRunningCheckJob(watch.id, { id: "j_checkblock01" })],
    });
    live.push("timer_due", { kind: "brief", targetId: todo.id, scheduledFor: now.toISOString() });
    await live.worker.runOnce();
    expect(jobsOf(live.store).filter((job) => job.kind === "material")).toHaveLength(0);

    gate.resolve(OK_BRIEF);
    live.push("job_done", {
      job: "check",
      jobId: "j_checkblock01",
      ok: true,
      result: {
        output: { outcome: "no_change", timeChange: null, body: null },
        sources: [],
        tokens: 1,
        retryOf: null,
      },
      error: null,
    });
    live.push("timer_due", { kind: "brief", targetId: todo.id, scheduledFor: now.toISOString() });
    for (let step = 0; step < 8; step += 1) {
      await flushMicrotasks();
      await live.worker.runOnce();
    }
    const materialJobs = jobsOf(live.store).filter((job) => job.kind === "material");
    expect(materialJobs).toHaveLength(1);
    expect(materialJobs[0]?.targetId).toBe(todo.id);
  });

  it("AC-9: job_done 成功且待办还没有速览 → 新建 brief 资料与 shown 的 ready 卡", async () => {
    const now = new Date(2026, 11, 14, 9, 2, 0);
    const live = bootBriefWorker({ real: now });
    const { todo } = seedBrief(live);
    const jobId = "j_material0001";
    live.store.write("jobs", jobsFileSchema, { version: 1, items: [makeRunningMaterialJob(todo.id, { id: jobId })] });
    live.push("job_done", {
      job: "material",
      jobId,
      ok: true,
      result: {
        output: OK_BRIEF.ok ? OK_BRIEF.output : null,
        sources: OK_BRIEF.ok ? OK_BRIEF.sources : [],
        tokens: OK_BRIEF.tokens,
      },
      error: null,
    });
    await live.worker.runOnce();
    const materials = materialsOf(live.store).filter((item) => item.todoId === todo.id && item.type === "brief");
    expect(materials).toHaveLength(1);
    expect(materials[0]?.title).toBe("速览");
    if (OK_BRIEF.ok) {
      expect(materials[0]?.content).toEqual({ type: "brief", ...OK_BRIEF.output });
    }
    const ready = suggestionsOf(live.store).filter((item) => item.kind === "ready");
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ status: "shown", headline: "速览写好了", todoId: todo.id });
    expect(ready[0]?.materialId).toBe(materials[0]?.id);
  });

  it("AC-10: job_done 成功且已有速览 → 只替换内容与 sources,不新增 ready 卡", async () => {
    const now = new Date(2026, 11, 14, 9, 2, 0);
    const live = bootBriefWorker({ real: now });
    const { todo } = seedBrief(live);
    const existing = briefMaterial(todo.id, { id: "m_existing0001" });
    const oldReady = {
      ...readyCardFromMaterial(existing.id, todo.id),
      id: "s_oldready0001",
    };
    live.store.write("materials", materialsFileSchema, { version: 1, items: [existing] });
    live.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [oldReady] });
    const jobId = "j_material0002";
    live.store.write("jobs", jobsFileSchema, { version: 1, items: [makeRunningMaterialJob(todo.id, { id: jobId })] });
    live.push("job_done", {
      job: "material",
      jobId,
      ok: true,
      result: { output: OK_BRIEF.ok ? OK_BRIEF.output : null, sources: OK_BRIEF.ok ? OK_BRIEF.sources : [], tokens: 3 },
      error: null,
    });
    await live.worker.runOnce();
    expect(materialsOf(live.store).filter((item) => item.type === "brief" && item.todoId === todo.id)).toHaveLength(1);
    expect(suggestionsOf(live.store).filter((item) => item.kind === "ready")).toHaveLength(1);
    expect(materialsOf(live.store)[0]?.updatedAt).not.toBe(existing.updatedAt);
  });

  it("AC-11: job_done 失败或输出不合格时资料和卡都不变", async () => {
    const now = new Date(2026, 11, 14, 9, 2, 0);
    const live = bootBriefWorker({ real: now });
    const { todo } = seedBrief(live);
    const existing = briefMaterial(todo.id);
    live.store.write("materials", materialsFileSchema, { version: 1, items: [existing] });
    const beforeSuggestions = suggestionsOf(live.store);
    const jobId = "j_material0003";
    live.store.write("jobs", jobsFileSchema, { version: 1, items: [makeRunningMaterialJob(todo.id, { id: jobId })] });
    live.push("job_done", {
      job: "material",
      jobId,
      ok: true,
      result: { output: { recent: [], questions: [] }, sources: [], tokens: 0 },
      error: null,
    });
    await live.worker.runOnce();
    expect(materialsOf(live.store)).toEqual([existing]);
    expect(suggestionsOf(live.store)).toEqual(beforeSuggestions);

    const failId = "j_material0004";
    live.store.write("jobs", jobsFileSchema, { version: 1, items: [makeRunningMaterialJob(todo.id, { id: failId })] });
    live.push("job_done", { job: "material", jobId: failId, ok: false, result: {}, error: "写作失败" });
    await live.worker.runOnce();
    expect(materialsOf(live.store)).toEqual([existing]);
  });

  it("AC-12: relevant 且已有速览时入队 brief 重写;没有速览或 weak、no_change 不入队", async () => {
    const now = new Date(2026, 11, 14, 9, 0, 0);
    const live = bootBriefWorker({ real: now, runBrief: async () => OK_BRIEF });
    const { todo, watch } = seedBrief(live);
    live.store.write("materials", materialsFileSchema, { version: 1, items: [briefMaterial(todo.id)] });
    const relevant: CheckRun = {
      ok: true,
      output: { outcome: "relevant", timeChange: null, body: "有更新[s1]" },
      sources: [{ id: "s1", title: "页", url: "https://example.com/a" }],
      tokens: 2,
    };
    live.store.write("jobs", jobsFileSchema, { version: 1, items: [makeRunningCheckJob(watch.id, { id: "j_checkrel0001" })] });
    live.push("job_done", {
      job: "check",
      jobId: "j_checkrel0001",
      ok: true,
      result: { output: relevant.ok ? relevant.output : null, sources: relevant.sources, tokens: 2, retryOf: null },
      error: null,
    });
    await live.worker.runOnce();
    await flushMicrotasks();
    const pendingBrief = live.store
      .read("events", eventsFileSchema, { version: 1, items: [] })
      .items.filter((item) => item.type === "timer_due" && item.status === "pending" && item.payload.kind === "brief");
    expect(pendingBrief.length).toBeGreaterThan(0);

    const noBrief = bootBriefWorker({ real: now });
    const seeded = seedBrief(noBrief);
    noBrief.store.write("jobs", jobsFileSchema, { version: 1, items: [makeRunningCheckJob(seeded.watch.id, { id: "j_checkrel0002" })] });
    noBrief.push("job_done", {
      job: "check",
      jobId: "j_checkrel0002",
      ok: true,
      result: { output: relevant.ok ? relevant.output : null, sources: relevant.sources, tokens: 2, retryOf: null },
      error: null,
    });
    await noBrief.worker.runOnce();
    const none = noBrief.store
      .read("events", eventsFileSchema, { version: 1, items: [] })
      .items.some((item) => item.type === "timer_due" && item.payload.kind === "brief");
    expect(none).toBe(false);

    for (const outcome of ["weak", "no_change"] as const) {
      const weakLive = bootBriefWorker({ real: now });
      const row = seedBrief(weakLive);
      weakLive.store.write("materials", materialsFileSchema, { version: 1, items: [briefMaterial(row.todo.id)] });
      weakLive.store.write("jobs", jobsFileSchema, { version: 1, items: [makeRunningCheckJob(row.watch.id, { id: "j_checkweak001" })] });
      weakLive.push("job_done", {
        job: "check",
        jobId: "j_checkweak001",
        ok: true,
        result: {
          output:
            outcome === "weak"
              ? { outcome: "weak", timeChange: null, body: "弱相关[s1]" }
              : { outcome: "no_change", timeChange: null, body: null },
          sources: outcome === "weak" ? [{ id: "s1", title: "页", url: "https://example.com/a" }] : [],
          tokens: 1,
          retryOf: null,
        },
        error: null,
      });
      await weakLive.worker.runOnce();
      const queued = weakLive.store
        .read("events", eventsFileSchema, { version: 1, items: [] })
        .items.some((item) => item.type === "timer_due" && item.payload.kind === "brief");
      expect(queued).toBe(false);
    }
  });

  it("AC-18: 写速览流程不新建 Todo、Goal、Watch,也不改待办日期和时间", async () => {
    const now = new Date(2026, 11, 14, 9, 0, 0);
    const live = bootBriefWorker({ real: now, runBrief: async () => OK_BRIEF });
    const { todo, goal, watch } = seedBrief(live);
    const beforeTodos = structuredClone(todosOf(live.store));
    const beforeGoals = structuredClone(goalsOf(live.store));
    const beforeWatches = structuredClone(watchesOf(live.store));
    live.push("timer_due", { kind: "brief", targetId: todo.id, scheduledFor: now.toISOString() });
    await live.worker.runOnce();
    await flushMicrotasks();
    await live.worker.runOnce();
    expect(todosOf(live.store)).toEqual(beforeTodos);
    expect(goalsOf(live.store)).toEqual(beforeGoals);
    expect(watchesOf(live.store)).toEqual(beforeWatches);
    expect(todosOf(live.store)[0]?.date).toBe(todo.date);
    expect(todosOf(live.store)[0]?.time).toBe(todo.time);
    expect(goalsOf(live.store)[0]?.id).toBe(goal.id);
    expect(watchesOf(live.store)[0]?.id).toBe(watch.id);
  });
});

function readyCardFromMaterial(materialId: string, todoId: string) {
  return {
    id: "s_readyhelper01",
    userId: "me",
    kind: "ready" as const,
    todoId,
    goalId: null,
    materialId,
    runId: null,
    headline: "速览写好了",
    proposedDate: null,
    proposedTime: null,
    status: "shown" as const,
    queuedFor: null,
    resolution: null,
    createdAt: new Date(2026, 11, 14, 9, 0, 0).toISOString(),
    shownAt: new Date(2026, 11, 14, 9, 0, 0).toISOString(),
    resolvedAt: null,
  };
}