import { describe, expect, it } from "vitest";
import { nextWatchCheck } from "../../src/pa/chat.js";
import { failedRetryNextCheckAt } from "../../src/pa/check.js";
import { normalizeNextChecks } from "../../src/pa/watch-schedule.js";
import type { Watch } from "../../src/schemas/index.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function watch(overrides: Partial<Watch> & Pick<Watch, "id">): Watch {
  return {
    userId: "me",
    query: "岗位",
    source: "explicit",
    todoId: null,
    goalId: null,
    reason: null,
    until: null,
    nextCheckAt: "2026-12-12T01:00:00.000Z",
    status: "active",
    endReason: null,
    endedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function at(year: number, month: number, day: number, hour: number, minute: number): Date {
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

describe("normalizeNextChecks", () => {
  it("AC-1: nextCheckAt 早于游标的进行中追踪返回下一个 checkAt；now 在 checkAt 之前是当天，之后是第二天", () => {
    const morning = at(2026, 12, 16, 8, 30);
    const morningPast = at(2026, 12, 15, 9, 0).toISOString();
    const morningOnCursor = new Date(morning.getTime()).toISOString();
    const morningItems = [
      watch({ id: "w_past00000001", nextCheckAt: morningPast }),
      watch({ id: "w_edge00000001", nextCheckAt: morningOnCursor }),
    ].map((item) => Object.freeze(item));
    const morningBefore = JSON.stringify(morningItems);
    const morningNext = nextWatchCheck(morning, "09:00");
    expect(morningNext).toBe(at(2026, 12, 16, 9, 0).toISOString());
    expect(
      normalizeNextChecks({
        watches: morningItems,
        userId: "me",
        now: morning,
        cursorMs: morning.getTime(),
        checkAt: "09:00",
      }),
    ).toEqual([
      { id: "w_past00000001", nextCheckAt: morningNext },
      { id: "w_edge00000001", nextCheckAt: morningNext },
    ]);
    expect(JSON.stringify(morningItems)).toBe(morningBefore);

    const afternoon = at(2026, 12, 16, 10, 0);
    const afternoonNext = nextWatchCheck(afternoon, "09:00");
    expect(afternoonNext).toBe(at(2026, 12, 17, 9, 0).toISOString());
    expect(
      normalizeNextChecks({
        watches: [watch({ id: "w_past00000001", nextCheckAt: morningPast })],
        userId: "me",
        now: afternoon,
        cursorMs: afternoon.getTime(),
        checkAt: "09:00",
      }),
    ).toEqual([{ id: "w_past00000001", nextCheckAt: afternoonNext }]);

    const onTheDot = at(2026, 12, 16, 9, 0);
    expect(nextWatchCheck(onTheDot, "09:00")).toBe(at(2026, 12, 17, 9, 0).toISOString());
  });

  it("AC-2: nextCheckAt 晚于 next + 24 小时的追踪返回 next", () => {
    const now = at(2026, 12, 16, 10, 0);
    const next = nextWatchCheck(now, "09:00");
    const beyond = new Date(new Date(next).getTime() + DAY_MS + 1).toISOString();
    const tenDays = at(2026, 12, 26, 9, 0).toISOString();
    expect(
      normalizeNextChecks({
        watches: [
          watch({ id: "w_over00000001", nextCheckAt: beyond }),
          watch({ id: "w_tenday000001", nextCheckAt: tenDays }),
        ],
        userId: "me",
        now,
        cursorMs: now.getTime(),
        checkAt: "09:00",
      }),
    ).toEqual([
      { id: "w_over00000001", nextCheckAt: next },
      { id: "w_tenday000001", nextCheckAt: next },
    ]);
  });

  it("AC-3: nextCheckAt 在游标之后且不晚于 next + 24 小时的不返回，包括现在加 60 分钟的重试", () => {
    const now = at(2026, 12, 16, 10, 0);
    const next = nextWatchCheck(now, "09:00");
    const horizon = new Date(new Date(next).getTime() + DAY_MS).toISOString();
    const retry = failedRetryNextCheckAt(now, next, 60);
    expect(new Date(retry).getTime()).toBe(now.getTime() + 60 * 60 * 1000);
    expect(new Date(retry).getTime()).toBeLessThan(new Date(next).getTime());
    const inside = new Date(now.getTime() + 1).toISOString();
    const result = normalizeNextChecks({
      watches: [
        watch({ id: "w_retry0000001", nextCheckAt: retry }),
        watch({ id: "w_inside000001", nextCheckAt: inside }),
        watch({ id: "w_next00000001", nextCheckAt: next }),
        watch({ id: "w_horizon00001", nextCheckAt: horizon }),
      ],
      userId: "me",
      now,
      cursorMs: now.getTime(),
      checkAt: "09:00",
    });
    expect(result).toEqual([]);
  });

  it("AC-4: 已结束、nextCheckAt 为 null、别人的追踪不返回；无法解析的时间返回 next", () => {
    const now = at(2026, 12, 16, 10, 0);
    const next = nextWatchCheck(now, "09:00");
    const past = at(2026, 12, 12, 9, 0).toISOString();
    const items = [
      watch({
        id: "w_ended0000001",
        status: "ended",
        endReason: "stopped",
        endedAt: past,
        nextCheckAt: past,
      }),
      watch({ id: "w_null00000001", nextCheckAt: null }),
      watch({ id: "w_other0000001", userId: "other", nextCheckAt: past }),
      watch({ id: "w_bad000000001", nextCheckAt: "not-a-time" }),
      watch({ id: "w_kept00000001", nextCheckAt: next }),
    ];
    const before = JSON.stringify(items);
    expect(
      normalizeNextChecks({
        watches: items,
        userId: "me",
        now,
        cursorMs: now.getTime(),
        checkAt: "09:00",
      }),
    ).toEqual([{ id: "w_bad000000001", nextCheckAt: next }]);
    expect(JSON.stringify(items)).toBe(before);
  });
});
