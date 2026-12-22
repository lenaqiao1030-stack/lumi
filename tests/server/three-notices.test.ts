import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { demoSteps } from "../../src/demo/bar.js";
import {
  goalsFileSchema,
  suggestionSchema,
  suggestionsFileSchema,
  todoSchema,
  todosFileSchema,
  type Suggestion,
  type Todo,
} from "../../src/schemas/index.js";
import { COPY } from "../../src/server/copy.js";
import { themeCss } from "../../src/server/theme.js";
import { GOAL_A, makeGoal } from "../helpers/chat-harness.js";
import { createHarness, getRequest } from "./helpers/harness.js";

const NOW = new Date(2026, 11, 20, 9, 0, 0, 0);
const INTERVIEW = "t_notice000001";
const NOTES = "t_notice000002";

function todo(fields: Partial<Todo>): Todo {
  return todoSchema.parse({
    id: INTERVIEW,
    userId: "me",
    title: "Northwind 面试",
    kind: "once",
    date: "2026-12-22",
    time: "10:00",
    remind: "none",
    repeat: null,
    repeatLog: null,
    goalId: null,
    order: 1,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: new Date(2026, 11, 10, 9, 0).toISOString(),
    trimAsked: false,
    sourceMessageId: null,
    createdAt: NOW.toISOString(),
    ...fields,
  });
}

function card(id: string, kind: Suggestion["kind"], fields: Partial<Suggestion>): Suggestion {
  return suggestionSchema.parse({
    id,
    userId: "me",
    kind,
    todoId: null,
    goalId: null,
    materialId: null,
    runId: null,
    headline: "面试时间有变动",
    proposedDate: null,
    proposedTime: null,
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: NOW.toISOString(),
    shownAt: NOW.toISOString(),
    resolvedAt: null,
    ...fields,
  });
}

const CHANGE = card("s_notice000001", "time_change", { todoId: INTERVIEW, proposedDate: "2026-12-23", proposedTime: "14:00" });
const BRIEF = card("s_notice000002", "ready", { todoId: INTERVIEW, materialId: "m_notice000001" });
const LIST = card("s_notice000003", "ready", { goalId: GOAL_A, materialId: "m_notice000002" });
const TRIM = card("s_notice000004", "trim", { todoId: NOTES, proposedDate: "2026-12-21" });

async function board(items: Suggestion[]): Promise<string> {
  const harness = createHarness({ realNow: () => NOW });
  harness.store.write("goals", goalsFileSchema, { version: 1, items: [makeGoal({ id: GOAL_A })] });
  harness.store.write("todos", todosFileSchema, {
    version: 1,
    items: [todo({}), todo({ id: NOTES, title: "整理笔记", date: null, time: null, order: 2 })],
  });
  harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items });
  return (await harness.handler(getRequest("/", {}, harness.port))).body;
}

function script(): string {
  return readFileSync(join(process.cwd(), "public/lumi.js"), "utf8");
}

function section(html: string): string {
  return /<section class="suggestions">[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
}

describe("P-34 三种通知方式", () => {
  it("AC-1: 速览和建议清理挂在各自的待办下面,不进「Lumi 的建议」", async () => {
    const html = await board([BRIEF, TRIM]);
    expect(section(html)).toBe("");
    const first = html.indexOf(`id="todo-${INTERVIEW}"`);
    const second = html.indexOf(`id="todo-${NOTES}"`);
    const brief = html.indexOf("已备好 · 速览");
    const trim = html.indexOf("建议清理 · 10 天没动");
    expect(first).toBeGreaterThan(-1);
    expect(brief).toBeGreaterThan(first);
    expect(second).toBeGreaterThan(brief);
    expect(trim).toBeGreaterThan(second);
    expect(html).toContain(`action="/suggestions/${BRIEF.id}/view"`);
    expect(html).toContain(`/?dialog=date:${NOTES}&amp;d=2026-12-21`);
    expect(html).toContain(`/?dialog=delete:${NOTES}`);
    expect(html).toContain(`action="/suggestions/${TRIM.id}/retain"`);
  });

  it("AC-2: 目标的清单挂在目标下面", async () => {
    const html = await board([LIST]);
    const goal = html.indexOf(`href="/goals/${GOAL_A}"`);
    const list = html.indexOf("已备好 · 清单");
    expect(goal).toBeGreaterThan(-1);
    expect(list).toBeGreaterThan(goal);
    expect(html.indexOf(`id="todo-${INTERVIEW}"`)).toBeGreaterThan(list);
    expect(html).toContain(`action="/suggestions/${LIST.id}/view"`);
  });

  it("AC-3: 待确认在目标和待办上面,带改到什么时候和两个按钮", async () => {
    const html = await board([CHANGE, BRIEF]);
    const part = section(html);
    expect(part).toContain('data-title="Northwind 面试"');
    expect(part).toContain('data-moved="改到 12月23日 14:00"');
    expect(part).toContain("改日期");
    expect(part).toContain(`action="/suggestions/${CHANGE.id}/keep"`);
    expect(part).not.toContain("已备好");
    expect(html.indexOf(part)).toBeLessThan(html.indexOf('<section class="goals">'));
    const dayOnly = section(await board([{ ...CHANGE, proposedTime: null }]));
    expect(dayOnly).toContain('data-moved="改到 12月23日"');
  });

  it("AC-4: 脚本只把待确认变成泡泡,不再定时晃动", () => {
    const js = script();
    expect(js).toContain('form[action$="/keep"]');
    expect(js).not.toContain("b.nudge");
    expect(js).not.toContain('kind: "trim"');
    expect(js).not.toContain('kind = "ready"');
    expect(js).toContain("if (!RM) kick(b, -Math.PI / 2, 0.09);");
  });

  it("AC-5: 只隐藏已变成泡泡的卡片,手机上不显示泡泡旁的按钮", () => {
    const css = themeCss();
    expect(css).not.toContain(".lumi-on .suggestions { display: none; }");
    expect(css).toContain(".lumi-on .suggestion.in-bubble { display: none; }");
    expect(css.slice(css.indexOf("@media (max-width: 54rem)"))).toContain(".lumi-ask { display: none; }");
  });

  it("AC-6: 文案不再说做好的东西放在泡泡里", () => {
    expect(COPY.boardStatus(1, 0, 2)).toBe("我做好了 1 件，放在看板上。没有要你定的事。我在盯 2 件。");
    const js = script();
    expect(js).toContain("做好了就放在看板上；只有需要你拍板的事，我才会冒泡泡来问你。");
    expect(js).toContain("做好了会放在看板上。");
    expect(js).not.toMatch(/放进泡泡|浮上来/);
    expect(demoSteps("2026-12-21")[5]).toContain("挂在面试待办下面");
  });
});
