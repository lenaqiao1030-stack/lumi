import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { enqueue } from "../../src/pa/inbox.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import {
  createScanner,
  duePoints,
  remindSource,
  repeatSource,
  type DuePoint,
  type TimerData,
} from "../../src/pa/timers.js";
import { defaultSettings, eventsFileSchema, timerDedupeKey, todoSchema, type Todo } from "../../src/schemas/index.js";
import { createMemoryStore } from "../../src/store/index.js";

const ISO = "2026-12-01T00:00:00.000Z";

function at(year: number, month: number, day: number, hour: number, minute: number, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
}

function iso(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

function once(id: string, fields: Partial<Todo>): Todo {
  return todoSchema.parse({
    id,
    userId: "me",
    title: "待办",
    kind: "once",
    date: "2026-12-16",
    time: "10:00",
    remind: "same_day_0800",
    repeat: null,
    repeatLog: null,
    goalId: null,
    order: 1,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: ISO,
    trimAsked: false,
    sourceMessageId: null,
    createdAt: ISO,
    ...fields,
  });
}

function repeat(id: string): Todo {
  return todoSchema.parse({
    id,
    userId: "me",
    title: "起来活动、喝水",
    kind: "repeat",
    date: null,
    time: null,
    remind: "none",
    repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" },
    repeatLog: null,
    goalId: null,
    order: 1,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: ISO,
    trimAsked: false,
    sourceMessageId: null,
    createdAt: ISO,
  });
}

function dataOf(todos: Todo[]): TimerData {
  return { todos, goals: [], watches: [], settings: defaultSettings() };
}

function kindsAt(points: DuePoint[]): string[] {
  return points.map((point) => point.scheduledFor);
}

describe("pa timers", () => {
  it("AC-1: same_day_0800 只在 08:00 落入窗口;hour_before 与 prev_day_2000 的计划时间正确;只有日期的 hour_before 为当天 08:00", () => {
    const sameDay = once("t_ac1once00001", { title: "Northwind 面试", remind: "same_day_0800" });
    const hour = once("t_ac1hour00001", { remind: "hour_before", time: "10:00" });
    const prev = once("t_ac1prev00001", { remind: "prev_day_2000" });
    const bare = once("t_ac1bare00001", { remind: "hour_before", time: null });
    const none = once("t_ac1none00001", { remind: "none" });
    const morning = duePoints([remindSource], dataOf([sameDay, none]), at(2026, 12, 16, 7, 59), at(2026, 12, 16, 8, 0), DEFAULT_RULES);
    expect(morning).toEqual([{ kind: "remind", targetId: "t_ac1once00001", scheduledFor: iso(2026, 12, 16, 8, 0) }]);
    const later = duePoints([remindSource], dataOf([sameDay]), at(2026, 12, 16, 8, 0), at(2026, 12, 16, 9, 0), DEFAULT_RULES);
    expect(later).toEqual([]);
    const hourPoint = duePoints([remindSource], dataOf([hour]), at(2026, 12, 16, 8, 59), at(2026, 12, 16, 9, 0), DEFAULT_RULES);
    expect(hourPoint).toEqual([{ kind: "remind", targetId: "t_ac1hour00001", scheduledFor: iso(2026, 12, 16, 9, 0) }]);
    const prevPoint = duePoints([remindSource], dataOf([prev]), at(2026, 12, 15, 19, 59), at(2026, 12, 15, 20, 0), DEFAULT_RULES);
    expect(prevPoint).toEqual([{ kind: "remind", targetId: "t_ac1prev00001", scheduledFor: iso(2026, 12, 15, 20, 0) }]);
    const barePoint = duePoints([remindSource], dataOf([bare]), at(2026, 12, 16, 7, 59), at(2026, 12, 16, 8, 0), DEFAULT_RULES);
    expect(barePoint).toEqual([{ kind: "remind", targetId: "t_ac1bare00001", scheduledFor: iso(2026, 12, 16, 8, 0) }]);

    const same = iso(2026, 12, 16, 8, 0);
    const tied = duePoints(
      [
        { kind: "repeat", due: () => [{ kind: "repeat", targetId: "t_ac1hour00001", scheduledFor: same }] },
        { kind: "remind", due: () => [{ kind: "remind", targetId: "t_ac1once00001", scheduledFor: same }] },
      ],
      dataOf([]),
      0,
      at(2026, 12, 16, 9, 0),
      DEFAULT_RULES,
    );
    expect(tied.map((point) => point.kind)).toEqual(["remind", "repeat"]);
  });

  it("AC-2: 工作日 09:00–12:00 有四个到点,周六为空;100 条待办的一次扫描在 100 毫秒内", () => {
    const todo = repeat("t_ac2repeat001");
    const monday = duePoints([repeatSource], dataOf([todo]), at(2026, 12, 14, 8, 0), at(2026, 12, 14, 12, 0), DEFAULT_RULES);
    expect(kindsAt(monday)).toEqual([9, 10, 11, 12].map((hour) => iso(2026, 12, 14, hour, 0)));
    const saturday = duePoints([repeatSource], dataOf([todo]), at(2026, 12, 12, 0, 0), at(2026, 12, 12, 23, 59), DEFAULT_RULES);
    expect(saturday).toEqual([]);

    const many = Array.from({ length: 100 }, (_, index) => repeat("t_" + index.toString(36).padStart(12, "a")));
    const cursor = { ms: at(2026, 12, 14, 8, 0) };
    let now = at(2026, 12, 14, 12, 0);
    const scanner = createScanner({
      sources: [repeatSource],
      readData: () => dataOf(many),
      rules: DEFAULT_RULES,
      nowMs: () => now,
      enqueue: () => {},
      kick: () => {},
      cursor,
      schedule: () => ({ stop() {} }),
    });
    const started = Date.now();
    scanner.scanOnce();
    expect(Date.now() - started).toBeLessThan(100);
    now = at(2026, 12, 14, 8, 0);
  });

  it("AC-3: 扫描器启动时间为 10:00:30、扫描间隔 30 秒,10:00 的到点不入队;10:01:00 的到点在 10:01:00 那次扫描入队", () => {
    let now = at(2026, 12, 16, 10, 0, 30);
    const queued: DuePoint[] = [];
    const cursor = { ms: null as number | null };
    const todos = [
      once("t_ac3ten000001", { time: "11:00", remind: "hour_before" }),
      once("t_ac3one000001", { time: "11:01", remind: "hour_before" }),
    ];
    const scanner = createScanner({
      sources: [remindSource],
      readData: () => dataOf(todos),
      rules: DEFAULT_RULES,
      nowMs: () => now,
      enqueue: (point) => {
        queued.push(point);
      },
      kick: () => {},
      cursor,
      schedule: () => ({ stop() {} }),
    });
    scanner.start();
    scanner.scanOnce();
    expect(queued).toEqual([]);
    now = at(2026, 12, 16, 10, 1, 0);
    scanner.scanOnce();
    scanner.stop();
    expect(queued).toEqual([{ kind: "remind", targetId: "t_ac3one000001", scheduledFor: iso(2026, 12, 16, 10, 1) }]);
  });

  it("AC-4: 卡住 10 分钟后,早于 now−60 秒的到点被丢弃,其余入队", () => {
    const now = at(2026, 12, 16, 10, 10, 0);
    const queued: string[] = [];
    const cursor = { ms: at(2026, 12, 16, 10, 0, 0) };
    const todos = [
      once("t_ac4old000001", { time: "11:05", remind: "hour_before" }),
      once("t_ac4edge00001", { time: "11:09", remind: "hour_before" }),
      once("t_ac4new000001", { time: "11:10", remind: "hour_before" }),
    ];
    const scanner = createScanner({
      sources: [remindSource],
      readData: () => dataOf(todos),
      rules: DEFAULT_RULES,
      nowMs: () => now,
      enqueue: (point) => {
        queued.push(point.targetId ?? "");
      },
      kick: () => {},
      cursor,
      schedule: () => ({ stop() {} }),
    });
    scanner.scanOnce();
    expect(queued).toEqual(["t_ac4edge00001", "t_ac4new000001"]);
  });

  it("AC-5: 同一个到点被两次扫描到时,收件箱只有一条 timer_due", () => {
    const store = createMemoryStore();
    let now = at(2026, 12, 16, 10, 1, 0);
    const cursor = { ms: at(2026, 12, 16, 10, 0, 30) };
    const pointTodo = once("t_ac5due000001", { time: "11:01", remind: "hour_before" });
    const scanner = createScanner({
      sources: [remindSource],
      readData: () => dataOf([pointTodo]),
      rules: DEFAULT_RULES,
      nowMs: () => now,
      enqueue(point) {
        const file = store.read("events", eventsFileSchema, { version: 1, items: [] });
        const next = enqueue(
          file,
          {
            userId: "me",
            type: "timer_due",
            payload: point,
            dedupeKey: timerDedupeKey(point.kind, point.targetId, point.scheduledFor),
          },
          new Date(now),
          () => 0.2,
        );
        if (next.created) store.write("events", eventsFileSchema, next.file);
      },
      kick: () => {},
      cursor,
      schedule: () => ({ stop() {} }),
    });
    scanner.scanOnce();
    cursor.ms = at(2026, 12, 16, 10, 0, 30);
    now = at(2026, 12, 16, 10, 1, 0);
    scanner.scanOnce();
    const events = store.read("events", eventsFileSchema, { version: 1, items: [] });
    expect(events.items.filter((item) => item.type === "timer_due")).toHaveLength(1);
  });

  it("AC-15: src/pa/timers.ts 不引用模型、不发网络请求", () => {
    const text = readFileSync("src/pa/timers.ts", "utf8");
    const forbidden = [/process\.env/, /\bfetch\s*\(/, /from ["']node:https?["']/, /from ["']node:net["']/, /from ["'][^"']*model/];
    for (const pattern of forbidden) expect(text).not.toMatch(pattern);
  });
});
