import { describe, expect, it } from "vitest";
import { renderBoardPage } from "../../src/server/pages/board.js";
import { renderPage, type PageInput } from "../../src/server/pages/layout.js";
import { renderNewsDetailPage } from "../../src/server/pages/news.js";
import { renderStatusPage } from "../../src/server/pages/status.js";
import { themeCss } from "../../src/server/theme.js";
import { GOAL_A, makeGoal, makeTodo, seedStore } from "../helpers/chat-harness.js";
import { createHarness, getRequest } from "./helpers/harness.js";

const DONE = "t_asktop000001";
const OPEN = "t_asktop000002";
const MISSING = "t_doesnotexist";
const ASKING = "怎么样了？";
const UNDO = "u_valid000001";

function mainInner(html: string): string {
  const start = html.indexOf("<main>\n");
  const end = html.indexOf("\n</main>", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return html.slice(start + "<main>\n".length, end);
}

function expectAskLeads(html: string, bodyStart: string): void {
  const inner = mainInner(html);
  const askAt = inner.indexOf(ASKING);
  const bodyAt = inner.indexOf(bodyStart);
  expect(html).toContain(ASKING);
  expect(inner.startsWith('<div class="ask">')).toBe(true);
  expect(askAt).toBeGreaterThanOrEqual(0);
  expect(bodyAt).toBeGreaterThan(askAt);
  expect(html.slice(html.indexOf("</main>"))).not.toContain(ASKING);
}

function braceBlock(css: string, start: string): string {
  const at = css.indexOf(start);
  expect(at).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(at, i + 1);
    }
  }
  throw new Error("未闭合:" + start);
}

function doneOnActiveGoal() {
  const boot = createHarness();
  seedStore(boot.store, {
    todos: [makeTodo({ id: DONE, title: "提交面试作品集", status: "done", doneAt: "2026-12-14T09:00:00.000Z", goalId: GOAL_A })],
    goals: [makeGoal({ id: GOAL_A, status: "active" })],
  });
  return boot;
}

