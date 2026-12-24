import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eventsFileSchema, todosFileSchema, type EventsFile, type Todo, type TodosFile } from "../../src/schemas/index.js";
import { onceADay } from "../../src/pa/repeat.js";
import { createFileStore, createMemoryStore } from "../../src/store/index.js";
import { makeTodo } from "../helpers/chat-harness.js";

/** 旧版本认识的写法。读到别的，旧版本整页打不开 */
const OLD_REMINDS = ["same_day_0800", "hour_before", "prev_day_2000", "none"];
const OLD_DAYS = ["weekdays", "everyday", "weekends"];
const EMPTY = { version: 1 as const, items: [] };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "lumi-p69-"));
  dirs.push(dir);
  return dir;
}

function repeating(id: string, days: number[]): Todo {
  return makeTodo({ id, kind: "repeat", date: null, time: null, repeat: onceADay(days, "19:30") });
}

const todos: TodosFile = {
  version: 1,
  items: [
    makeTodo({ id: "t_attime000001", remind: "at_time" }),
    makeTodo({ id: "t_before100001", remind: "before_10" }),
    makeTodo({ id: "t_oldvalue0001", remind: "prev_day_2000" }),
    makeTodo({ id: "t_future000001", remind: "before_45" }),
    repeating("t_tuethu000001", [2, 4]),
    repeating("t_satonly00001", [6]),
    repeating("t_monsat000001", [1, 6]),
  ],
};

const raw = (dir: string, name: string): { items: Record<string, unknown>[] } => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as { items: Record<string, unknown>[] };

describe("P-69 旧数据和退回旧版本", () => {
  it("AC-8: 原文件里只有旧版本认识的写法，新版本读回来一点不差", () => {
    const dir = folder();
    const store = createFileStore(dir);
    store.write("todos", todosFileSchema, todos);
    const items = raw(dir, "todos").items;
    expect(items.map((item) => item.remind).every((value) => OLD_REMINDS.includes(String(value)))).toBe(true);
    expect(items.map((item) => (item.repeat as { days?: unknown } | null)?.days).filter((days) => days !== undefined)).toEqual(["weekdays", "weekends", "everyday"]);
    expect(items.flatMap((item) => (item.repeat === null ? [] : [(item.repeat as { days: string }).days])).every((days) => OLD_DAYS.includes(days))).toBe(true);
    expect(store.read("todos", todosFileSchema, EMPTY)).toEqual(todos);
    const memory = createMemoryStore();
    memory.write("todos", todosFileSchema, todos);
    expect(memory.read("todos", todosFileSchema, EMPTY)).toEqual(todos);
  });

  it("AC-8: 退回旧版本时改过的，以改过的为准", () => {
    const dir = folder();
    const store = createFileStore(dir);
    store.write("todos", todosFileSchema, todos);
    const file = raw(dir, "todos");
    writeFileSync(join(dir, "todos.json"), JSON.stringify({ ...file, items: file.items.map((item, index) => (index === 0 ? { ...item, remind: "none" } : item)) }));
    const back = store.read("todos", todosFileSchema, EMPTY).items;
    expect(back[0]?.remind).toBe("none");
    expect(back[1]?.remind).toBe("before_10");
  });

  it("AC-8: 只有旧写法时不多写文件；另存的那份坏了，待办照常能看", () => {
    const dir = folder();
    const store = createFileStore(dir);
    store.write("todos", todosFileSchema, { version: 1, items: [makeTodo()] });
    expect(existsSync(join(dir, "todo_extras.json"))).toBe(false);
    store.write("todos", todosFileSchema, todos);
    writeFileSync(join(dir, "todo_extras.json"), "{坏了");
    expect(store.read("todos", todosFileSchema, EMPTY).items[0]?.remind).toBe("hour_before");
  });

  it("AC-8: 编辑待办的事件也一样", () => {
    const dir = folder();
    const store = createFileStore(dir);
    const file = {
      version: 1,
      items: [{
        id: "e_edit00000001",
        userId: "me",
        type: "todo_edit",
        payload: { todoId: "t_attime000001", fields: { remind: "at_time" } },
        createdAt: "2026-12-12T00:30:00.000Z",
        status: "pending",
        dedupeKey: null,
        processedAt: null,
      }],
    } as unknown as EventsFile;
    const shaped = eventsFileSchema.safeParse(file);
    if (!shaped.success) throw new Error(shaped.error.message);
    store.write("events", eventsFileSchema, shaped.data);
    expect(raw(dir, "events").items[0]).toMatchObject({ payload: { fields: { remind: "hour_before" } } });
    expect(store.read("events", eventsFileSchema, EMPTY)).toEqual(shaped.data);
  });
});
