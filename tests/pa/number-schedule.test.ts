import { describe, expect, it } from "vitest";
import { owedToday, type CatchUpData } from "../../src/pa/catch-up.js";
import { everyText, nextNumberDay, restUntil } from "../../src/pa/number-schedule.js";
import { DEFAULT_RULES, parseRules } from "../../src/pa/rules.js";
import { normalizeNextChecks } from "../../src/pa/watch-schedule.js";
import { defaultSettings, type Run, type Watch } from "../../src/schemas/index.js";
import { makeActiveWatch, makeFailedRun } from "../helpers/watch-check-harness.js";

const every = (numberEveryDays: number) => ({ ...DEFAULT_RULES.watch, numberEveryDays });
const at = (day: number, hour = 9, minute = 5): Date => new Date(2026, 11, day, hour, minute);
const gold = (more: Partial<Watch> = {}): Watch => makeActiveWatch({ query: "国际金价，下跌", until: null, number: { subject: "国际金价", told: false, from: [] }, ...more });
let count = 0;
const run = (when: Date, state: NonNullable<Run["number"]>["state"] | "failed"): Run => makeFailedRun("w_watch0000001", {
  id: `r_${String(++count).padStart(12, "0")}`, createdAt: when.toISOString(),
  ...(state === "failed" ? {} : { status: "ok" as const, outcome: "no_change" as const, number: { state, shown: null, say: "" } }),
});
const owed = (watch: Watch, runs: Run[], now: Date, days = 3): number =>
  owedToday({ watches: [watch], runs, jobs: [], todos: [], goals: [], materials: [], settings: defaultSettings() } satisfies CatchUpData, now, { ...DEFAULT_RULES, watch: every(days) }).length;

describe("P-70 几天查一次", () => {
  it("AC-13: 只认 0 到 7，默认 0 是不做；写成每天、每两天、每三天", () => {
    expect(DEFAULT_RULES.watch.numberEveryDays).toBe(0);
    expect(parseRules('{"watch":{"numberEveryDays":3}}')).toMatchObject({ invalidKeys: [], rules: { watch: { numberEveryDays: 3 } } });
    for (const bad of [-1, 8, 1.5, "3"]) expect(parseRules(JSON.stringify({ watch: { numberEveryDays: bad } })).invalidKeys).toEqual(["watch.numberEveryDays"]);
    expect([1, 2, 3, 4, 5, 6, 7].map(everyText)).toEqual(["每天", "每两天", "每三天", "每四天", "每五天", "每六天", "每七天"]);
  });

  it("AC-13: 从最近一次记到数的那天算，早查晚查都一样；没记到、没查成的不算数", () => {
    for (const state of ["base", "hit", "quiet", "moved"] as const) {
      expect([25, 26, 27].map((day) => owed(gold(), [run(at(24, 23), state)], at(day)))).toEqual([0, 0, 1]);
    }
    expect(owed(gold(), [run(at(24, 8), "base")], at(24))).toBe(0);
    expect(owed(gold(), [run(at(24), "base"), run(at(27), "none")], at(28))).toBe(1);
    expect(owed(gold(), [run(at(24), "base"), run(at(27), "failed")], at(28))).toBe(1);
    expect(owed(gold(), [run(at(24), "none")], at(25))).toBe(1);
  });

  it("AC-13: 填 1、别的追踪、换了盯的东西、已经到期的，都不歇", () => {
    const runs = [run(at(24), "base")];
    expect(owed(gold(), runs, at(25), 1)).toBe(1);
    expect(owed(makeActiveWatch({ until: null }), [{ ...run(at(24), "base"), number: undefined }], at(25))).toBe(1);
    expect(owed(gold({ query: "国际银价，下跌" }), runs, at(25))).toBe(1);
    expect(owed(gold({ query: "国际金价，跌 1% 才说" }), runs, at(25))).toBe(0);
    expect(owed(gold({ until: "2026-12-24" }), runs, at(25))).toBe(1);
  });

  it("AC-13: 重排下次时间时不会拉回明天；改回每天就拉回来", () => {
    const rest = at(27, 9, 0).toISOString();
    const runs = [run(at(24), "base")];
    const roll = (watch: Watch, days: number) => normalizeNextChecks({
      watches: [watch], userId: "me", now: at(24, 10), cursorMs: at(24, 10).getTime(), checkAt: "09:00",
      restUntil: (item) => restUntil(item, runs, every(days), at(24, 10)),
    });
    expect(roll(gold({ nextCheckAt: rest }), 3)).toEqual([]);
    expect(roll(gold({ nextCheckAt: at(25, 9, 0).toISOString() }), 3)).toEqual([{ id: "w_watch0000001", nextCheckAt: rest }]);
    expect(roll(gold({ nextCheckAt: rest }), 1)).toEqual([{ id: "w_watch0000001", nextCheckAt: at(25, 9, 0).toISOString() }]);
  });

  it("AC-13: 下次哪天查；到期在那以前就直说；没查成的一会儿就重试，不写", () => {
    const next = (runs: Run[], now: Date, more: Partial<Watch> = {}, days = 3) => nextNumberDay(gold(more), runs, every(days), now);
    expect(next([run(at(24), "base")], at(25))).toEqual({ day: "2026-12-27", ends: false });
    expect(next([run(at(24), "base")], at(27, 8))).toEqual({ day: "2026-12-27", ends: false });
    expect(next([run(at(27), "none")], at(27, 12))).toEqual({ day: "2026-12-28", ends: false });
    expect(next([run(at(24), "base")], at(25), { until: "2026-12-26" })).toEqual({ day: "2026-12-26", ends: true });
    expect(next([], at(24))).toBeNull();
    expect(next([run(at(27), "failed")], at(27, 12))).toBeNull();
    expect(next([run(at(24), "base")], at(25), {}, 1)).toBeNull();
  });
});
