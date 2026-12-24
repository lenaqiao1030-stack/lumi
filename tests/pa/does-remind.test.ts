import { describe, expect, it } from "vitest";
import { remindLabel } from "../../src/pa/chat.js";
import { pickRemind, remindMs, settleRemind } from "../../src/pa/remind.js";
import { onceADay, nextRepeatRemind, repeatOf, repeatSlots, repeatSummary, repeatToday } from "../../src/pa/repeat.js";
import { GOAL_A, makeGoal, makeTodo, seedStore } from "../helpers/chat-harness.js";
import { act, doesBoot, draft, NOW, repeatDraft, undoIdOf } from "../helpers/does-harness.js";

const SUNDAY = { date: "2026-12-13", time: "10:00" };

function picked(asked: Parameters<typeof pickRemind>[1], when: Parameters<typeof pickRemind>[0] = SUNDAY, now = NOW) {
  const pick = pickRemind(when, asked, now);
  const label = remindLabel(when, pick.remind, now);
  return { remind: pick.remind, label, note: pick.note === null ? null : pick.note(label) };
}

describe("P-69 几点提醒", () => {
  it("AC-6: 「X 点提醒我做某事」就在那个点提醒", () => {
    expect(picked({ remind: "at_time" })).toEqual({ remind: "at_time", label: "明天 10:00", note: null });
  });

  it.each([
    [10, "before_10", "明天 09:50"],
    [30, "before_30", "明天 09:30"],
    [60, "hour_before", "明天 09:00"],
  ])("AC-6: 「提前 %i 分钟」有这一档就用这一档", (remindBefore, remind, label) => {
    expect(picked({ remindBefore })).toEqual({ remind, label, note: null });
  });

  it("AC-6: 没有的档选早一点的，并说清楚", () => {
    expect(picked({ remindBefore: 15 })).toEqual({ remind: "before_30", label: "明天 09:30", note: "没有「提前 15 分钟」这一档，先设在 明天 09:30 提醒。" });
    expect(picked({ remindBefore: 2 * 24 * 60 }, { date: "2026-12-20", time: "10:00" })).toMatchObject({ remind: "prev_day_2000", note: expect.stringContaining("没有「提前 2 天」这一档") });
    expect(picked({ remindBefore: 24 * 60 })).toMatchObject({ remind: "prev_day_2000", note: null });
  });

  it("AC-6: 没提到时，有时间提前 1 小时，只有日期当天 08:00，没有日期不提醒", () => {
    expect(picked({}).remind).toBe("hour_before");
    expect(picked({}, { date: "2026-12-13", time: null })).toMatchObject({ remind: "same_day_0800", label: "明天 08:00" });
    expect(picked({}, { date: null, time: null })).toMatchObject({ remind: "none", label: "不提醒", note: null });
  });

  it("AC-6: 算出来已经过了，换后面最近的一档；都过了就不提醒", () => {
    const today = { date: "2026-12-12", time: "09:15" };
    expect(picked({}, today)).toMatchObject({ remind: "before_30", note: null });
    expect(picked({ remindBefore: 60 }, today)).toMatchObject({ remind: "before_30", note: expect.stringContaining("已经过了") });
    expect(picked({ remind: "same_day_0800" }, { date: "2026-12-12", time: null })).toMatchObject({ remind: "none", note: "提醒的时间已经过了，这条不再提醒。" });
    expect(settleRemind(today, "at_time", new Date(2026, 11, 12, 9, 15))).toBe("none");
  });

  it("AC-8: 以后的版本写的、不认识的提醒当作不提醒", () => {
    expect(remindMs(SUNDAY, "before_45")).toBeNull();
    expect(remindLabel(SUNDAY, "before_45", NOW)).toBe("不提醒");
  });

  it("AC-6: 准时提醒到点真的出现，提前一分钟还没有", async () => {
    const boot = doesBoot();
    const said = await boot.say("周日 10 点提醒我取蛋糕", { reply: "确认后我就记下。", intent: "todo", card: draft("取蛋糕", { ...SUNDAY, remind: "at_time" }) });
    expect(await boot.page("/chat")).toContain('提醒</span> 明天 10:00');
    await boot.confirm(said[0]?.id ?? "");
    expect(boot.todos()[0]?.remind).toBe("at_time");
    await boot.until(new Date(2026, 11, 13, 9, 59));
    expect(boot.notices()).toEqual([]);
    await boot.until(new Date(2026, 11, 13, 10, 0));
    expect(boot.notices()).toHaveLength(1);
  });

  it("AC-6: 修改卡写出改前改后的提醒时刻，改完存的就是那一档", async () => {
    const boot = doesBoot();
    const todo = makeTodo({ title: "取蛋糕", ...SUNDAY, remind: "hour_before", goalId: null });
    seedStore(boot.store, { todos: [todo] });
    const said = await boot.say("提前 10 分钟提醒就行", { reply: "确认后就改。", intent: "edit", card: { kind: "edit", target: "todo", id: todo.id, changes: { remindBefore: 10 } } });
    expect(await boot.page("/chat")).toContain("提醒：明天 09:00 → 明天 09:50");
    await boot.confirm(said[0]?.id ?? "");
    expect(boot.todos()[0]?.remind).toBe("before_10");
  });

  it("AC-6: 进展卡里的下一步也写出提醒时刻", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { goals: [makeGoal()] });
    await boot.say("样板间看过了，周日 10 点去签字", {
      reply: "确认后我就记到目标里。",
      intent: "progress",
      card: { kind: "progress", goalId: GOAL_A, contextAdd: { label: "进展", text: "样板间看过了" }, youDo: [{ title: "签字", ...SUNDAY, remind: null }] },
    });
    expect(await boot.page("/chat")).toContain('提醒</span> 明天 09:00');
  });
});

