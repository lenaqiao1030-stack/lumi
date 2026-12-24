import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { visibleSuggestions } from "../../src/pa/attention.js";
import { overdueDrafts } from "../../src/pa/decide.js";
import { DEFAULT_RULES, parseRules } from "../../src/pa/rules.js";
import { suggestionSchema, suggestionsFileSchema, type Suggestion, type Todo } from "../../src/schemas/index.js";
import { createMemoryStore } from "../../src/store/index.js";
import { makeTodo } from "../helpers/chat-harness.js";

const NOW = new Date(2026, 11, 21, 9, 0, 0, 0);
const TODAY = "2026-12-21";
const pad = (index: number): string => String(index).padStart(12, "0");

function todo(index: number, date: string | null, time: string | null = null): Todo {
  return makeTodo({ id: `t_${pad(index)}`, title: `事 ${String(index)}`, date, time, goalId: null, order: index });
}

function card(index: number, fields: Partial<Suggestion> = {}): Suggestion {
  return suggestionSchema.parse({
    id: `s_${pad(index)}`, userId: "me", kind: "time_change", todoId: `t_${pad(index)}`, goalId: null, materialId: null, runId: null,
    headline: "时间改了", proposedDate: "2026-12-30", proposedTime: null, status: "shown", queuedFor: null, resolution: null,
    createdAt: NOW.toISOString(), shownAt: NOW.toISOString(), resolvedAt: null, ...fields,
  });
}

const order = (cards: readonly Suggestion[], todos: readonly Todo[], now = NOW): number[] =>
  visibleSuggestions(cards, todos, "me", TODAY, now).map((item) => Number(item.id.slice(2)));

describe("P-67 打不打扰看事情，不看次数", () => {
  it("AC-1: 一天到期 30 件，30 件当天都出卡、都看得到", () => {
    const todos = Array.from({ length: 30 }, (_, index) => todo(index, "2026-12-10"));
    const made = overdueDrafts({ todos, suggestions: [], userId: "me", now: NOW, rules: DEFAULT_RULES });
    expect(made).toHaveLength(30);
    expect(made.every((item) => item.status === "shown" && item.queuedFor === null)).toBe(true);
    const cards = made.map((item, index) => suggestionSchema.parse({ ...item, id: `s_${pad(index)}` }));
    expect(visibleSuggestions(cards, todos, "me", TODAY, NOW)).toHaveLength(30);
  });

  it("AC-2: 旧数据里排到明天或更晚的卡，打开就看得到", () => {
    const cards = [card(1, { status: "queued", queuedFor: "2026-12-22", shownAt: null }), card(2, { status: "queued", queuedFor: "2027-01-09", shownAt: null })];
    expect(order(cards, [todo(1, "2026-12-29"), todo(2, "2026-12-29")]).sort()).toEqual([1, 2]);
  });

  it("AC-3: 新版本写的数据仍合旧版本的结构，每张都是旧版本会显示的 shown", () => {
    const store = createMemoryStore();
    const [draft] = overdueDrafts({ todos: [todo(1, "2026-12-19")], suggestions: [], userId: "me", now: NOW, rules: DEFAULT_RULES });
    store.write("suggestions", suggestionsFileSchema, { version: 1, items: [suggestionSchema.parse({ ...draft, id: `s_${pad(1)}` })] });
    const [saved] = store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    expect(saved).toMatchObject({ status: "shown", queuedFor: null, shownAt: NOW.toISOString() });
    expect(Object.keys(saved ?? {}).sort()).toEqual([
      "createdAt", "goalId", "headline", "id", "kind", "materialId", "proposedDate", "proposedTime", "queuedFor", "resolution", "resolvedAt", "runId", "shownAt", "status", "todoId", "userId",
    ]);
  });

  it("AC-4: 旧规则文件写着每天上限，照常读，不报错，也不起作用", () => {
    for (const decide of ['{"dailyMax":3,"urgentHours":12}', '{"dailyMax":-1}']) {
      const parsed = parseRules(`{"decide":${decide},"watch":{"autoMax":5}}`);
      expect(parsed.invalidKeys).toEqual([]);
      expect(parsed.rules).not.toHaveProperty("decide");
      expect(parsed.rules.watch.autoMax).toBe(5);
    }
  });

  it("AC-5: 按现在的时间和新时间里较早的那个，从近到远排，不看谁先来", () => {
    const todos = [todo(1, "2027-01-20"), todo(2, "2026-12-22", "10:00"), todo(3, "2026-12-28"), todo(4, TODAY)];
    const cards = [
      card(1, { proposedDate: "2027-01-10", createdAt: "2026-12-21T00:59:00.000Z" }),
      card(2, { proposedDate: "2027-02-01" }),
      card(3, { proposedDate: "2026-12-24", proposedTime: "15:00" }),
      card(4, { proposedDate: "2026-12-31" }),
    ];
    expect(order(cards, todos)).toEqual([4, 2, 3, 1]);
    expect(order([...cards].reverse(), todos)).toEqual([4, 2, 3, 1]);
  });

  it("AC-5: 过期很久的不压过马上要到的；原来的时间已经过去的改期，看新时间", () => {
    const todos = [todo(1, "2026-12-01"), todo(2, "2026-12-26"), todo(3, "2026-12-10")];
    const cards = [
      card(1, { kind: "overdue", proposedDate: "2026-12-22" }),
      card(2, { proposedDate: "2026-12-23" }),
      card(3, { proposedDate: TODAY, proposedTime: "15:00" }),
    ];
    expect(order(cards, todos)).toEqual([3, 2, 1]);
  });

  it("AC-5: 已备好和建议清理仍排在要你定的后面", () => {
    const todos = [todo(1, null), todo(2, "2027-05-01")];
    expect(order([card(1, { kind: "trim", proposedDate: "2026-12-28" }), card(2, { proposedDate: "2027-05-02" })], todos)).toEqual([2, 1]);
  });

  it("AC-9: 产品文档和技术文档里没有还在生效的每天上限", () => {
    for (const path of ["docs/design/prd.md", "docs/design/tech.md", "src/server/copy.ts", "src/pa/rules.ts", "src/pa/attention.ts"]) {
      expect(readFileSync(path, "utf8"), path).not.toMatch(/每天最多 ?10 ?[件条]|dailyMax|urgentHours|排到第二天 \/|上限 10 件/);
    }
  });
});
