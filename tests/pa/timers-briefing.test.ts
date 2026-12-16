import { describe, expect, it } from "vitest";
import { briefingSource, type TimerData } from "../../src/pa/index.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { defaultSettings } from "../../src/schemas/index.js";

function at(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function iso(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

function data(time: string): TimerData {
  const settings = defaultSettings();
  return {
    todos: [],
    goals: [],
    watches: [],
    settings: { ...settings, briefing: { ...settings.briefing, time } },
  };
}

function point(year: number, month: number, day: number, hour: number, minute: number) {
  return { kind: "briefing" as const, targetId: null, scheduledFor: iso(year, month, day, hour, minute) };
}

describe("briefingSource", () => {
  it("AC-1: 窗口跨两天时在 briefing.time 产生两个到点;改成 07:30 跟着变;窗口里没有这个时刻时不产生", () => {
    const span = briefingSource.due(data("08:00"), at(2026, 12, 16, 7, 0), at(2026, 12, 17, 9, 0), DEFAULT_RULES);
    expect(span).toEqual([point(2026, 12, 16, 8, 0), point(2026, 12, 17, 8, 0)]);

    const earlier = briefingSource.due(data("07:30"), at(2026, 12, 16, 7, 0), at(2026, 12, 17, 9, 0), DEFAULT_RULES);
    expect(earlier).toEqual([point(2026, 12, 16, 7, 30), point(2026, 12, 17, 7, 30)]);

    expect(briefingSource.due(data("08:00"), at(2026, 12, 16, 9, 0), at(2026, 12, 16, 10, 0), DEFAULT_RULES)).toEqual([]);
    expect(briefingSource.due(data("08:00"), at(2026, 12, 16, 8, 0), at(2026, 12, 16, 9, 0), DEFAULT_RULES)).toEqual([]);
    expect(briefingSource.due(data("08:00"), at(2026, 12, 16, 7, 0), at(2026, 12, 16, 8, 0), DEFAULT_RULES)).toEqual([
      point(2026, 12, 16, 8, 0),
    ]);

    const missing = { todos: [], goals: [], watches: [] } as unknown as TimerData;
    expect(briefingSource.due(missing, at(2026, 12, 16, 7, 0), at(2026, 12, 16, 8, 0), DEFAULT_RULES)).toEqual([
      point(2026, 12, 16, 8, 0),
    ]);
  });
});
