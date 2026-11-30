import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  findExistingKimiComment,
  isKimiReviewComment,
  kimiFailureOutcome,
  kimiMarker,
  parseKimiBlockers,
} from "../../.github/scripts/auto-loop/kimi.ts";

const SHA = "a".repeat(40);

describe("AUTO-02 Kimi 评论标记", () => {
  it("AC-1: 评论标记含 SHA、状态与阻塞数量", () => {
    const review = "没有阻塞问题。\nKIMI_BLOCKERS: 0\n";
    expect(parseKimiBlockers(review)).toBe(0);
    expect(kimiMarker(SHA, "ok", parseKimiBlockers(review))).toBe(
      `<!-- kimi-review sha=${SHA} status=ok blockers=0 -->`,
    );
    expect(kimiMarker(SHA, "ok", 4)).toBe(`<!-- kimi-review sha=${SHA} status=ok blockers=4 -->`);
    expect(kimiMarker(SHA, "ok", "unknown")).toBe(`<!-- kimi-review sha=${SHA} status=ok blockers=unknown -->`);
    expect(parseKimiBlockers("正文\r\nKIMI_BLOCKERS: 2\r\n")).toBe(2);
  });

  it("AC-1: 阻塞数量缺失、重复或格式不符时为 unknown", () => {
    expect(parseKimiBlockers("审查正文里没有计数")).toBe("unknown");
    expect(parseKimiBlockers("")).toBe("unknown");
    expect(parseKimiBlockers("KIMI_BLOCKERS: 1\n还有一行")).toBe("unknown");
    expect(parseKimiBlockers("KIMI_BLOCKERS: 1\nKIMI_BLOCKERS: 1")).toBe("unknown");
    expect(parseKimiBlockers("说明 KIMI_BLOCKERS: 1\nKIMI_BLOCKERS: 1")).toBe("unknown");
    expect(parseKimiBlockers("KIMI_BLOCKERS:0")).toBe("unknown");
    expect(parseKimiBlockers("KIMI_BLOCKERS: 1 个")).toBe("unknown");
    expect(parseKimiBlockers("KIMI_BLOCKERS: 01")).toBe("unknown");
    expect(parseKimiBlockers("KIMI_BLOCKERS: -1")).toBe("unknown");
    expect(parseKimiBlockers("  KIMI_BLOCKERS: 0")).toBe("unknown");
  });

  it("AC-1: 失败评论为 status=failed 且不把 CI 置红,原因里的密钥被抹掉", () => {
    const outcome = kimiFailureOutcome(SHA.toUpperCase(), "调用失败 token SECRET\n下一行", ["SECRET"]);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.comment).toBe(
      `<!-- kimi-review sha=${SHA} status=failed blockers=unknown -->\nKimi 审查失败:调用失败 token *** 下一行`,
    );
    expect(outcome.comment).not.toContain("SECRET");
    expect(outcome.publicReason).not.toContain("SECRET");

    const withoutSha = kimiFailureOutcome(null, "还没有 SHA", []);
    expect(withoutSha.exitCode).toBe(0);
    expect(withoutSha.comment).toBeNull();
    expect(kimiFailureOutcome("not-a-sha", "格式不对", []).comment).toBeNull();
  });

  it("AC-1: 查找已有评论时兼容旧标记与新标记", () => {
    const oldComment = { userLogin: "github-actions[bot]", body: "<!-- kimi-review -->\n旧评论" };
    const newComment = {
      userLogin: "github-actions[bot]",
      body: `${kimiMarker(SHA, "failed", "unknown")}\nKimi 审查失败:超时`,
    };
    const stranger = { userLogin: "someone", body: "<!-- kimi-review -->\n别人的" };
    const unrelated = { userLogin: "github-actions[bot]", body: "普通评论,没有标记" };

    expect(isKimiReviewComment(oldComment.body)).toBe(true);
    expect(isKimiReviewComment(newComment.body)).toBe(true);
    expect(isKimiReviewComment(unrelated.body)).toBe(false);
    expect(isKimiReviewComment("<!-- kimi-review-other -->")).toBe(false);
    expect(findExistingKimiComment([stranger, unrelated, oldComment])).toBe(oldComment);
    expect(findExistingKimiComment([newComment])).toBe(newComment);
    expect(findExistingKimiComment([stranger, unrelated])).toBeNull();
    expect(findExistingKimiComment([{ userLogin: null, body: oldComment.body }])).toBeNull();
  });

  it("AC-1: 提示词要求最后一行写出阻塞数量,失败路径不把退出码设为 1", () => {
    const prompt = readFileSync(".github/kimi-review-prompt.md", "utf8");
    const last = prompt.trimEnd().split("\n").at(-1) ?? "";
    expect(last).toContain("KIMI_BLOCKERS: <阻塞问题的数量>");
    expect(last).toContain("没有阻塞问题就写 0");

    const source = readFileSync(".github/scripts/kimi-review.mjs", "utf8");
    expect(source).toContain("kimiFailureOutcome");
    expect(source).toContain("parseKimiBlockers");
    expect(source).toContain("isKimiReviewComment");
    expect(source).not.toContain("process.exit(1)");
    expect(source).not.toMatch(/process\.exitCode\s*=\s*1/);
  });
});
