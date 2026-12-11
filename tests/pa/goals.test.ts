import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GoalTransitionError,
  achieveGoal,
  abandonGoal,
  createGoal,
  editGoal,
  goalStats,
  parseContextLines,
  setGoalDeadline,
} from "../../src/pa/goals.js";
import { goalsFileSchema, type Goal, type Material, type Todo } from "../../src/schemas/index.js";

const ISO = "2026-12-01T00:00:00.000Z";
const LATER = "2026-12-23T15:00:00.000Z";

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: "g_aaaaaaaaaaaa",
    userId: "me",
    title: "拿到 offer",
    deadline: "2026-12-31",
    status: "active",
    context: [],
    endedAt: null,
    sourceMessageId: null,
    createdAt: ISO,
    ...overrides,
  };
}

function makeTodo(id: string, goalId: string | null, status: Todo["status"]): Todo {
  return {
    id,
    userId: "me",
    title: "待办",
    kind: "once",
    date: "2026-12-16",
    time: null,
    remind: "none",
    repeat: null,
    repeatLog: null,
    goalId,
    order: 0,
    status,
    doneAt: status === "done" ? ISO : null,
    deletedAt: status === "deleted" ? ISO : null,
    lastTouchedAt: ISO,
    trimAsked: false,
    sourceMessageId: null,
    createdAt: ISO,
  };
}

function makeMaterial(id: string, goalId: string | null, todoId: string | null): Material {
  return {
    id,
    userId: "me",
    todoId,
    goalId,
    type: "list",
    title: "清单",
    content: { type: "list", items: [] },
    sources: [],
    updatedAt: ISO,
    createdAt: ISO,
  };
}

