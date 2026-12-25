import { describe, expect, it } from "vitest";
import { visibleSuggestions } from "../../src/pa/attention.js";
import { askOverdue } from "../../src/pa/decide-act.js";
import { clashesOf, hasReplay, overdueDrafts, overduePlan, replayTitle } from "../../src/pa/decide.js";
import { nearLabel } from "../../src/pa/when.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { overdueSource, type TimerData } from "../../src/pa/timers.js";
import { suggestionSchema, suggestionsFileSchema, todosFileSchema, type Run, type Suggestion, type Todo } from "../../src/schemas/index.js";
import { createMemoryStore } from "../../src/store/index.js";
import { GOAL_A, makeTodo } from "../helpers/chat-harness.js";

// 2026-12-21 是周一
const NOW = new Date(2026, 11, 21, 9, 0, 0, 0);
const LATE = "t_late00000001";
const NEXT = "t_next00000001";

function late(fields: Partial<Todo> = {}): Todo {
  return makeTodo({ id: LATE, title: "整理用户访谈", date: "2026-12-20", time: null, goalId: null, ...fields });
}

function review(fields: Partial<Todo> = {}): Todo {
  return makeTodo({ id: NEXT, title: "记忆方案评审", date: "2026-12-24", time: "14:00", goalId: GOAL_A, order: 2, ...fields });
}

function card(fields: Partial<Suggestion> = {}): Suggestion {
  return suggestionSchema.parse({
    id: "s_decide000001", userId: "me", kind: "time_change", todoId: LATE, goalId: null, materialId: null, runId: null,
    headline: "时间改了", proposedDate: "2026-12-24", proposedTime: "14:30", status: "shown", queuedFor: null, resolution: null,
    createdAt: NOW.toISOString(), shownAt: NOW.toISOString(), resolvedAt: null, ...fields,
  });
}

function drafts(todos: Todo[], suggestions: Suggestion[] = [], now = NOW) {
  return overdueDrafts({ todos, suggestions, userId: "me", now, rules: DEFAULT_RULES });
}

describe("P-45 要你定的事怎么算", () => {
  it("AC-1: 过期满 1 天的一次性待办出一条待确认;没过期、重复、已完成的不出", () => {
    expect(drafts([late()])).toMatchObject([{ kind: "overdue", todoId: LATE, status: "shown" }]);
    expect(drafts([late({ date: "2026-12-21" })])).toEqual([]);
    expect(drafts([late({ time: "18:00" })])).toEqual([]);
    expect(drafts([late({ time: "08:00" })])).toHaveLength(1);
    expect(drafts([late({ date: null })])).toEqual([]);
    expect(drafts([late({ status: "done", doneAt: NOW.toISOString() })])).toEqual([]);
    expect(drafts([{ ...late(), kind: "repeat" }])).toEqual([]);
    const day = overdueSource.due({} as TimerData, new Date(2026, 11, 21, 0).getTime(), new Date(2026, 11, 21, 23).getTime(), DEFAULT_RULES);
    expect(day).toEqual([{ kind: "overdue", targetId: null, scheduledFor: NOW.toISOString() }]);
  });

  it("AC-2: 同一个到期时间只问一次;改过日期又过期才再问;改到以后的日期后,旧卡不再显示", () => {
    const store = createMemoryStore();
    const ctx = { store, userId: "me", now: NOW, random: () => 0.3 };
    store.write("todos", todosFileSchema, { version: 1, items: [late()] });
    askOverdue(ctx, DEFAULT_RULES);
    askOverdue({ ...ctx, now: new Date(2026, 11, 22, 9) }, DEFAULT_RULES);
    const read = () => store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    expect(read()).toHaveLength(1);
    const moved = [late({ date: "2026-12-23" })];
    const at = new Date(2026, 11, 22, 10);
    expect(visibleSuggestions(read(), [late()], "me", "2026-12-22", at)).toHaveLength(1);
    expect(visibleSuggestions(read(), moved, "me", "2026-12-22", at)).toEqual([]);
    store.write("todos", todosFileSchema, { version: 1, items: moved });
    askOverdue({ ...ctx, now: new Date(2026, 11, 24, 9) }, DEFAULT_RULES);
    expect(read().map((item) => item.status)).toEqual(["expired", "shown"]);
  });

  it("AC-3: 没有后续待办时预填明天;有时预填今天,并写出那件待办", () => {
    expect(overduePlan(late(), [late()], NOW)).toEqual({ date: "2026-12-22", next: null });
    const linked = late({ goalId: GOAL_A });
    expect(overduePlan(linked, [linked, review()], NOW)).toMatchObject({ date: "2026-12-21", next: { id: NEXT } });
    expect(overduePlan(linked, [linked, review({ date: "2026-12-29" })], NOW).next).toBeNull();
    expect(overduePlan(late(), [late(), review()], NOW).next).toBeNull();
    expect([nearLabel("2026-12-20", null, NOW), nearLabel("2026-12-24", "14:00", NOW), nearLabel("2026-12-28", null, NOW)]).toEqual(["12月20日 周日", "12月24日 周四 14:00", "12月28日 周一"]);
  });

  it("AC-4: 过期的有几件问几件;时间变更没回答时不出过期", () => {
    const many = Array.from({ length: 30 }, (_, index) => late({ id: `t_late000000${String(index).padStart(2, "0")}`, order: index, date: "2026-12-10" }));
    const made = drafts(many);
    expect(made.filter((item) => item.status === "shown")).toHaveLength(30);
    expect(drafts([late()], [card()])).toEqual([]);
  });

  it("AC-5: 撞期看同一天、都有具体时间、相差不到 60 分钟", () => {
    const talk = late({ date: "2026-12-23" });
    expect(clashesOf(card(), [talk, review()]).map((todo) => todo.id)).toEqual([NEXT]);
    expect(clashesOf(card({ proposedTime: "15:00" }), [talk, review()])).toEqual([]);
    expect(clashesOf(card({ proposedDate: "2026-12-25" }), [talk, review()])).toEqual([]);
    expect(clashesOf(card(), [talk, review({ time: null })])).toEqual([]);
    expect(clashesOf(card({ proposedTime: null }), [talk, review()])).toEqual([]);
    expect(clashesOf(card(), [talk, review({ status: "done", doneAt: NOW.toISOString() })])).toEqual([]);
  });

  it("AC-6: 来源写明有回放才算有回放", () => {
    const run = (body: string, title = "活动页"): Run => ({ body, sources: [{ id: "s1", url: "https://example.com", title }] }) as unknown as Run;
    expect(hasReplay(run("改到周四,会后有回放"))).toBe(true);
    expect(hasReplay(run("改到周四", "活动页（提供录像）"))).toBe(true);
    expect(hasReplay(run("改到周四"))).toBe(false);
    expect(hasReplay(run("改到周四,不提供回放"))).toBe(false);
    expect(hasReplay(undefined)).toBe(false);
    expect(replayTitle("看线上分享")).toBe("看线上分享（回放）");
    expect(replayTitle(replayTitle("看线上分享"))).toBe("看线上分享（回放）");
    expect(Array.from(replayTitle("长".repeat(60)))).toHaveLength(60);
  });
});
