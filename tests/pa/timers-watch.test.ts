import { describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { duePoints, watchSource, type TimerData } from "../../src/pa/timers.js";
import { defaultSettings, type Watch } from "../../src/schemas/index.js";
import { makeActiveWatch } from "../helpers/watch-check-harness.js";

function at(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function dataOf(watches: Watch[]): TimerData {
  return { todos: [], goals: [], watches, settings: defaultSettings() };
}

describe("pa timers watch", () => {
  it("AC-6: watchSource 只对 active 且 nextCheckAt 在窗口内的追踪产生到点", () => {
    const dueAt = makeActiveWatch({
      id: "w_due000000001",
      nextCheckAt: new Date(2026, 11, 16, 9, 0, 0).toISOString(),
    });
    const ended = makeActiveWatch({
      id: "w_ended0000001",
      status: "ended",
      endReason: "stopped",
      endedAt: new Date(2026, 11, 16, 9, 0, 0).toISOString(),
      nextCheckAt: new Date(2026, 11, 16, 9, 0, 0).toISOString(),
    });
    const outside = makeActiveWatch({
      id: "w_outside00001",
      nextCheckAt: new Date(2026, 11, 16, 11, 0, 0).toISOString(),
    });
    const from = at(2026, 12, 16, 8, 0);
    const to = at(2026, 12, 16, 10, 0);
    const points = duePoints([watchSource], dataOf([dueAt, ended, outside]), from, to, DEFAULT_RULES);
    expect(points).toEqual([
      {
        kind: "watch",
        targetId: "w_due000000001",
        scheduledFor: dueAt.nextCheckAt,
      },
    ]);
  });
});