describe("goals", () => {
  it("AC-1: goalStats 用创建日到结束日的间隔，同一天至少 1 天，只数已完成待办，并计入目标自己和待办上的资料", () => {
    const goal = makeGoal({ endedAt: LATER, status: "achieved" });
    const open = makeTodo("t_aaaaaaaaaaaa", goal.id, "open");
    const done = makeTodo("t_bbbbbbbbbbbb", goal.id, "done");
    const other = makeTodo("t_cccccccccccc", "g_bbbbbbbbbbbb", "done");
    const todos = [open, done, other];
    const materials = [
      makeMaterial("m_aaaaaaaaaaaa", goal.id, null),
      makeMaterial("m_bbbbbbbbbbbb", null, open.id),
      makeMaterial("m_cccccccccccc", null, done.id),
      makeMaterial("m_dddddddddddd", null, other.id),
      makeMaterial("m_eeeeeeeeeeee", "g_bbbbbbbbbbbb", null),
    ];
    expect(goalStats(goal, todos, materials, "2026-12-01")).toEqual({ days: 22, doneTodos: 1, materials: 3 });

    const sameDay = makeGoal({
      createdAt: "2026-12-01T01:00:00.000Z",
      endedAt: "2026-12-01T23:00:00.000Z",
      status: "achieved",
    });
    expect(goalStats(sameDay, [], [], "2026-12-31").days).toBe(1);

    const ongoing = makeGoal();
    expect(goalStats(ongoing, todos, materials, "2026-12-11").days).toBe(10);
  });

  it("AC-2: parseContextLines 跳过空行，按第一个冒号拆开，没有冒号时标签为情况，并按行返回超限原因", () => {
    const parsed = parseContextLines("方向：A\n\n城市:B\n随便写");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.items.map((item) => item.label)).toEqual(["方向", "城市", "情况"]);
    expect(parsed.items.map((item) => item.text)).toEqual(["A", "B", "随便写"]);

    const six = parseContextLines(`一二三四五六：${"内".repeat(60)}`);
    expect(six.ok).toBe(true);

    const label = parseContextLines("好：行\n一二三四五六七：内容");
    expect(label).toEqual({ ok: false, line: 2, reason: "标签最多 6 个字" });
    const empty = parseContextLines("好：行\n\n题：");
    expect(empty).toEqual({ ok: false, line: 3, reason: "内容不能为空" });
    const long = parseContextLines(`题：${"内".repeat(61)}`);
    expect(long).toEqual({ ok: false, line: 1, reason: "内容最多 60 个字" });
    const many = parseContextLines(Array.from({ length: 21 }, () => "题：好").join("\n"));
    expect(many).toEqual({ ok: false, line: 21, reason: "最多 20 条" });
  });

  it("AC-3: editGoal 保留未改情况的 id、来源和 updatedAt，改过或重复的一行使用新 id", () => {
    const now = new Date("2026-12-02T00:00:00.000Z");
    const later = new Date("2026-12-05T08:00:00.000Z");
    const created = createGoal(
      { version: 1, items: [] },
      {
        userId: "me",
        title: "拿到 offer",
        deadline: "2026-12-31",
        sourceMessageId: "c_bbbbbbbbbbbb",
        context: [
          { label: "方向", text: "企业代理", sourceMessageId: "c_aaaaaaaaaaaa" },
          { label: "城市", text: "上海", sourceMessageId: null },
        ],
      },
      now,
      () => 0.21,
    );
    const [first, second] = created.goal.context;
    if (first === undefined || second === undefined) throw new Error("缺少情况");
    const titled = editGoal(created.file, created.goal.id, { title: "新标题" }, later, () => 0.5);
    expect(titled.items[0]?.title).toBe("新标题");
    expect(titled.items[0]?.context.map((item) => item.id)).toEqual([first.id, second.id]);
    expect(titled.items[0]?.context[0]?.updatedAt).toBe(first.updatedAt);

    const edited = editGoal(
      created.file,
      created.goal.id,
      {
        context: [
          { label: "方向", text: "企业代理" },
          { label: "城市", text: "杭州" },
          { label: "方向", text: "企业代理" },
        ],
      },
      later,
      () => 0.83,
    );
    const items = edited.items[0]?.context ?? [];
    expect(items[0]).toMatchObject({
      id: first.id,
      label: "方向",
      text: "企业代理",
      sourceMessageId: "c_aaaaaaaaaaaa",
      updatedAt: first.updatedAt,
    });
    expect(items[1]).toMatchObject({ text: "杭州", sourceMessageId: null, updatedAt: later.toISOString() });
    expect(items[1]?.id).not.toBe(second.id);
    expect(items[1]?.id).not.toBe(first.id);
    expect(items[2]).toMatchObject({ label: "方向", text: "企业代理", sourceMessageId: null, updatedAt: later.toISOString() });
    expect(items[2]?.id).not.toBe(first.id);
    expect(new Set(items.map((item) => item.id)).size).toBe(3);
  });

  it("AC-9: 已结束或不存在的目标不能编辑、达成、放弃或改期限，文件保持原样", () => {
    const now = new Date(ISO);
    const later = new Date(LATER);
    const created = createGoal(
      { version: 1, items: [] },
      {
        userId: "me",
        title: "拿到 offer",
        deadline: "2026-12-31",
        sourceMessageId: null,
        context: [],
      },
      now,
      () => 0.3,
    );
    const closed = achieveGoal(created.file, created.goal.id, now);
    const snapshot = structuredClone(closed);
    const id = created.goal.id;
    expect(() => editGoal(closed, id, { title: "改掉" }, later)).toThrow(GoalTransitionError);
    expect(() => achieveGoal(closed, id, later)).toThrow(GoalTransitionError);
    expect(() => abandonGoal(closed, id, later)).toThrow(GoalTransitionError);
    expect(() => setGoalDeadline(closed, id, "2026-12-20", later)).toThrow(GoalTransitionError);
    expect(() => editGoal(closed, "g_missing00000", { title: "改掉" }, later)).toThrow(GoalTransitionError);
    expect(closed).toEqual(snapshot);
  });

  it("AC-13: 演示数据里的进行中目标和已达成目标都通过 schema", () => {
    const parsed = goalsFileSchema.safeParse(JSON.parse(readFileSync("demo/p05-data/goals.json", "utf8")));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const [active, ended] = parsed.data.items;
    expect(active?.title).toBe("拿到 AI 产品经理 offer");
    expect(active?.context.map((item) => `${item.label}：${item.text}`)).toEqual([
      "方向：AI 产品经理，偏企业代理和模型平台",
      "城市：上海、杭州，或远程",
    ]);
    expect(ended?.title).toBe("完成 AI 产品经理作品集");
    expect(ended?.status).toBe("achieved");
    expect(ended?.endedAt?.startsWith("2026-12-08")).toBe(true);
  });
});
