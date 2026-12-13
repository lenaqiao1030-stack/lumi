import { describe, expect, it } from "vitest";
import type { CheckRun } from "../../src/assistant/check.js";
import { visibleSuggestions } from "../../src/pa/attention.js";
import { localDate } from "../../src/pa/clock.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { renderSuggestionSection } from "../../src/server/pages/board.js";
import {
  suggestionSchema,
  suggestionsFileSchema,
  todoSchema,
  todosFileSchema,
  watchesFileSchema,
  type Suggestion,
  type Todo,
} from "../../src/schemas/index.js";
import {
  bootWatchCheck,
  flushMicrotasks,
  linkedTodoWatch,
  makeActiveWatch,
  makeLinkedTodo,
  type WatchCheckHarness,
} from "../helpers/watch-check-harness.js";

const NOW = new Date(2026, 11, 16, 9, 0, 0, 0);
const USER = "me";

function suggestionsOf(live: WatchCheckHarness): Suggestion[] {
  return live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
}

function todosOf(live: WatchCheckHarness): Todo[] {
  return live.store.read("todos", todosFileSchema, { version: 1, items: [] }).items;
}

function card(id: string, fields: Partial<Suggestion> & Pick<Suggestion, "todoId" | "kind">): Suggestion {
  return suggestionSchema.parse({
    id,
    userId: USER,
    goalId: null,
    materialId: null,
    runId: null,
    headline: "已有建议",
    proposedDate: "2027-04-01",
    proposedTime: "09:00",
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: NOW.toISOString(),
    shownAt: NOW.toISOString(),
    resolvedAt: null,
    ...fields,
  });
}

function many(kind: Suggestion["kind"], count: number): Suggestion[] {
  return Array.from({ length: count }, (_, index) =>
    card("s_" + String(index + 1).padStart(12, "0"), { todoId: "t_filler000001", kind }),
  );
}

function relevant(date: string, time: string, body: string): CheckRun {
  return {
    ok: true,
    output: { outcome: "relevant", timeChange: { date, time }, body },
    sources: [{ id: "s1", title: "招生页", url: "https://example.com/a" }],
    tokens: 4,
  };
}

async function finishWatch(live: WatchCheckHarness, watchId: string): Promise<void> {
  live.push("timer_due", { kind: "watch", targetId: watchId, scheduledFor: NOW.toISOString() });
  await live.worker.runOnce();
  await flushMicrotasks();
  await live.worker.runOnce();
}

function dayAfter(isoDate: string): string {
  const parts = isoDate.split("-").map(Number);
  const year = parts[0] ?? 0;
  const month = parts[1] ?? 1;
  const day = parts[2] ?? 1;
  const utc = new Date(Date.UTC(year, month - 1, day + 1));
  const nextMonth = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const nextDay = String(utc.getUTCDate()).padStart(2, "0");
  return `${String(utc.getUTCFullYear())}-${nextMonth}-${nextDay}`;
}

