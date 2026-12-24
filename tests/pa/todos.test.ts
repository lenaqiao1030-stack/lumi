import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTodo, moveTodo, timeLabel } from "../../src/pa/todos.js";
import { goalsFileSchema, todoSchema, todosFileSchema, type Todo, type TodosFile } from "../../src/schemas/index.js";

const NOW = new Date("2026-12-14T01:00:00.000Z");
const ISO = "2026-12-01T01:00:00.000Z";

function once(id: string, order: number, status: Todo["status"] = "open"): Todo {
  return todoSchema.parse({
    id,
    userId: "me",
    title: `待办${order}`,
    kind: "once",
    date: "2026-12-16",
    time: "10:00",
    remind: "none",
    repeat: null,
    repeatLog: null,
    goalId: null,
    order,
    status,
    doneAt: status === "done" ? ISO : null,
    deletedAt: status === "deleted" ? ISO : null,
    lastTouchedAt: ISO,
    trimAsked: false,
    sourceMessageId: null,
    createdAt: ISO,
  });
}

function fileOf(items: Todo[]): TodosFile {
  return { version: 1, items };
}

function label(date: string | null, time: string | null, kind: Todo["kind"] = "once") {
  const todo = todoSchema.parse({
    ...once("t_aaaaaaaaaaaa", 0),
    kind,
    date,
    time,
    remind: kind === "repeat" ? "none" : "none",
    repeat: kind === "repeat" ? { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" } : null,
  });
  return timeLabel(todo, "2026-12-14", "09:00");
}

describe("todos", () => {
  it("AC-1: timeLabel 覆盖今天、明天、周内、更远、过期、无日期和重复", () => {
    expect(label("2026-12-14", "10:00")).toEqual({ text: "今天 10:00", tone: "soon" });
    expect(label("2026-12-15", null)).toEqual({ text: "明天", tone: "soon" });
    expect(label("2026-12-16", "09:00")).toEqual({ text: "12月16日 周三 09:00", tone: "plain" });
    expect(label("2026-12-28", "08:00")).toEqual({ text: "12月28日 周一 08:00", tone: "plain" });
    expect(label("2026-12-12", "10:00")).toEqual({ text: "已过期 2 天", tone: "overdue" });
    expect(label(null, null)).toBeNull();
    expect(label(null, null, "repeat")).toBeNull();
  });

  it("AC-4: createTodo 的 order 为未删除待办的最大值加 1;moveTodo 把第 3 条移到第 0 位后 open 顺序为 0..n-1", () => {
    const seeded = fileOf([
      once("t_aaaaaaaaaaaa", 0),
      once("t_bbbbbbbbbbbb", 4, "done"),
      once("t_cccccccccccc", 9, "deleted"),
    ]);
    const created = createTodo(seeded, {
      userId: "me",
      title: "新的待办",
      kind: "once",
      date: "2026-12-20",
      time: null,
      remind: "none",
      repeat: null,
      goalId: null,
      sourceMessageId: null,
    }, NOW, () => 0.2);
    expect(created.todo.order).toBe(5);
    expect(created.todo.status).toBe("open");
    expect(todoSchema.safeParse(created.todo).success).toBe(true);

    const open = [
      once("t_aaaaaaaaaaaa", 0),
      once("t_bbbbbbbbbbbb", 1),
      once("t_cccccccccccc", 2),
    ];
    const kept = once("t_dddddddddddd", 9, "done");
    const moved = moveTodo(fileOf([...open, kept]), "t_cccccccccccc", 0, NOW);
    const ranked = moved.items.filter((todo) => todo.status === "open").sort((left, right) => left.order - right.order);
    expect(ranked.map((todo) => todo.id)).toEqual(["t_cccccccccccc", "t_aaaaaaaaaaaa", "t_bbbbbbbbbbbb"]);
    expect(ranked.map((todo) => todo.order)).toEqual([0, 1, 2]);
    expect(moved.items.find((todo) => todo.id === "t_dddddddddddd")?.order).toBe(9);
  });

  it("AC-17: demo/p05-data 的目标和待办通过 schema 校验", () => {
    const goals = goalsFileSchema.safeParse(JSON.parse(readFileSync("demo/p05-data/goals.json", "utf8")));
    const todos = todosFileSchema.safeParse(JSON.parse(readFileSync("demo/p05-data/todos.json", "utf8")));
    expect(goals.success).toBe(true);
    expect(todos.success).toBe(true);
    if (goals.success) expect(goals.data.items[0]?.title).toBe("拿到 AI 产品经理 offer");
    if (todos.success) expect(todos.data.items).toHaveLength(5);
  });
});
