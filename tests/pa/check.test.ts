import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildCheckInput,
  failedRetryNextCheckAt,
  materializeCheckRun,
  planCheckAttempt,
} from "../../src/pa/check.js";
import type { CheckOutput } from "../../src/assistant/check.js";
import { makeActiveWatch, makeFailedRun, makeLinkedTodo, USER } from "../helpers/watch-check-harness.js";

describe("pa check", () => {
  it("AC-23: src/pa/check.ts 不引入模型、网络和环境变量", () => {
    const text = readFileSync("src/pa/check.ts", "utf8");
    const forbidden = [
      /process\.env/,
      /\bfetch\s*\(/,
      /from ["']node:https?["']/,
      /from ["'][^"']*\/model(?:\/|["'])/,
      /from ["'][^"']*\/assistant\/harness\/(?:call|researcher|pipeline)/,
    ];
    for (const pattern of forbidden) {
      expect(text).not.toMatch(pattern);
    }
  });

  it("AC-3: buildCheckInput 带上关联待办标题和日期;无关联时 target 为 null", () => {
    const todo = makeLinkedTodo();
    const watch = makeActiveWatch({ todoId: todo.id, goalId: null });
    const withTodo = buildCheckInput(watch, [todo], [], "2026-12-16", false);
    expect(withTodo.target).toEqual({
      kind: "todo",
      title: "Northwind 面试",
      date: "2026-12-20",
      time: "10:00",
    });
    const alone = buildCheckInput(makeActiveWatch(), [], [], "2026-12-16", false);
    expect(alone.target).toBeNull();
    expect(alone.query).toBe(watch.query);
    expect(alone.today).toBe("2026-12-16");
  });

  it("AC-14: planCheckAttempt 在上一条 failed 且 retryOf 为 null 时为第 2 次", () => {
    expect(planCheckAttempt(undefined)).toEqual({ attempt: 1, retryOf: null });
    expect(planCheckAttempt(makeFailedRun("w_watch0000001"))).toEqual({
      attempt: 2,
      retryOf: "r_failed000001",
    });
    expect(
      planCheckAttempt(
        makeFailedRun("w_watch0000001", { id: "r_retrychild01", retryOf: "r_failed000001" }),
      ),
    ).toEqual({ attempt: 1, retryOf: null });
  });

  it("AC-13: failedRetryNextCheckAt 取现在加重试分钟与原计划更早者", () => {
    const now = new Date(2026, 11, 16, 9, 10, 0);
    const scheduledNext = new Date(2026, 11, 17, 9, 0, 0).toISOString();
    const retryAt = failedRetryNextCheckAt(now, scheduledNext, 60);
    expect(retryAt).toBe(new Date(2026, 11, 16, 10, 10, 0).toISOString());
    const laterRetry = failedRetryNextCheckAt(
      new Date(2026, 11, 16, 8, 0, 0),
      new Date(2026, 11, 16, 7, 0, 0).toISOString(),
      60,
    );
    expect(laterRetry).toBe(new Date(2026, 11, 16, 7, 0, 0).toISOString());
  });

  it("AC-11: materializeCheckRun 成功时写出 ok Run 字段", () => {
    const output: CheckOutput = {
      outcome: "relevant",
      timeChange: { date: "2026-12-18", time: "10:00" },
      body: "改期了[s1]",
    };
    const run = materializeCheckRun({
      userId: USER,
      watchId: "w_watch0000001",
      jobId: "j_checkmat0001",
      scheduledFor: "2026-12-16T01:00:00.000Z",
      ok: true,
      output,
      sources: [{ id: "s1", title: "来源", url: "https://example.com/a" }],
      retryOf: null,
      createdAt: "2026-12-16T01:05:00.000Z",
      runId: "r_materialize01",
    });
    expect(run.status).toBe("ok");
    expect(run.outcome).toBe("relevant");
    expect(run.timeChange).toEqual({ date: "2026-12-18", time: "10:00" });
    expect(run.body).toBe("改期了[s1]");
    expect(run.scheduledFor).toBe("2026-12-16T01:00:00.000Z");
    expect(run.sources).toHaveLength(1);
  });

  it("AC-12: materializeCheckRun 成功但 no_change 时 body 为 null", () => {
    const run = materializeCheckRun({
      userId: USER,
      watchId: "w_watch0000001",
      jobId: "j_checkmat0002",
      scheduledFor: "2026-12-16T01:00:00.000Z",
      ok: true,
      output: { outcome: "no_change", timeChange: null, body: null },
      sources: [],
      retryOf: null,
      createdAt: "2026-12-16T01:05:00.000Z",
      runId: "r_materialize02",
    });
    expect(run.body).toBeNull();
    expect(run.outcome).toBe("no_change");
  });

  it("AC-15: materializeCheckRun 输出不合格按 failed 写 Run", () => {
    const run = materializeCheckRun({
      userId: USER,
      watchId: "w_watch0000001",
      jobId: "j_checkmat0003",
      scheduledFor: "2026-12-16T01:00:00.000Z",
      ok: false,
      output: null,
      sources: [],
      retryOf: null,
      createdAt: "2026-12-16T01:05:00.000Z",
      runId: "r_materialize03",
    });
    expect(run.status).toBe("failed");
    expect(run.outcome).toBeNull();
    expect(run.body).toBeNull();
    expect(run.sources).toEqual([]);
  });
});