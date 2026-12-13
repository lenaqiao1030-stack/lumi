import { describe, expect, it } from "vitest";
import { createScanner, duePoints, trimSource, type DuePoint, type TimerData } from "../../src/pa/timers.js";
import { DEFAULT_RULES, type Rules } from "../../src/pa/rules.js";
import { defaultSettings } from "../../src/schemas/index.js";

function at(year: number, month: number, day: number, hour: number, minute: number, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
}

function iso(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

function emptyData(): TimerData {
  return { todos: [], goals: [], watches: [], settings: defaultSettings() };
}

function rulesAt(checkAt: string): Rules {
  return { ...DEFAULT_RULES, watch: { ...DEFAULT_RULES.watch, checkAt } };
}

describe("trim timer source", () => {
  it("AC-12: trimSource 每天只在 checkAt 产生一次到点;演示快进跨两天产生两次", () => {
    const day = duePoints([trimSource], emptyData(), at(2026, 12, 16, 0, 0), at(2026, 12, 16, 23, 59), DEFAULT_RULES);
    expect(day).toEqual([{ kind: "trim", targetId: null, scheduledFor: iso(2026, 12, 16, 9, 0) }]);
    const after = duePoints([trimSource], emptyData(), at(2026, 12, 16, 9, 0), at(2026, 12, 16, 18, 0), DEFAULT_RULES);
    expect(after).toEqual([]);
    const custom = duePoints([trimSource], emptyData(), at(2026, 12, 16, 10, 0), at(2026, 12, 16, 11, 0), rulesAt("10:30"));
    expect(custom).toEqual([{ kind: "trim", targetId: null, scheduledFor: iso(2026, 12, 16, 10, 30) }]);

    const jumped: DuePoint[] = [];
    let from = at(2026, 12, 15, 12, 0);
    for (let step = 0; step < 2; step += 1) {
      const to = from + 86_400_000;
      jumped.push(...duePoints([trimSource], emptyData(), from, to, DEFAULT_RULES));
      from = to;
    }
    expect(jumped.map((point) => point.scheduledFor)).toEqual([iso(2026, 12, 16, 9, 0), iso(2026, 12, 17, 9, 0)]);

    const queued: DuePoint[] = [];
    const cursor = { ms: at(2026, 12, 16, 8, 0) };
    const scanner = createScanner({
      sources: [trimSource],
      readData: emptyData,
      rules: { ...DEFAULT_RULES, timers: { scanSeconds: 30 } },
      nowMs: () => at(2026, 12, 16, 10, 10),
      enqueue: (point) => {
        queued.push(point);
      },
      kick: () => {},
      cursor,
      schedule: () => ({ stop() {} }),
    });
    scanner.scanOnce();
    expect(queued).toEqual([]);
    cursor.ms = at(2026, 12, 16, 8, 59);
    const fresh: DuePoint[] = [];
    const again = createScanner({
      sources: [trimSource],
      readData: emptyData,
      rules: { ...DEFAULT_RULES, timers: { scanSeconds: 30 } },
      nowMs: () => at(2026, 12, 16, 9, 0, 20),
      enqueue: (point) => {
        fresh.push(point);
      },
      kick: () => {},
      cursor,
      schedule: () => ({ stop() {} }),
    });
    again.scanOnce();
    expect(fresh).toEqual([{ kind: "trim", targetId: null, scheduledFor: iso(2026, 12, 16, 9, 0) }]);
  });
});