describe("worker suggestions", () => {
  it("AC-1: 时间变化写入 time_change,headline 去掉 [sN] 并取前 40 字", async () => {
    const body = "甲".repeat(10) + "[s12]" + "甲".repeat(32);
    const live = bootWatchCheck({ real: NOW, runCheck: async () => relevant("2026-12-15", "12:00", body) });
    const todo = makeLinkedTodo();
    const before = structuredClone(todo);
    const watch = linkedTodoWatch(todo.id);
    live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    await finishWatch(live, watch.id);
    const items = suggestionsOf(live);
    expect(items).toHaveLength(1);
    const created = items[0];
    expect(created?.kind).toBe("time_change");
    expect(created?.todoId).toBe(todo.id);
    expect(created?.runId).toBeTruthy();
    expect(created?.proposedDate).toBe("2026-12-15");
    expect(created?.proposedTime).toBe("12:00");
    expect(created?.headline).toBe("甲".repeat(40));
    expect(created?.headline).not.toContain("[s");
    expect(todosOf(live)).toEqual([before]);
  });

  it("AC-2: 时间没变、没挂待办、已完成或重复待办都不出卡", async () => {
    const same = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant("2026-12-20", "10:00", "时间没变[s1]"),
    });
    const sameTodo = makeLinkedTodo();
    const sameWatch = linkedTodoWatch(sameTodo.id);
    same.store.write("todos", todosFileSchema, { version: 1, items: [sameTodo] });
    same.store.write("watches", watchesFileSchema, { version: 1, items: [sameWatch] });
    await finishWatch(same, sameWatch.id);
    expect(suggestionsOf(same)).toEqual([]);

    const bare = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant("2026-12-15", "12:00", "没有待办[s1]"),
    });
    const bareWatch = makeActiveWatch();
    bare.store.write("watches", watchesFileSchema, { version: 1, items: [bareWatch] });
    await finishWatch(bare, bareWatch.id);
    expect(suggestionsOf(bare)).toEqual([]);

    const done = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant("2026-12-15", "12:00", "已经完成[s1]"),
    });
    const doneTodo = todoSchema.parse({ ...makeLinkedTodo(), status: "done", doneAt: NOW.toISOString() });
    const doneWatch = linkedTodoWatch(doneTodo.id, { id: "w_donewatch001" });
    done.store.write("todos", todosFileSchema, { version: 1, items: [doneTodo] });
    done.store.write("watches", watchesFileSchema, { version: 1, items: [doneWatch] });
    await finishWatch(done, doneWatch.id);
    expect(suggestionsOf(done)).toEqual([]);

    const repeat = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant("2026-12-15", "12:00", "重复待办[s1]"),
    });
    const repeatTodo = todoSchema.parse({
      ...makeLinkedTodo("t_repeat000001"),
      kind: "repeat",
      date: null,
      time: null,
      remind: "none",
      repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" },
      repeatLog: null,
    });
    const repeatWatch = linkedTodoWatch(repeatTodo.id, { id: "w_repeatwatch1" });
    repeat.store.write("todos", todosFileSchema, { version: 1, items: [repeatTodo] });
    repeat.store.write("watches", watchesFileSchema, { version: 1, items: [repeatWatch] });
    await finishWatch(repeat, repeatWatch.id);
    expect(suggestionsOf(repeat)).toEqual([]);
  });

  it("AC-3: 同一条待办再来一次时间变化,旧卡过期,只有新卡可见", async () => {
    let change = { date: "2026-12-18", time: "09:00", body: "第一次[s1]" };
    const live = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant(change.date, change.time, change.body),
    });
    const todo = makeLinkedTodo();
    const watch = linkedTodoWatch(todo.id);
    live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    await finishWatch(live, watch.id);
    const first = suggestionsOf(live)[0];
    expect(first?.status).toBe("shown");
    change = { date: "2026-12-19", time: "15:00", body: "第二次[s1]" };
    await finishWatch(live, watch.id);
    const items = suggestionsOf(live);
    expect(items.find((item) => item.id === first?.id)?.status).toBe("expired");
    const visible = visibleSuggestions(items, [todo], USER, localDate(NOW));
    expect(visible).toHaveLength(1);
    expect(visible[0]?.proposedDate).toBe("2026-12-19");
    expect(visible[0]?.proposedTime).toBe("15:00");
    expect(visible[0]?.headline).toBe("第二次");
  });

  it("AC-4: no_change、weak 或 failed 不出卡", async () => {
    const cases: CheckRun[] = [
      { ok: true, output: { outcome: "no_change", timeChange: null, body: null }, sources: [], tokens: 1 },
      { ok: true, output: { outcome: "weak", timeChange: null, body: "关系不大" }, sources: [], tokens: 1 },
      { ok: false, error: "查失败", tokens: 0 },
    ];
    for (const result of cases) {
      const live = bootWatchCheck({ real: NOW, runCheck: async () => result });
      const todo = makeLinkedTodo();
      const watch = linkedTodoWatch(todo.id);
      live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
      live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
      await finishWatch(live, watch.id);
      expect(suggestionsOf(live)).toEqual([]);
    }
  });

  it("AC-5: 今天已有 10 张待确认卡时,不紧急的排到明天,第二天出现在看板上", async () => {
    const live = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant("2027-06-02", "11:00", "明年才改[s1]"),
    });
    const todo = { ...makeLinkedTodo(), date: "2027-06-01", time: "10:00" };
    const watch = linkedTodoWatch(todo.id);
    live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.store.write("suggestions", suggestionsFileSchema, { version: 1, items: many("time_change", 10) });
    await finishWatch(live, watch.id);
    const created = suggestionsOf(live).find((item) => item.todoId === todo.id);
    const tomorrow = dayAfter(localDate(NOW));
    expect(created).toMatchObject({ status: "queued", queuedFor: tomorrow });
    expect(visibleSuggestions(suggestionsOf(live), [todo], USER, localDate(NOW)).some((item) => item.id === created?.id)).toBe(false);
    const later = new Date(2026, 11, 17, 9, 0, 0, 0);
    const html = renderSuggestionSection({
      suggestions: suggestionsOf(live),
      todos: [todo],
      runs: [],
      userId: USER,
      now: later,
      csrf: "csrf",
    });
    expect(html).toContain("Lumi 的建议");
    expect(html).toContain("明年才改");
    const todayHtml = renderSuggestionSection({
      suggestions: suggestionsOf(live),
      todos: [todo],
      runs: [],
      userId: USER,
      now: NOW,
      csrf: "csrf",
    });
    expect(todayHtml).not.toContain("明年才改");
  });

  it("AC-6: 名额已满时,影响 30 小时内安排的直接 shown", async () => {
    const soon = new Date(NOW.getTime() + 30 * 3_600_000);
    const date = localDate(soon);
    const time = `${String(soon.getHours()).padStart(2, "0")}:${String(soon.getMinutes()).padStart(2, "0")}`;
    const live = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant(date, time, "三十小时内[s1]"),
    });
    const todo = { ...makeLinkedTodo(), date: "2027-06-01", time: "10:00" };
    const watch = linkedTodoWatch(todo.id);
    live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.store.write("suggestions", suggestionsFileSchema, { version: 1, items: many("time_change", 10) });
    await finishWatch(live, watch.id);
    const created = suggestionsOf(live).find((item) => item.todoId === todo.id);
    expect(created?.status).toBe("shown");
    expect(created?.queuedFor).toBeNull();
  });

  it("AC-7: 工作循环里的 placeDecision 使用规则里的 dailyMax", async () => {
    const live = bootWatchCheck({
      real: NOW,
      rules: { ...DEFAULT_RULES, decide: { dailyMax: 2, urgentHours: 48 } },
      runCheck: async () => relevant("2027-06-02", "11:00", "超过两张[s1]"),
    });
    const todo = { ...makeLinkedTodo(), date: "2027-06-01", time: "10:00" };
    const watch = linkedTodoWatch(todo.id);
    live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.store.write("suggestions", suggestionsFileSchema, { version: 1, items: many("time_change", 2) });
    await finishWatch(live, watch.id);
    expect(suggestionsOf(live).find((item) => item.todoId === todo.id)?.status).toBe("queued");
  });

  it("AC-8: trim 卡不占名额,待确认已满时建议清理仍然 shown", async () => {
    const live = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant("2027-06-02", "11:00", "清理不占名额[s1]"),
    });
    const todo = { ...makeLinkedTodo(), date: "2027-06-01", time: "10:00" };
    const watch = linkedTodoWatch(todo.id);
    live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    live.store.write("suggestions", suggestionsFileSchema, { version: 1, items: many("trim", 10) });
    await finishWatch(live, watch.id);
    expect(suggestionsOf(live).find((item) => item.todoId === todo.id)?.status).toBe("shown");

    const idle = todoSchema.parse({
      ...makeLinkedTodo("t_idle00000001"),
      title: "整理笔记",
      date: null,
      time: null,
      lastTouchedAt: new Date(2026, 11, 7, 9, 0).toISOString(),
      trimAsked: false,
    });
    live.store.write("todos", todosFileSchema, { version: 1, items: [todo, idle] });
    live.store.write("suggestions", suggestionsFileSchema, {
      version: 1,
      items: suggestionsOf(live).filter((item) => item.kind !== "trim").concat(many("time_change", 10)),
    });
    live.push("timer_due", { kind: "trim", targetId: null, scheduledFor: NOW.toISOString() });
    await live.worker.runOnce();
    const trim = suggestionsOf(live).find((item) => item.kind === "trim" && item.todoId === idle.id);
    expect(trim?.status).toBe("shown");
  });

  it("AC-9: 9 天没动且没定日期的一次性待办,trim 到点生成下周一的卡并记下问过", async () => {
    const touched = new Date(2026, 11, 7, 9, 0).toISOString();
    const title = "记".repeat(45);
    const live = bootWatchCheck({ real: NOW });
    const todo = todoSchema.parse({
      ...makeLinkedTodo(),
      title,
      date: null,
      time: null,
      lastTouchedAt: touched,
      trimAsked: false,
    });
    live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
    live.push("timer_due", { kind: "trim", targetId: null, scheduledFor: NOW.toISOString() });
    await live.worker.runOnce();
    const items = suggestionsOf(live);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "trim",
      todoId: todo.id,
      runId: null,
      headline: "记".repeat(40),
      proposedDate: "2026-12-21",
      proposedTime: null,
      status: "shown",
    });
    const saved = todosOf(live)[0];
    expect(saved?.trimAsked).toBe(true);
    expect(saved?.date).toBeNull();
    expect(saved?.time).toBeNull();
    expect(saved?.lastTouchedAt).toBe(touched);
    expect(todosOf(live)).toHaveLength(1);
  });

  it("AC-10: 有日期、重复、已经问过、不满 7 天或别人的待办都不生成", async () => {
    const live = bootWatchCheck({ real: NOW });
    const dated = todoSchema.parse({
      ...makeLinkedTodo("t_dated0000001"),
      date: "2026-12-20",
      time: "10:00",
      lastTouchedAt: new Date(2026, 11, 1, 9, 0).toISOString(),
    });
    const repeat = todoSchema.parse({
      ...makeLinkedTodo("t_repeat000001"),
      kind: "repeat",
      date: null,
      time: null,
      remind: "none",
      repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" },
      repeatLog: null,
      lastTouchedAt: new Date(2026, 11, 1, 9, 0).toISOString(),
    });
    const asked = todoSchema.parse({
      ...makeLinkedTodo("t_asked0000001"),
      date: null,
      time: null,
      trimAsked: true,
      lastTouchedAt: new Date(2026, 11, 1, 9, 0).toISOString(),
    });
    const recent = todoSchema.parse({
      ...makeLinkedTodo("t_recent000001"),
      date: null,
      time: null,
      lastTouchedAt: new Date(2026, 11, 10, 9, 0).toISOString(),
    });
    const exact = todoSchema.parse({
      ...makeLinkedTodo("t_exact0000001"),
      date: null,
      time: null,
      lastTouchedAt: new Date(2026, 11, 9, 9, 0).toISOString(),
    });
    const foreign = todoSchema.parse({
      ...makeLinkedTodo("t_other0000001"),
      userId: "other",
      date: null,
      time: null,
      lastTouchedAt: new Date(2026, 11, 1, 9, 0).toISOString(),
    });
    const before = [dated, repeat, asked, recent, exact, foreign];
    live.store.write("todos", todosFileSchema, { version: 1, items: before });
    live.push("timer_due", { kind: "trim", targetId: null, scheduledFor: NOW.toISOString() });
    await live.worker.runOnce();
    expect(suggestionsOf(live)).toEqual([]);
    expect(todosOf(live)).toEqual(before);
  });

  it("AC-19: 完成待办后卡过期,5 秒内撤销完成则卡恢复", async () => {
    const live = bootWatchCheck({ real: NOW });
    const todo = makeLinkedTodo();
    const suggestion = card("s_done00000001", { todoId: todo.id, kind: "time_change", headline: "要改时间" });
    live.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
    live.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [suggestion] });
    live.push("todo_done", { todoId: todo.id, undoId: "u_undo00000001" });
    await live.worker.runOnce();
    expect(suggestionsOf(live)[0]?.status).toBe("expired");
    expect(todosOf(live)[0]?.status).toBe("done");
    live.offset.set(5000);
    live.push("undo", { undoId: "u_undo00000001" });
    await live.worker.runOnce();
    expect(todosOf(live)[0]?.status).toBe("open");
    expect(suggestionsOf(live)[0]?.status).toBe("shown");
    expect(suggestionsOf(live)[0]?.headline).toBe("要改时间");
  });

  it("AC-21: 生成建议不新建待办,也不改待办的日期和时间", async () => {
    const live = bootWatchCheck({
      real: NOW,
      runCheck: async () => relevant("2026-12-15", "12:00", "只出卡[s1]"),
    });
    const dated = makeLinkedTodo();
    const idle = todoSchema.parse({
      ...makeLinkedTodo("t_idle00000001"),
      title: "闲置待办",
      date: null,
      time: null,
      lastTouchedAt: new Date(2026, 11, 1, 9, 0).toISOString(),
      trimAsked: false,
    });
    const watch = linkedTodoWatch(dated.id);
    live.store.write("todos", todosFileSchema, { version: 1, items: [dated, idle] });
    live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
    await finishWatch(live, watch.id);
    live.push("timer_due", { kind: "trim", targetId: null, scheduledFor: NOW.toISOString() });
    await live.worker.runOnce();
    const saved = todosOf(live);
    expect(saved).toHaveLength(2);
    expect(saved.find((item) => item.id === dated.id)?.date).toBe(dated.date);
    expect(saved.find((item) => item.id === dated.id)?.time).toBe(dated.time);
    expect(saved.find((item) => item.id === idle.id)?.date).toBeNull();
    expect(saved.find((item) => item.id === idle.id)?.time).toBeNull();
    expect(suggestionsOf(live).some((item) => item.kind === "time_change")).toBe(true);
    expect(suggestionsOf(live).some((item) => item.kind === "trim")).toBe(true);
  });
});
