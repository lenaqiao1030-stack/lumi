import { describe, expect, it } from "vitest";
import {
  eventsFileSchema,
  jobsFileSchema,
  materialsFileSchema,
  goalsFileSchema,
  suggestionsFileSchema,
} from "../../src/schemas/index.js";
import type { ListRun } from "../../src/assistant/material.js";
import { duePoints, listSource } from "../../src/pa/timers.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { defaultSettings } from "../../src/schemas/index.js";
import {
  OK_LIST,
  bootListWorker,
  flushMicrotasks,
  goalsOf,
  jobsOf,
  listMaterial,
  localIso,
  makeRunningCheckJob,
  makeRunningMaterialJob,
  materialsOf,
  seedListGoal,
  suggestionsOf,
  todosOf,
  watchesOf,
  withGoalWatch,
} from "../helpers/list-harness.js";

function deferredList(): {
  promise: Promise<ListRun>;
  resolve: (value: ListRun) => void;
} {
  let resolve!: (value: ListRun) => void;
  const promise = new Promise<ListRun>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("pa worker list", () => {
  it("AC-5: timer_due list 新建 1 个 material Job(targetId = 目标编号)", async () => {
    const now = new Date(2026, 11, 14, 9, 0, 0);
    const live = bootListWorker({ real: now, runList: async () => OK_LIST });
    const { goal } = seedListGoal(live);
    live.push("timer_due", { kind: "list", targetId: goal.id, scheduledFor: now.toISOString() });
    await live.worker.runOnce();
    await flushMicrotasks();
    await live.worker.runOnce();
    const materialJobs = jobsOf(live.store).filter((job) => job.kind === "material");
    expect(materialJobs).toHaveLength(1);
    expect(materialJobs[0]?.targetId).toBe(goal.id);
  });

  it("AC-5: 已有 running check 或 material Job 时 list 到点排队", async () => {
    const now = new Date(2026, 11, 14, 9, 0, 0);
    const gate = deferredList();
    const live = bootListWorker({ real: now, runList: async () => gate.promise });
    const { goal, watch } = seedListGoal(live);
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [makeRunningCheckJob(watch.id, { id: "j_checkblock01" })],
    });
    live.push("timer_due", { kind: "list", targetId: goal.id, scheduledFor: now.toISOString() });
    await live.worker.runOnce();
    expect(jobsOf(live.store).filter((job) => job.kind === "material")).toHaveLength(0);

    gate.resolve(OK_LIST);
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
    live.push("timer_due", { kind: "list", targetId: goal.id, scheduledFor: now.toISOString() });
    for (let step = 0; step < 8; step += 1) {
      await flushMicrotasks();
      await live.worker.runOnce();
    }
    const materialJobs = jobsOf(live.store).filter((job) => job.kind === "material");
    expect(materialJobs).toHaveLength(1);
    expect(materialJobs[0]?.targetId).toBe(goal.id);
  });

  it("AC-5: 目标不再满足条件时 list 的 timer_due 只标完成、不建 Job", async () => {
    const now = new Date(2026, 11, 14, 9, 0, 0);
    const live = bootListWorker({ real: now });
    const { goal } = seedListGoal(live);
    const ended = { ...goal, status: "achieved" as const, endedAt: now.toISOString() };
    live.store.write("goals", goalsFileSchema, { version: 1, items: [ended] });
    live.push("timer_due", { kind: "list", targetId: goal.id, scheduledFor: now.toISOString() });
    await live.worker.runOnce();
    const event = live.store.read("events", eventsFileSchema, { version: 1, items: [] }).items[0];
    expect(event?.status).toBe("done");
    expect(jobsOf(live.store).filter((job) => job.kind === "material")).toHaveLength(0);
  });

  it("AC-6: job_done 成功、目标还没有清单 → 新建 list 资料与 shown 的 ready 卡(goalId = 目标)", async () => {
    const now = new Date(2026, 11, 14, 9, 2, 0);
    const live = bootListWorker({ real: now });
    const { goal } = seedListGoal(live);
    const jobId = "j_matlist00001";
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [makeRunningMaterialJob(goal.id, { id: jobId })],
    });
    live.push("job_done", {
      job: "material",
      jobId,
      ok: true,
      result: {
        output: OK_LIST.ok ? OK_LIST.output : null,
        sources: OK_LIST.ok ? OK_LIST.sources : [],
        tokens: OK_LIST.tokens,
      },
      error: null,
    });
    await live.worker.runOnce();
    const materials = materialsOf(live.store).filter((item) => item.goalId === goal.id && item.type === "list");
    expect(materials).toHaveLength(1);
    expect(materials[0]?.title).toBe("清单");
    if (OK_LIST.ok) {
      expect(materials[0]?.content).toEqual({ type: "list", items: OK_LIST.output.items });
    }
    const ready = suggestionsOf(live.store).filter((item) => item.kind === "ready");
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({
      status: "shown",
      headline: "清单整理好了",
      todoId: null,
      goalId: goal.id,
    });
    expect(ready[0]?.materialId).toBe(materials[0]?.id);
  });

  it("AC-7: job_done 成功、已有清单 → 整份替换 items、sources、updatedAt,不新增卡", async () => {
    const now = new Date(2026, 11, 14, 9, 2, 0);
    const live = bootListWorker({ real: now });
    const { goal } = seedListGoal(live);
    const existing = listMaterial(goal.id, { id: "m_existlist001" });
    const oldReady = {
      id: "s_oldready0001",
      userId: "me",
      kind: "ready" as const,
      todoId: null,
      goalId: goal.id,
      materialId: existing.id,
      runId: null,
      headline: "清单整理好了",
      proposedDate: null,
      proposedTime: null,
      status: "shown" as const,
      queuedFor: null,
      resolution: null,
      createdAt: existing.updatedAt,
      shownAt: existing.updatedAt,
      resolvedAt: null,
    };
    live.store.write("materials", materialsFileSchema, { version: 1, items: [existing] });
    live.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [oldReady] });
    const jobId = "j_matlist00002";
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [makeRunningMaterialJob(goal.id, { id: jobId })],
    });
    live.push("job_done", {
      job: "material",
      jobId,
      ok: true,
      result: { output: OK_LIST.ok ? OK_LIST.output : null, sources: OK_LIST.ok ? OK_LIST.sources : [], tokens: 3 },
      error: null,
    });
    await live.worker.runOnce();
    expect(materialsOf(live.store).filter((item) => item.type === "list" && item.goalId === goal.id)).toHaveLength(1);
    expect(suggestionsOf(live.store).filter((item) => item.kind === "ready")).toHaveLength(1);
    expect(materialsOf(live.store)[0]?.updatedAt).not.toBe(existing.updatedAt);
  });

  it("AC-8: job_done 失败 → 资料和卡都不变;次日 09:00 listSource 仍产生到点", async () => {
    const now = new Date(2026, 11, 14, 9, 2, 0);
    const live = bootListWorker({ real: now });
    const { goal } = seedListGoal(live);
    const existing = listMaterial(goal.id, { updatedAt: new Date(2026, 11, 6, 9, 0, 0).toISOString() });
    const ready = {
      id: "s_listready008",
      userId: "me",
      kind: "ready" as const,
      todoId: null,
      goalId: goal.id,
      materialId: existing.id,
      runId: null,
      headline: "清单整理好了",
      proposedDate: null,
      proposedTime: null,
      status: "shown" as const,
      queuedFor: null,
      resolution: null,
      createdAt: existing.updatedAt,
      shownAt: existing.updatedAt,
      resolvedAt: null,
    };
    live.store.write("materials", materialsFileSchema, { version: 1, items: [existing] });
    live.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [ready] });
    const beforeMaterials = structuredClone(materialsOf(live.store));
    const beforeSuggestions = structuredClone(suggestionsOf(live.store));
    const jobId = "j_matlist00003";
    live.store.write("jobs", jobsFileSchema, {
      version: 1,
      items: [makeRunningMaterialJob(goal.id, { id: jobId })],
    });
    live.push("job_done", { job: "material", jobId, ok: false, result: {}, error: "写作失败" });
    await live.worker.runOnce();
    expect(materialsOf(live.store)).toEqual(beforeMaterials);
    expect(suggestionsOf(live.store)).toEqual(beforeSuggestions);

    const nextDay = duePoints(
      [listSource],
      {
        todos: [],
        goals: [goal],
        watches: [withGoalWatch(goal.id)],
        settings: defaultSettings(),
        materials: materialsOf(live.store),
      },
      new Date(2026, 11, 15, 8, 0, 0).getTime(),
      new Date(2026, 11, 15, 10, 0, 0).getTime(),
      DEFAULT_RULES,
    );
    expect(nextDay.some((point) => point.kind === "list" && point.targetId === goal.id)).toBe(true);
  });

  it("AC-12: 目标达成或结束后 ready 卡不再显示(记为 expired)", async () => {
    const now = new Date(2026, 11, 14, 9, 0, 0);
    const live = bootListWorker({ real: now });
    const { goal } = seedListGoal(live);
    const material = listMaterial(goal.id);
    live.store.write("materials", materialsFileSchema, { version: 1, items: [material] });
    live.store.write("suggestions", suggestionsFileSchema, {
      version: 1,
      items: [
        {
          id: "s_goalready012",
          userId: "me",
          kind: "ready",
          todoId: null,
          goalId: goal.id,
          materialId: material.id,
          runId: null,
          headline: "清单整理好了",
          proposedDate: null,
          proposedTime: null,
          status: "shown",
          queuedFor: null,
          resolution: null,
          createdAt: now.toISOString(),
          shownAt: now.toISOString(),
          resolvedAt: null,
        },
      ],
    });
    live.push("goal_achieve", { goalId: goal.id });
    await live.worker.runOnce();
    expect(suggestionsOf(live.store)[0]?.status).toBe("expired");
  });

  it("AC-13: 整理清单流程不新建 Todo、Goal、Watch,也不改目标期限", async () => {
    const now = new Date(2026, 11, 14, 9, 0, 0);
    const live = bootListWorker({ real: now, runList: async () => OK_LIST });
    const { goal, watch } = seedListGoal(live);
    const beforeTodos = structuredClone(todosOf(live.store));
    const beforeGoals = structuredClone(goalsOf(live.store));
    const beforeWatches = structuredClone(watchesOf(live.store));
    const deadline = goalsOf(live.store)[0]?.deadline;
    live.push("timer_due", { kind: "list", targetId: goal.id, scheduledFor: localIso(2026, 12, 14, 9, 0) });
    await live.worker.runOnce();
    await flushMicrotasks();
    await live.worker.runOnce();
    expect(todosOf(live.store)).toEqual(beforeTodos);
    expect(goalsOf(live.store)).toEqual(beforeGoals);
    expect(watchesOf(live.store)).toEqual(beforeWatches);
    expect(goalsOf(live.store)[0]?.deadline).toBe(deadline);
    expect(goalsOf(live.store)[0]?.id).toBe(goal.id);
    expect(watchesOf(live.store)[0]?.id).toBe(watch.id);
  });
});