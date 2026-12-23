import { describe, expect, it } from "vitest";
import { isPastProposal, latestLine, visibleSuggestions } from "../../src/pa/index.js";
import { overdueDrafts } from "../../src/pa/decide.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { suggestionSchema, suggestionsFileSchema, todosFileSchema, watchesFileSchema, type Todo } from "../../src/schemas/index.js";
import { bootWatchCheck, flushMicrotasks, linkedTodoWatch, makeFailedRun, makeLinkedTodo } from "../helpers/watch-check-harness.js";

const NOW = new Date(2026, 11, 24, 10, 0);
const todo = (date: string): Todo => ({ ...makeLinkedTodo(), date, time: null, remind: "none" });
const card = (date: string, time: string | null = null) => suggestionSchema.parse({
  id: "s_change000001", userId: "me", kind: "time_change", todoId: makeLinkedTodo().id, goalId: null, materialId: null, runId: "r_change000001", headline: "改期了",
  proposedDate: date, proposedTime: time, status: "shown", queuedFor: null, resolution: null, createdAt: NOW.toISOString(), shownAt: NOW.toISOString(), resolvedAt: null,
});

async function asked(date: string, time: string | null): Promise<number> {
  const live = bootWatchCheck({ real: NOW, runCheck: async () => ({ ok: true, output: { outcome: "relevant", timeChange: { date, time }, body: "改期了[s1]" }, sources: [{ id: "s1", title: "公告", url: "https://example.com/a" }], tokens: 1 }) });
  const item = todo("2026-12-30");
  const watch = linkedTodoWatch(item.id);
  live.store.write("todos", todosFileSchema, { version: 1, items: [item] });
  live.store.write("watches", watchesFileSchema, { version: 1, items: [watch] });
  live.push("timer_due", { kind: "watch", targetId: watch.id, scheduledFor: NOW.toISOString() });
  await live.worker.runOnce();
  await flushMicrotasks();
  await live.worker.runOnce();
  return live.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items.length;
}

describe("P-59 新日期已经过去", () => {
  it("AC-2: 新日期已经过去就不问「要不要改到那天」，还没到的照常问", async () => {
    expect(await Promise.all([asked("2026-04-10", null), asked("2026-12-23", "12:00"), asked("2026-12-24", "09:00")])).toEqual([0, 0, 0]);
    expect(await Promise.all([asked("2026-12-24", null), asked("2026-12-24", "18:00"), asked("2027-01-02", null)])).toEqual([1, 1, 1]);
    expect(isPastProposal({ date: null, time: null }, NOW)).toBe(false);
  });

  it("AC-2: 放着没回答、日期过去了的那张也不再显示；待办过期了照常问", () => {
    const show = (date: string, time?: string) => visibleSuggestions([card(date, time)], [todo("2026-12-30")], "me", "2026-12-24", NOW).length;
    expect([show("2026-12-23"), show("2026-12-24", "09:00"), show("2026-12-24"), show("2026-12-25")]).toEqual([0, 0, 1, 1]);
    const late = (date: string) => overdueDrafts({ todos: [todo("2026-12-20")], suggestions: [card(date)], userId: "me", now: NOW, rules: DEFAULT_RULES }).length;
    expect([late("2026-12-22"), late("2026-12-28")]).toEqual([1, 0]);
  });
});

describe("P-59 追踪页那一行不留半句", () => {
  const line = (body: string): string => latestLine([{ ...makeFailedRun("w_a"), status: "ok", outcome: "relevant", body, createdAt: new Date(2026, 11, 24, 9).toISOString() }], NOW).replace("今天 09:00 查过：", "");

  it("AC-3: 超过 40 字退到最后一个标点收句", () => {
    expect(line(`第十六届已在2026年4月办完，第十七届开票时间还没公布，${"购票前要先登记".repeat(4)}[s1]`)).toBe("第十六届已在2026年4月办完，第十七届开票时间还没公布。");
    expect(line(`${"甲".repeat(40)}。${"乙".repeat(10)}`)).toBe(`${"甲".repeat(40)}。`);
    expect(line(`今年的票还能不能买？${"乙".repeat(40)}`)).toBe("今年的票还能不能买？");
  });

  it("AC-3: 不超过 40 字原样；没有合适的标点才用「…」，不断在引号里，也不只剩两三个字", () => {
    expect(line("甲".repeat(40))).toBe("甲".repeat(40));
    expect(line("甲".repeat(41))).toBe(`${"甲".repeat(40)}…`);
    expect(line(`今天，${"甲".repeat(50)}`)).toBe(`今天，${"甲".repeat(37)}…`);
    expect(line(`公告说先登记「${"甲".repeat(10)}，${"乙".repeat(40)}」`)).toMatch(/…$/);
  });
});
