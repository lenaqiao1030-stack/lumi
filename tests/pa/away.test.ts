import { describe, expect, it } from "vitest";
import { owedNow, reminderText } from "../../src/pa/away.js";
import { goalsDue, nextMonthDay } from "../../src/pa/goal-due.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { noticeSchema, noticesFileSchema, todosFileSchema, type Notice, type Todo } from "../../src/schemas/index.js";
import { makeGoal, makeTodo } from "../helpers/chat-harness.js";
import { createHarness, getRequest } from "../server/helpers/harness.js";

/** 12 月 22 日是周二 */
const at = (day: number, hour: number, minute = 0): Date => new Date(2026, 11, day, hour, minute);
const OLD = at(10, 9).toISOString();
const once = (over: Partial<Todo> = {}): Todo =>
  makeTodo({ title: "和朋友吃饭", goalId: null, date: "2026-12-22", time: "19:00", remind: "hour_before", createdAt: OLD, lastTouchedAt: OLD, ...over });
const water = (over: Partial<Todo> = {}): Todo =>
  once({ title: "喝水", kind: "repeat", date: null, time: null, remind: "none", repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" }, ...over });
const owed = (todo: Todo, now: Date): string[] =>
  owedNow({ todos: [todo], goals: [], suggestions: [] }, "me", now, DEFAULT_RULES).filter(({ point }) => point.kind === "remind" || point.kind === "repeat").map(({ point }) => point.scheduledFor);
const notice = (scheduled: Date, over: Partial<Notice> = {}): Notice =>
  noticeSchema.parse({ id: "n_notice000001", userId: "me", kind: "remind", todoId: once().id, scheduledFor: scheduled.toISOString(), title: "旧的写法", createdAt: scheduled.toISOString(), dismissedAt: null, ...over });

describe("P-71 哪些算错过", () => {
  it("AC-1: 到点前没有，到点后有，事情开始就没有了", () => {
    const due = at(22, 18).toISOString();
    expect([at(22, 17, 59), at(22, 18), at(22, 18, 59), at(22, 19), at(23, 8)].map((now) => owed(once(), now))).toEqual([[], [due], [due], [], []]);
  });

  it("AC-2: 改动以前的时间不算错过；只有日期的，当天都算没过去；别人的不算", () => {
    expect(owed(once({ lastTouchedAt: at(22, 18, 5).toISOString() }), at(22, 18, 30))).toEqual([]);
    const day = once({ time: null, remind: "prev_day_2000" });
    expect(owed(day, at(22, 23, 59))).toEqual([at(21, 20).toISOString()]);
    expect(owed(day, at(23, 0))).toEqual([]);
    expect(owedNow({ todos: [once({ userId: "other" })], goals: [], suggestions: [] }, "me", at(22, 18, 30), DEFAULT_RULES)).toEqual([]);
  });

  it("AC-3: 重复待办只有今天最近的一次；第一次之前、不在规则日、收工以后隔天都没有", () => {
    expect(owed(water(), at(22, 14, 20))).toEqual([at(22, 14).toISOString()]);
    expect(owed(water(), at(22, 23))).toEqual([at(22, 17).toISOString()]);
    expect([owed(water(), at(22, 8, 59)), owed(water(), at(26, 14))]).toEqual([[], []]);
    expect(owed(water({ lastTouchedAt: at(22, 14, 5).toISOString() }), at(22, 14, 20))).toEqual([]);
  });
});

describe("P-71 提醒条上的字", () => {
  it("AC-4: 到点 5 分钟内是原来的写法，之后写明几点提醒过；改了标题跟着变", () => {
    const row = notice(at(22, 18));
    expect(reminderText(row, once(), at(22, 18, 1))).toBe("「和朋友吃饭」 · 今天 19:00");
    expect(reminderText(row, once({ title: "和同事吃饭" }), at(22, 18, 5))).toBe("18:00 提醒过：19:00 和同事吃饭");
    expect(reminderText(notice(at(22, 14), { kind: "repeat" }), water(), at(22, 14, 1))).toBe("该做「喝水」了");
  });

  it("AC-4: 做完、删除、关掉、改了日期或提醒、规则不含那个时间，都不再显示", () => {
    const now = at(22, 18, 30);
    const row = notice(at(22, 18));
    expect([
      reminderText(row, undefined, now),
      reminderText(row, once({ status: "done", doneAt: OLD }), now),
      reminderText(row, once({ status: "deleted", deletedAt: OLD }), now),
      reminderText(notice(at(22, 18), { dismissedAt: OLD }), once(), now),
      reminderText(row, once({ date: "2026-12-24" }), now),
      reminderText(row, once({ remind: "none" }), now),
      reminderText(notice(at(22, 14), { kind: "repeat" }), water({ repeat: { everyMinutes: 60, from: "15:00", to: "18:00", days: "weekdays" } }), now),
      reminderText(notice(at(21, 14), { kind: "repeat" }), water(), now),
    ]).toEqual([null, null, null, null, null, null, null, null]);
  });
});

describe("P-71 目标到期", () => {
  it("AC-7: 到期当天起算，没有期限、已经结束、问过的不算", () => {
    const goal = makeGoal({ deadline: "2026-12-22" });
    const due = (item: typeof goal, now: Date): number => goalsDue([item], [], "me", now).length;
    expect([due(goal, at(21, 23, 59)), due(goal, at(22, 0)), due(goal, at(30, 9))]).toEqual([0, 1, 1]);
    expect([due({ ...goal, deadline: null }, at(22, 9)), due({ ...goal, status: "achieved", endedAt: OLD }, at(22, 9)), due({ ...goal, userId: "other" }, at(22, 9))]).toEqual([0, 0, 0]);
  });

  it("AC-7: 下个月同一天；没有这一天取月底；隔了很久也不会是过去的日子", () => {
    expect([
      nextMonthDay("2026-12-22", "2026-12-22"),
      nextMonthDay("2027-01-31", "2027-01-31"),
      nextMonthDay("2026-12-22", "2027-03-05"),
      nextMonthDay("2026-12-22", "2027-03-22"),
    ]).toEqual(["2027-01-22", "2027-02-28", "2027-03-22", "2027-04-22"]);
  });
});

describe("P-71 本地版不变", () => {
  it("AC-10: 本地版的提醒还是存着的写法，只显示当天的", async () => {
    const harness = createHarness();
    const today = harness.clock.now();
    const before = new Date(today.getTime() - 86_400_000);
    harness.store.write("todos", todosFileSchema, { version: 1, items: [once()] });
    harness.store.write("notices", noticesFileSchema, {
      version: 1,
      items: [notice(today, { title: "今天的" }), notice(before, { id: "n_notice000002", title: "昨天的" })],
    });
    const page = (await harness.handler(getRequest("/", {}, harness.port))).body;
    expect(page).toContain("<p>今天的</p>");
    expect(page).not.toContain("昨天的");
    expect(page).not.toContain("提醒过");
  });
});
