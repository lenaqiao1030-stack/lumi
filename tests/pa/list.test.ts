import { describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { buildListJobInput } from "../../src/pa/material.js";
import { duePoints, listSource, type TimerData } from "../../src/pa/timers.js";
import { defaultSettings, type Goal } from "../../src/schemas/index.js";
import {
  listMaterial,
  sampleGoal,
  withGoalWatch,
  LIST_TODAY,
} from "../helpers/list-harness.js";

function at(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function timerData(overrides: Partial<TimerData> = {}): TimerData {
  return {
    todos: [],
    goals: [],
    watches: [],
    settings: defaultSettings(),
    materials: [],
    ...overrides,
  };
}

function isoDaysAgo(from: string, days: number): string {
  const base = new Date(from);
  base.setDate(base.getDate() - days);
  return base.toISOString();
}

describe("pa list", () => {
  it("AC-4: listSource 有 with_goal 追踪且还没有清单时下一个 09:00 产生到点;3 天前更新的不产生;8 天前更新的产生;已结束或无 with_goal 不产生", () => {
    const goal = sampleGoal();
    const watch = withGoalWatch(goal.id);
    const fresh = listMaterial(goal.id);
    const recent = listMaterial(goal.id, {
      id: "m_listrecent01",
      updatedAt: isoDaysAgo(fresh.updatedAt, 3),
    });
    const stale = listMaterial(goal.id, {
      id: "m_liststale0001",
      updatedAt: isoDaysAgo(fresh.updatedAt, 8),
    });
    const endedGoal: Goal = { ...goal, status: "achieved", endedAt: "2026-12-10T00:00:00.000Z" };
    const autoOnly = withGoalWatch(goal.id, { id: "w_autoonly0001", source: "auto" });

    const due = duePoints(
      [listSource],
      timerData({ goals: [goal], watches: [watch] }),
      at(2026, 12, 14, 8, 0),
      at(2026, 12, 14, 10, 0),
      DEFAULT_RULES,
    );
    expect(due).toEqual([
      expect.objectContaining({ kind: "list", targetId: goal.id }),
    ]);

    const skippedRecent = duePoints(
      [listSource],
      timerData({ goals: [goal], watches: [watch], materials: [recent] }),
      at(2026, 12, 14, 8, 0),
      at(2026, 12, 14, 10, 0),
      DEFAULT_RULES,
    );
    expect(skippedRecent).toHaveLength(0);

    const dueStale = duePoints(
      [listSource],
      timerData({ goals: [goal], watches: [watch], materials: [stale] }),
      at(2026, 12, 14, 8, 0),
      at(2026, 12, 14, 10, 0),
      DEFAULT_RULES,
    );
    expect(dueStale).toEqual([
      expect.objectContaining({ kind: "list", targetId: goal.id }),
    ]);

    const ended = duePoints(
      [listSource],
      timerData({ goals: [endedGoal], watches: [watch] }),
      at(2026, 12, 14, 8, 0),
      at(2026, 12, 14, 10, 0),
      DEFAULT_RULES,
    );
    expect(ended).toHaveLength(0);

    const noWithGoal = duePoints(
      [listSource],
      timerData({ goals: [goal], watches: [autoOnly] }),
      at(2026, 12, 14, 8, 0),
      at(2026, 12, 14, 10, 0),
      DEFAULT_RULES,
    );
    expect(noWithGoal).toHaveLength(0);
  });

  it("AC-4: buildListJobInput 取最早创建的 active with_goal 追踪 query", () => {
    const goal = sampleGoal();
    const earlier = withGoalWatch(goal.id, { id: "w_earlier00001", createdAt: "2026-11-01T00:00:00.000Z", query: "较早的 query" });
    const later = withGoalWatch(goal.id, {
      id: "w_later0000001",
      createdAt: "2026-12-10T00:00:00.000Z",
      query: "每周新岗位",
    });
    const input = buildListJobInput({
      jobId: "j_buildlist001",
      today: LIST_TODAY,
      goal,
      watches: [later, earlier],
      rules: DEFAULT_RULES,
    });
    expect(input?.query).toBe("较早的 query");
  });
});