describe("ask bar at top", () => {
  it("AC-1: 完成后 GET /?ask= 时怎么样了是看板最上面的一张卡片，且不在 main 之后", async () => {
    const boot = doneOnActiveGoal();
    const page = await boot.handler(getRequest(`/?ask=${DONE}`, {}, boot.port));
    expect(page.status).toBe(200);
    const inner = mainInner(page.body);
    expect(inner.indexOf('data-kind="done"')).toBeGreaterThan(inner.indexOf('<h1 class="board-hello">'));
    expect(inner.indexOf(ASKING)).toBeLessThan(inner.indexOf('<section class="goals">'));
    expect(page.body.slice(page.body.indexOf("</main>"))).not.toContain(ASKING);
  });

  it("AC-2: 撤销提示仍在 main 之后，怎么样了在 main 内且不在 toast 里", async () => {
    const boot = createHarness({
      undoState: {
        isActive(undoId) {
          return undoId === UNDO ? { text: "已完成「提交面试作品集」" } : null;
        },
      },
    });
    seedStore(boot.store, {
      todos: [makeTodo({ id: DONE, title: "提交面试作品集", status: "done", doneAt: "2026-12-14T09:00:00.000Z", goalId: GOAL_A })],
      goals: [makeGoal({ id: GOAL_A, status: "active" })],
    });
    const page = await boot.handler(getRequest(`/?undo=${UNDO}&ask=${DONE}`, {}, boot.port));
    const inner = mainInner(page.body);
    const after = page.body.slice(page.body.indexOf("</main>"));
    const toast = /<div class="toast"[\s\S]*?<\/div>/.exec(after)?.[0] ?? "";
    expect(after).toContain('class="toast"');
    expect(inner).toContain(ASKING);
    expect(inner).not.toContain('class="toast"');
    expect(toast).not.toContain(ASKING);
    expect(toast.length).toBeGreaterThan(0);
  });

  it("AC-3: 待办页与目标页的怎么样了在 main 开头、正文之前", async () => {
    const boot = doneOnActiveGoal();
    const todo = await boot.handler(getRequest(`/todos/${DONE}?ask=${DONE}`, {}, boot.port));
    const goal = await boot.handler(getRequest(`/goals/${GOAL_A}?ask=${DONE}`, {}, boot.port));
    expect(todo.status).toBe(200);
    expect(goal.status).toBe(200);
    expectAskLeads(todo.body, "← 看板");
    expectAskLeads(goal.body, "← 看板");
  });

  it("AC-4: 未完成、目标已结束、编号不存在或格式不对时不出现怎么样了，main 开头无多余输出", async () => {
    const openBoot = createHarness();
    seedStore(openBoot.store, {
      todos: [makeTodo({ id: OPEN, status: "open", goalId: GOAL_A })],
      goals: [makeGoal({ id: GOAL_A, status: "active" })],
    });
    const ended = createHarness();
    seedStore(ended.store, {
      todos: [makeTodo({ id: DONE, status: "done", doneAt: "2026-12-14T09:00:00.000Z", goalId: GOAL_A })],
      goals: [makeGoal({ id: GOAL_A, status: "achieved", endedAt: "2026-12-14T09:00:00.000Z" })],
    });
    const absent = doneOnActiveGoal();
    const cases = [
      openBoot.handler(getRequest(`/?ask=${OPEN}`, {}, openBoot.port)),
      ended.handler(getRequest(`/?ask=${DONE}`, {}, ended.port)),
      absent.handler(getRequest(`/?ask=${MISSING}`, {}, absent.port)),
      absent.handler(getRequest("/?ask=nope", {}, absent.port)),
    ];
    for (const pending of cases) {
      const page = await pending;
      expect(page.body).not.toContain(ASKING);
      expect(mainInner(page.body).startsWith('<h1 class="board-hello">')).toBe(true);
    }
  });

  it("AC-5: toast 淡出终态与减少动态效果都隐藏，ask 不用 fixed", () => {
    const css = themeCss();
    const frames = braceBlock(css, "@keyframes toast-out");
    const toState = /to\s*\{[^}]*\}/.exec(frames)?.[0] ?? "";
    expect(toState).toContain("opacity: 0");
    expect(toState).toContain("visibility: hidden");
    const reduced = braceBlock(css, "@media (prefers-reduced-motion: reduce)");
    const toastRule = /\.toast\s*\{[^}]*\}/.exec(reduced)?.[0] ?? "";
    expect(toastRule).toContain("animation-delay: var(--undo-wait)");
    const askRule = /\.ask\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(askRule).toContain("margin-bottom: var(--space-md)");
    expect(askRule).not.toContain("position: fixed");
  });

  it("AC-6: 不传 top 或传空串时输出相同，main 后紧跟正文", () => {
    const omitted = renderBoardPage({ newsBody: "<p>正文</p>" });
    const empty = renderBoardPage({ newsBody: "<p>正文</p>", top: "" });
    expect(empty).toBe(omitted);
    expect(mainInner(omitted).startsWith("<h1>看板</h1>")).toBe(true);
    const base: PageInput = {
      title: "标题",
      nav: "board",
      body: "<p>甲</p>",
      bubble: null,
    };
    expect(renderPage({ ...base, top: "" })).toBe(renderPage(base));
    expect(mainInner(renderPage(base)).startsWith("<p>甲</p>")).toBe(true);
  });

  it("追踪、关于、对话、新闻、演示和状态页把顶部条放在 main 开头", async () => {
    const boot = doneOnActiveGoal();
    const paths = ["/watches", "/about", "/chat", "/news", "/demo"];
    for (const path of paths) {
      const page = await boot.handler(getRequest(`${path}?ask=${DONE}`, {}, boot.port));
      expect(page.status).toBe(200);
      expect(mainInner(page.body).startsWith('<div class="ask">')).toBe(true);
      expect(page.body.slice(page.body.indexOf("</main>"))).not.toContain(ASKING);
    }
    const detail = renderNewsDetailPage({
      date: "2026-12-12",
      newsBody: "<p>早报</p>",
      top: '<div class="ask"><p>怎么样了？</p></div>',
    });
    const status = renderStatusPage("找不到", "other", { top: '<div class="ask"><p>怎么样了？</p></div>' });
    expectAskLeads(detail, "<h1>");
    expectAskLeads(status, "<p>找不到</p>");
  });
});
