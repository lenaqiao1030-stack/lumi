import { describe, expect, it } from "vitest";
import { nextRepeatStart, repeatSlots, repeatSummary, repeatToday } from "../../src/pa/repeat.js";
import { todoSchema, type Todo } from "../../src/schemas/index.js";

const REPEAT = { everyMinutes: 60 as const, from: "09:00", to: "18:00", days: "weekdays" as const };

function repeatTodo(log: Todo["repeatLog"]): Todo {
  return todoSchema.parse({
    id: "t_aaaaaaaaaaaa",
    userId: "me",
    title: "起来活动、喝水",
    kind: "repeat",
    date: null,
    time: null,
    remind: "none",
    repeat: REPEAT,
    repeatLog: log,
    goalId: null,
    order: 0,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: "2026-12-14T01:00:00.000Z",
    trimAsked: false,
    sourceMessageId: null,
    createdAt: "2026-12-14T01:00:00.000Z",
  });
}

describe("repeat", () => {
  it("AC-2: repeatSlots 在工作日按间隔展开,周末为空,半小时只取到结束之前", () => {
    const hourly = repeatSlots(REPEAT, "2026-12-14");
    expect(hourly).toHaveLength(9);
    expect(hourly[0]).toBe("09:00");
    expect(hourly[8]).toBe("17:00");
    expect(repeatSlots(REPEAT, "2026-12-12")).toEqual([]);
    expect(repeatSlots({ everyMinutes: 30, from: "09:00", to: "10:00", days: "everyday" }, "2026-12-14")).toEqual([
      "09:00",
      "09:30",
    ]);
  });

  it("AC-3: repeatToday 区分进行中、已达成和不在规则日;旧记录不算今天", () => {
    expect(repeatToday(repeatTodo({ date: "2026-12-14", count: 2 }), "2026-12-14")).toEqual({
      done: 2,
      planned: 9,
      state: "active",
    });
    expect(repeatToday(repeatTodo({ date: "2026-12-14", count: 9 }), "2026-12-14").state).toBe("achieved");
    expect(repeatToday(repeatTodo({ date: "2026-12-13", count: 4 }), "2026-12-14")).toMatchObject({ done: 0, state: "active" });
    const off = repeatToday(repeatTodo(null), "2026-12-12");
    expect(off).toEqual({ done: 0, planned: 0, state: "off" });
    expect(nextRepeatStart(REPEAT, "2026-12-12")).toEqual({ date: "2026-12-14", time: "09:00" });
    expect(repeatSummary(REPEAT)).toBe("每 1 小时 · 09:00\u201318:00 · 工作日");
  });
});
