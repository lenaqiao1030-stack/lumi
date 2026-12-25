import { describe, expect, it } from "vitest";
import { endReasonText, latestLine, listWatchRecords } from "../../src/pa/watch-view.js";
import type { Run, Watch } from "../../src/schemas/index.js";

function run(overrides: Partial<Run> = {}): Run {
  const createdAt = overrides.createdAt ?? "2026-12-12T01:00:00.000Z";
  return {
    id: "r_runrunrun001",
    userId: "me",
    watchId: "w_watchwatch01",
    scheduledFor: createdAt,
    status: "ok",
    outcome: "relevant",
    timeChange: null,
    body: "有更新。",
    sources: [],
    retryOf: null,
    jobId: null,
    createdAt,
    ...overrides,
  };
}

describe("watch view", () => {
  it("AC-1: latestLine 覆盖四种结果，取 createdAt 最晚的一条，去掉 [sN] 并截到 40 字", () => {
    const now = new Date(2026, 11, 12, 15, 0, 0);
    const today = new Date(2026, 11, 12, 9, 0, 0).toISOString();
    expect(latestLine([], now)).toBe("还没查过");

    const failed = run({ status: "failed", outcome: null, body: "不该出现", createdAt: today });
    expect(latestLine([failed], now)).toBe("今天 09:00 没查成，晚点再查。");
    expect(latestLine([failed], now)).not.toContain("不该出现");

    const quiet = run({ outcome: "no_change", body: "不写正文", createdAt: today });
    expect(latestLine([quiet], now)).toBe("今天 09:00 查过：翻了一圈，暂时没有新消息。");

    const older = run({
      id: "r_olderolder01",
      outcome: "no_change",
      body: "旧的",
      createdAt: new Date(2026, 11, 12, 8, 0, 0).toISOString(),
    });
    const body = "看到[s1]新[s2]" + "甲".repeat(40);
    const newer = run({
      id: "r_newernewer01",
      outcome: "relevant",
      body,
      createdAt: today,
    });
    const stripped = body.replace(/\[s\d+\]/g, "");
    const head = Array.from(stripped).slice(0, 40).join("");
    const text = latestLine([older, newer], now);
    expect(Array.from(stripped).length).toBeGreaterThan(40);
    expect(text).toBe("今天 09:00 查过：" + head + "…");
    expect(text).not.toContain("[s1]");
    expect(text).not.toContain("[s2]");
    expect(text).not.toContain("旧的");
    expect(Array.from(text.slice("今天 09:00 查过：".length)).length).toBe(41);
  });

  it("AC-2: 最近一次结果的日期按注入的 now 写成今天、昨天或 12月10日", () => {
    const now = new Date(2026, 11, 12, 15, 30, 0);
    const line = (day: number): string =>
      latestLine(
        [run({ outcome: "no_change", body: null, createdAt: new Date(2026, 11, day, 9, 0, 0).toISOString() })],
        now,
      );
    expect(line(12)).toBe("今天 09:00 查过：翻了一圈，暂时没有新消息。");
    expect(line(11)).toBe("昨天 09:00 查过：翻了一圈，暂时没有新消息。");
    expect(line(10)).toBe("12月10日 09:00 查过：翻了一圈，暂时没有新消息。");
  });

  it("AC-3: endReasonText 对六种结束原因输出对应文案", () => {
    const cases: [NonNullable<Watch["endReason"]>, string][] = [
      ["todo_done", "随待办完成结束"],
      ["todo_deleted", "随待办删除结束"],
      ["goal_ended", "随目标结束"],
      ["expired", "到期结束"],
      ["stopped", "你停止了"],
      ["removed", "你移除了"],
    ];
    for (const [reason, text] of cases) expect(endReasonText(reason)).toBe(text);
  });

  it("AC-13: 弱相关记录标「可能有关」并保留正文原文，无更新不写第二行", () => {
    const watch = {
      id: "w_watchwatch01",
      userId: "me",
      query: "一二三四五六七八九十一二三四五六七八九十多余",
      source: "explicit",
      todoId: null,
      goalId: null,
      reason: null,
      until: null,
      nextCheckAt: null,
      status: "active",
      endReason: null,
      endedAt: null,
      createdAt: "2026-12-12T01:00:00.000Z",
    } satisfies Watch;
    const body = "原文还在[s1]。";
    const rows = listWatchRecords(
      [watch],
      [
        run({ id: "r_weakrun00001", outcome: "weak", body, createdAt: "2026-12-10T01:05:00.000Z" }),
        run({ id: "r_nochange0001", outcome: "no_change", body: "不写", createdAt: "2026-12-09T01:00:00.000Z" }),
      ],
    );
    expect(rows[0]?.tag).toBe("可能有关");
    expect(rows[0]?.detail).toBe(body);
    expect(rows[0]?.query).toBe("一二三四五六七八九十一二三四五六七八九十");
    expect(rows[1]?.tag).toBe("无更新");
    expect(rows[1]?.detail).toBeNull();
  });
});
