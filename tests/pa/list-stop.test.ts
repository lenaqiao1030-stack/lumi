import { describe, expect, it } from "vitest";
import type { ListRun } from "../../src/assistant/material.js";
import { stopLine } from "../../src/pa/watch-view.js";
import { stopsFileSchema } from "../../src/schemas/index.js";
import { renderGoalMaterials } from "../../src/server/pages/goals.js";
import { bootListWorker, flushMicrotasks, jobsOf, localIso, materialsOf, OK_LIST, seedListGoal } from "../helpers/list-harness.js";

describe("P-58 目标研究的额度", () => {
  it("AC-3: 额度拦下不算失败，目标页写明原因；下一次到点做成后这句话去掉", async () => {
    let next: ListRun = { ok: false, error: "额度不够，没有做", tokens: 0, blocked: "today" };
    const live = bootListWorker({ runList: async () => next });
    const { goal } = seedListGoal(live);
    const due = async (day: number): Promise<void> => {
      live.push("timer_due", { kind: "list", targetId: goal.id, scheduledFor: localIso(2026, 12, day, 9, 0) });
      await live.worker.runOnce();
      await flushMicrotasks(12);
      await live.worker.runOnce();
    };
    const stops = () => live.store.read("stops", stopsFileSchema, { version: 1, items: [] }).items;

    await due(14);
    expect(jobsOf(live.store).map((job) => job.status)).toEqual(["done"]);
    expect(materialsOf(live.store)).toEqual([]);
    const line = stopLine(stops(), goal.id, live.clock.now());
    expect(renderGoalMaterials(null, live.clock.now(), line)).toContain("今天的额度用完了，明天接着查。");

    next = OK_LIST;
    await due(15);
    expect([stops(), materialsOf(live.store).length]).toEqual([[], 1]);
  });
});