describe("P-69 重复", () => {
  it("AC-7: 每天、工作日、周末、指定星期几、每 1 小时的写法", () => {
    expect(repeatSummary(onceADay([1, 2, 3, 4, 5, 6, 7], "22:00"))).toBe("每天 22:00");
    expect(repeatSummary(onceADay([5, 4, 3, 2, 1], "08:00"))).toBe("工作日 08:00");
    expect(repeatSummary(onceADay([6, 7], null))).toBe("周末");
    expect(repeatSummary(onceADay([4, 2], "19:30"))).toBe("每周二、四 19:30");
    expect(repeatSummary(repeatOf(repeatDraft({ everyMinutes: 60, to: "18:00" }), "09:00").repeat)).toBe("每 1 小时 · 09:00–18:00 · 每天");
  });

  it("AC-7: 一天一次只有一个时点；没说几点算一天一次、不提醒", () => {
    expect(repeatSlots(onceADay([2, 4], "19:30"), "2026-12-15")).toEqual(["19:30"]);
    expect(repeatSlots(onceADay([2, 4], "19:30"), "2026-12-16")).toEqual([]);
    const anytime = onceADay([1, 2, 3, 4, 5, 6, 7], null);
    expect(repeatSlots(anytime, "2026-12-15")).toEqual([]);
    expect(repeatToday(makeTodo({ kind: "repeat", date: null, time: null, repeat: anytime }), "2026-12-15")).toMatchObject({ done: 0, planned: 1 });
    expect(nextRepeatRemind(anytime, "2026-12-12", "08:30")).toBeNull();
    expect(repeatSlots(onceADay([1, 2, 3, 4, 5, 6, 7], "23:59"), "2026-12-15")).toEqual(["23:58"]);
  });

  async function daily() {
    const boot = doesBoot();
    const said = await boot.say("每天晚上 10 点提醒我吃药", { reply: "确认后我就记下。", intent: "todo", card: draft("吃药", { time: "22:00", remind: "at_time", repeat: repeatDraft() }) });
    return { boot, said };
  }

  it("AC-7: 「每天晚上 10 点」建成重复，卡片写「重复 每天 22:00」", async () => {
    const { boot, said } = await daily();
    const page = await boot.page("/chat");
    expect(page).toContain('重复</span> 每天 22:00');
    expect(page).toContain("今天 22:00 起，到点提醒");
    await boot.confirm(said[0]?.id ?? "");
    expect(boot.todos()[0]).toMatchObject({ kind: "repeat", date: null, time: null, repeat: { from: "22:00", days: "everyday" } });
  });

  it("AC-7: 到点出提醒，带「完成这次」；说「药吃了」也只算这一次", async () => {
    const { boot, said } = await daily();
    await boot.confirm(said[0]?.id ?? "");
    await boot.until(new Date(2026, 11, 12, 22, 0));
    expect(boot.notices()).toMatchObject([{ kind: "repeat", dismissedAt: null }]);
    expect(await boot.page("/")).toContain("完成这次");
    const id = boot.todos()[0]?.id ?? "";
    const done = await boot.say("药吃了", act("done", "吃药", [id]));
    expect(done[0]?.text).toBe("已完成这次：吃药");
    expect(boot.todos()[0]).toMatchObject({ status: "open", repeatLog: { date: "2026-12-12", count: 1 } });
    expect(boot.notices()[0]?.dismissedAt).not.toBeNull();
    const again = await boot.say("药吃了", act("done", "吃药", [id]));
    expect(again[0]?.text).toBe("「吃药」今天已经达成了。");
    await boot.undo(undoIdOf(done[0]));
    expect(boot.todos()[0]?.repeatLog).toBeNull();
    expect(boot.notices()[0]?.dismissedAt).toBeNull();
  });

  it("AC-7: 没说几点就不编，卡上写「不提醒」", async () => {
    const boot = doesBoot();
    const said = await boot.say("每周二、四练琴", { reply: "确认后我就记下。", intent: "todo", card: draft("练琴", { repeat: repeatDraft({ days: [2, 4] }) }) });
    const page = await boot.page("/chat");
    expect(page).toContain('重复</span> 每周二、四');
    expect(page).toContain('提醒</span> 不提醒');
    await boot.confirm(said[0]?.id ?? "");
    expect(boot.todos()[0]?.repeat?.days).toEqual([2, 4]);
  });

  it("AC-7: 「每 1 小时，9 点到 18 点」照旧能用", async () => {
    const boot = doesBoot();
    const said = await boot.say("工作日 9 点到 18 点每小时喝水", { reply: "确认后我就记下。", intent: "todo", card: draft("喝水", { time: "09:00", repeat: repeatDraft({ days: [1, 2, 3, 4, 5], everyMinutes: 60, to: "18:00" }) }) });
    await boot.confirm(said[0]?.id ?? "");
    expect(boot.todos()[0]?.repeat).toEqual({ everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" });
  });

  it("AC-7: 每月的先记下一次，并说清楚还不能这样重复", async () => {
    const boot = doesBoot();
    const said = await boot.say("每月 1 号交房租", { reply: "确认后我就记下。", intent: "todo", card: draft("交房租", { date: "2027-01-01" }) });
    expect(said[0]?.text).toBe("确认后我就记下。现在还不能按这个频率重复，先记下一次的。");
    expect(said[0]?.card?.data).toMatchObject({ date: "2027-01-01", title: "交房租" });
  });

  it("AC-7: 重复的可以改几点、星期几，不能改到某一天", async () => {
    const { boot, said } = await daily();
    await boot.confirm(said[0]?.id ?? "");
    const id = boot.todos()[0]?.id ?? "";
    const edit = (changes: Record<string, unknown>) => ({ reply: "确认后就改。", intent: "edit", card: { kind: "edit", target: "todo", id, changes } });
    const moved = await boot.say("吃药改到 9 点半", edit({ time: "21:30" }));
    expect(await boot.page("/chat")).toContain("重复：每天 22:00 → 每天 21:30");
    await boot.confirm(moved[0]?.id ?? "");
    expect(boot.todos()[0]?.repeat).toMatchObject({ from: "21:30", days: "everyday" });
    const dated = await boot.say("吃药改到周三", edit({ date: "2026-12-16" }));
    expect(dated[0]).toMatchObject({ card: null, text: "这条是重复的，不能改到某一天；几点做、星期几做都可以改。" });
  });
});
