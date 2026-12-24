import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { noticesFileSchema, suggestionSchema, suggestionsFileSchema, todosFileSchema, type Notice } from "../../src/schemas/index.js";
import { renderReminders, renderSuggestionSection } from "../../src/server/pages/board.js";
import { GOAL_A, makeTodo } from "../helpers/chat-harness.js";
import { createHarness, getRequest } from "./helpers/harness.js";

const NOW = new Date(2026, 11, 3, 8, 0, 0, 0);
const pad = (index: number): string => String(index).padStart(12, "0");
const day = (index: number): string => `2027-01-${String(index + 1).padStart(2, "0")}`;

/** 编号越大的越急 */
function matters(count: number) {
  const todos = Array.from({ length: count }, (_, index) => makeTodo({ id: `t_${pad(index)}`, title: `第${String(index)}件`, date: "2027-02-01", time: null, goalId: null, order: index }));
  const suggestions = todos.map((todo, index) => suggestionSchema.parse({
    id: `s_${pad(index)}`, userId: "me", kind: "time_change", todoId: todo.id, goalId: null, materialId: null, runId: null, headline: "时间改了",
    proposedDate: day(count - 1 - index), proposedTime: null, status: index % 2 === 0 ? "shown" : "queued", queuedFor: index % 2 === 0 ? null : "2026-12-04",
    resolution: null, createdAt: NOW.toISOString(), shownAt: index % 2 === 0 ? NOW.toISOString() : null, resolvedAt: null,
  }));
  return { todos, suggestions };
}

const section = (count: number, ask = ""): string => renderSuggestionSection({ ...matters(count), runs: [], userId: "me", now: NOW, csrf: "x" }, ask);
const titles = (html: string): string[] => [...html.matchAll(/<article[^>]* data-title="([^"]*)"/g)].map((match) => match[1] ?? "");

describe("P-67 看板上件数多的时候", () => {
  it("AC-1: 30 件都在页面上，最急的在最前，写明一共几件", async () => {
    const harness = createHarness();
    const { todos, suggestions } = matters(30);
    harness.store.write("todos", todosFileSchema, { version: 1, items: todos });
    harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items: suggestions });
    const page = (await harness.handler(getRequest("/", {}, harness.port))).body;
    expect(titles(page)).toEqual(Array.from({ length: 30 }, (_, index) => `第${String(29 - index)}件`));
    expect(page).toContain("有 30 件要你定。");
    expect(page).toContain("一共 30 件要你定，最急的在最前面。");
  });

  it("AC-6: 先摆 3 个泡泡和 3 张卡，其余折起来并写明还有几件；3 件以内和以前一样", () => {
    for (const [count, more] of [[5, 0], [6, 0], [12, 6], [30, 24]] as const) {
      const html = section(count);
      const folded = /<details class="more"><summary>还有 (\d+) 件<\/summary>(.*)<\/details>/.exec(html);
      expect(Number(folded?.[1] ?? 0), String(count)).toBe(more);
      expect(titles(folded?.[2] ?? "")).toHaveLength(more);
      expect(titles(html)).toHaveLength(count);
    }
    expect(section(3)).not.toMatch(/一共|还有 \d/);
    expect(section(0)).toBe("");
  });

  it("AC-6: 「怎么样了」在件数多时排在最急的 3 件后面，不多时仍在最前", () => {
    const ask = `<article data-title="${GOAL_A}"></article>`;
    expect(titles(section(5, ask)).indexOf(GOAL_A)).toBe(3);
    expect(titles(section(3, ask)).indexOf(GOAL_A)).toBe(3);
    expect(titles(section(2, ask)).indexOf(GOAL_A)).toBe(0);
    expect(titles(section(0, ask))).toEqual([GOAL_A]);
  });

  it("AC-6: 脚本按服务端的先后补泡泡，换下来的卡回到列表，不会藏起来", () => {
    const js = readFileSync("public/lumi.js", "utf8");
    expect(js).toContain("(crowded() ? cards.slice(0, SLOTS.length) : cards)");
    expect(js).toContain('all.get(b.card.id).art.classList.remove("in-bubble");');
    expect(js).toContain("left.card.rank - right.card.rank || left.si - right.si");
  });

  it("AC-7: 提醒有几条显示几条，超过 3 条时写明还有几条，点开看全", async () => {
    const harness = createHarness();
    const items: Notice[] = Array.from({ length: 7 }, (_, index) => ({
      id: `n_${pad(index)}`, userId: "me", kind: "remind", todoId: "t_000000000001", scheduledFor: NOW.toISOString(), title: `提醒${String(index)}`,
      createdAt: new Date(NOW.getTime() - index * 60_000).toISOString(), dismissedAt: null,
    }));
    harness.store.write("notices", noticesFileSchema, { version: 1, items });
    const page = (await harness.handler(getRequest("/", {}, harness.port))).body;
    const folded = /<details class="more"><summary>还有 4 条<\/summary>(.*?)<\/details>/.exec(page)?.[1] ?? "";
    expect(page.match(/<div class="reminder">/g)).toHaveLength(7);
    expect(folded.match(/<div class="reminder">/g)).toHaveLength(4);
    expect(folded).toContain("<form data-live ");
    const few = renderReminders(items.slice(0, 3).map((item) => ({ id: item.id, kind: item.kind, title: item.title, todoId: item.todoId })));
    expect(few).not.toMatch(/<details|data-live/);
  });

  it("AC-8: 「关于」第 2 条说看事情，不说件数；第 1 条不变", async () => {
    const harness = createHarness();
    const page = (await harness.handler(getRequest("/about", {}, harness.port))).body;
    expect(page).toContain("<li>待办只由你添加；改日期、删除都要你确认</li><li>没有新消息不打扰你；会改变你安排的，来了就问你</li>");
  });
});
