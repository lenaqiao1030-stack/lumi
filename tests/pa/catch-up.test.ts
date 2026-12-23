import { describe, expect, it } from "vitest";
import { owedToday, type CatchUpData } from "../../src/pa/catch-up.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { defaultSettings, type Job, type Run } from "../../src/schemas/index.js";
import { makeActiveWatch, makeFailedRun, makeLinkedTodo, makeRunningCheckJob } from "../helpers/watch-check-harness.js";

const at = (day: number, hour: number, minute = 0): Date => new Date(2026, 11, day, hour, minute);
const watch = makeActiveWatch({ createdAt: at(1, 10).toISOString() });
const todo = { ...makeLinkedTodo(), title: "去开发者大会", date: "2026-12-23" };
const base: CatchUpData = { watches: [watch], todos: [], runs: [], jobs: [], materials: [], goals: [], settings: defaultSettings() };
const run = (when: Date, overrides: Partial<Run> = {}): Run =>
  makeFailedRun(watch.id, { status: "ok", outcome: "no_change", createdAt: when.toISOString(), ...overrides });
const failed = (when: Date, retryOf: string | null = null): Run => run(when, { status: "failed", outcome: null, retryOf });
const owed = (data: Partial<CatchUpData>, now: Date): string[] => owedToday({ ...base, ...data }, now, DEFAULT_RULES).map((point) => point.kind);

describe("P-53 今天还欠什么", () => {
  it("AC-1: 过了 09:00 才算欠；今天查过就不再查；只补今天这一次", () => {
    expect(owed({ runs: [run(at(20, 9))] }, at(22, 8, 59))).toEqual([]);
    // 20 号查过，21 号整天没开：22 号只补一次
    expect(owed({ runs: [run(at(20, 9))] }, at(22, 9))).toEqual(["watch"]);
    expect(owed({ runs: [run(at(20, 9)), run(at(22, 9, 3))] }, at(22, 23))).toEqual([]);
    expect(owed({ watches: [{ ...watch, status: "ended", endReason: "stopped", endedAt: at(21, 10).toISOString() }] }, at(22, 10))).toEqual([]);
  });

  it("AC-1: 没查成的隔 60 分钟再试一次；重试也没成就等明天；反复中断最多开始 3 次", () => {
    expect(owed({ runs: [failed(at(22, 9, 1))] }, at(22, 9, 50))).toEqual([]);
    expect(owed({ runs: [failed(at(22, 9, 1))] }, at(22, 10, 1))).toEqual(["watch"]);
    expect(owed({ runs: [failed(at(22, 9, 1)), failed(at(22, 10, 1), "r_failed000001")] }, at(22, 20))).toEqual([]);
    const cut = (count: number): Job[] => Array.from({ length: count }, () => makeRunningCheckJob(watch.id, { startedAt: at(22, 9, 2).toISOString() }));
    expect(owed({ jobs: cut(2) }, at(22, 9, 10))).toEqual(["watch"]);
    expect(owed({ jobs: cut(3) }, at(22, 9, 10))).toEqual([]);
  });

  it("AC-1: 事前两天内还没有资料才备；今天备过不再备，没做成隔一会儿再试一次", () => {
    const linked = { watches: [{ ...watch, todoId: todo.id }], todos: [todo], runs: [run(at(22, 9, 1))] };
    const job = (status: Job["status"], ended: Date): Job =>
      makeRunningCheckJob(todo.id, { kind: "material", status, startedAt: at(22, 9, 2).toISOString(), endedAt: ended.toISOString() });
    expect(owed(linked, at(20, 23))).toEqual([]);
    expect(owed(linked, at(22, 9, 5))).toEqual(["brief"]);
    expect(owed({ ...linked, todos: [{ ...todo, createdAt: at(22, 9, 3).toISOString() }] }, at(22, 9, 5))).toEqual([]);
    expect(owed({ ...linked, jobs: [job("done", at(22, 9, 4))] }, at(22, 20))).toEqual([]);
    expect(owed({ ...linked, jobs: [job("failed", at(22, 9, 4))] }, at(22, 9, 10))).toEqual([]);
    expect(owed({ ...linked, jobs: [job("failed", at(22, 9, 4))] }, at(22, 9, 14))).toEqual(["brief"]);
    expect(owed({ ...linked, jobs: [job("failed", at(22, 9, 4)), job("failed", at(22, 9, 15))] }, at(22, 20))).toEqual([]);
  });
});
