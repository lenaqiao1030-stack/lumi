import { describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { briefSource, duePoints, type TimerData } from "../../src/pa/timers.js";
import { defaultSettings, todoSchema, type Material, type Todo, type Watch } from "../../src/schemas/index.js";
import { briefMaterial, briefTodo, briefWatch } from "../helpers/brief-harness.js";
import { makeActiveWatch } from "../helpers/watch-check-harness.js";

function at(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function iso(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

function timerData(todos: Todo[], watches: Watch[], materials: Material[] = []): TimerData & { materials: Material[] } {
  return { todos, goals: [], watches, settings: defaultSettings(), materials };
}

describe("pa timers brief", () => {
  it("AC-5: briefSource 在 12月14、15、16 日 09:00 各产生一次;12月13日与 12月17日不产生", () => {
    const todo = briefTodo();
    const watch = briefWatch(todo.id);
    const data = timerData([todo], [watch]);
    const points = [
      ...duePoints([briefSource], data, at(2026, 12, 14, 8, 0), at(2026, 12, 14, 10, 0), DEFAULT_RULES),
      ...duePoints([briefSource], data, at(2026, 12, 15, 8, 0), at(2026, 12, 15, 10, 0), DEFAULT_RULES),
      ...duePoints([briefSource], data, at(2026, 12, 16, 8, 0), at(2026, 12, 16, 10, 0), DEFAULT_RULES),
    ];
    expect(points).toEqual([
      { kind: "brief", targetId: todo.id, scheduledFor: iso(2026, 12, 14, 9, 0) },
      { kind: "brief", targetId: todo.id, scheduledFor: iso(2026, 12, 15, 9, 0) },
      { kind: "brief", targetId: todo.id, scheduledFor: iso(2026, 12, 16, 9, 0) },
    ]);
    const before = duePoints([briefSource], data, at(2026, 12, 13, 8, 0), at(2026, 12, 13, 10, 0), DEFAULT_RULES);
    const after = duePoints([briefSource], data, at(2026, 12, 17, 8, 0), at(2026, 12, 17, 10, 0), DEFAULT_RULES);
    expect(before).toEqual([]);
    expect(after).toEqual([]);
  });

  it("AC-6: 没有日期、重复待办、已完成、没有 active 追踪、已有速览的待办都不产生到点", () => {
    const base = briefTodo();
    const watch = briefWatch(base.id);
    const material = briefMaterial(base.id);
    const cases: { todo: Todo; watches: Watch[]; materials?: Material[] }[] = [
      { todo: { ...base, id: "t_nodate00001", date: null, time: null }, watches: [briefWatch("t_nodate00001")] },
      {
        todo: todoSchema.parse({
          ...base,
          id: "t_repeat000001",
          kind: "repeat",
          date: null,
          time: null,
          remind: "none",
          repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" },
          repeatLog: null,
        }),
        watches: [briefWatch("t_repeat000001")],
      },
      {
        todo: { ...base, id: "t_done00000001", status: "done", doneAt: iso(2026, 12, 14, 8, 0) },
        watches: [briefWatch("t_done00000001")],
      },
      { todo: base, watches: [] },
      { todo: { ...base, id: "t_nowatch00001" }, watches: [makeActiveWatch({ id: "w_other0000001", todoId: null })] },
      { todo: base, watches: [watch], materials: [material] },
    ];
    for (const item of cases) {
      const data = timerData([item.todo], item.watches, item.materials ?? []);
      const points = duePoints([briefSource], data, at(2026, 12, 14, 8, 0), at(2026, 12, 14, 10, 0), DEFAULT_RULES);
      expect(points).toEqual([]);
    }
  });
});