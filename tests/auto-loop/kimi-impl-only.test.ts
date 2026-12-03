import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// @ts-expect-error AUTO-04: kimi-review-diff.mjs 由实现 PR 新增
import { filterKimiReviewDiff, formatKimiExcludedFiles, truncateKimiReviewDiff } from "../../.github/scripts/kimi-review-diff.mjs";
import { diffHunk, joinDiff, listDiffPaths } from "./kimi-review-diff-fixtures.ts";

describe("AUTO-04 Kimi 只审实现代码", () => {
  it("AC-1: src 与 tests 同现时送审 diff 不含 tests/,excluded 列出测试路径并说明原因", () => {
    const raw = joinDiff(
      diffHunk("src/feature.ts", ["export const x = 1;"]),
      diffHunk("tests/feature.test.ts", ["expect(x).toBe(1);"]),
      diffHunk("tests/nested/deep.test.ts", ["ok();"]),
    );

    const filtered = filterKimiReviewDiff(raw);

    expect(listDiffPaths(filtered.text)).toEqual(["src/feature.ts"]);
    expect(filtered.text).not.toMatch(/^diff --git a\/tests\//m);
    expect(filtered.excludedTests).toEqual(["tests/feature.test.ts", "tests/nested/deep.test.ts"]);
    expect(filtered.excludedLarge).toEqual([]);

    const excludedNote = formatKimiExcludedFiles(filtered.excludedLarge, filtered.excludedTests);
    expect(excludedNote).toContain("tests/feature.test.ts");
    expect(excludedNote).toContain("tests/nested/deep.test.ts");
    expect(excludedNote).toMatch(/测试文件未送审|由 CI 与 Claude 裁决核对/);
    expect(excludedNote).not.toBe("无");
  });

  it("AC-2: diff 仅含 tests/ 时送审内容与过滤前相同", () => {
    const raw = joinDiff(
      diffHunk("tests/only.test.ts", ["it('works', () => {});"]),
      diffHunk("tests/other/case.test.ts", ["expect(true).toBe(true);"]),
    );

    const filtered = filterKimiReviewDiff(raw);

    expect(filtered.text).toBe(raw);
    expect(listDiffPaths(filtered.text)).toEqual(listDiffPaths(raw));
    expect(filtered.excludedTests).toEqual([]);
    expect(filtered.excludedLarge).toEqual([]);
    expect(formatKimiExcludedFiles(filtered.excludedLarge, filtered.excludedTests)).toBe("无");
  });

  it("AC-3: pnpm-lock.yaml 仍排除;路径仅含 tests 字样但非 tests/ 前缀的文件保留", () => {
    const raw = joinDiff(
      diffHunk("pnpm-lock.yaml", ['lockfileVersion: "9.0"']),
      diffHunk("src/tests-util.ts", ["export function helper() {}"]),
      diffHunk("docs/tests.md", ["# tests doc"]),
      diffHunk("src/app.ts", ["export {};"]),
    );

    const filtered = filterKimiReviewDiff(raw);

    expect(listDiffPaths(filtered.text)).toEqual(["src/tests-util.ts", "docs/tests.md", "src/app.ts"]);
    expect(filtered.excludedLarge).toEqual(["pnpm-lock.yaml"]);
    expect(filtered.excludedTests).toEqual([]);

    const note = formatKimiExcludedFiles(filtered.excludedLarge, filtered.excludedTests);
    expect(note).toContain("pnpm-lock.yaml");
    expect(note).toMatch(/体积大/);
    expect(note).not.toContain("docs/tests.md");
    expect(note).not.toContain("src/tests-util.ts");
  });

  it("AC-4: 提示词含实现依据与条件化测试质量说明,KIMI_BLOCKERS 末行格式不变", () => {
    const prompt = readFileSync(".github/kimi-review-prompt.md", "utf8");

    expect(prompt).toMatch(/实现代码.*文件.*行号/s);
    expect(prompt).toMatch(/测试名.*diff.*可见|diff.*测试名/s);

    expect(prompt).toMatch(/diff.*含测试文件|测试文件.*diff/s);
    expect(prompt).toContain("测试未送审");
    expect(prompt).toMatch(/CI 与 Claude 裁决核对/);
    expect(prompt).toMatch(/excluded_files|已排除/s);

    const last = prompt.trimEnd().split("\n").at(-1) ?? "";
    expect(last).toBe("回复的最后一行只能是 `KIMI_BLOCKERS: <阻塞问题的数量>`(没有阻塞问题就写 0)。这一行只能出现一次,必须是全文最后一行,不要附加其他文字。");
    expect(last).toContain("KIMI_BLOCKERS: <阻塞问题的数量>");
  });

  it("AC-5: kimi-review.mjs 安全前提不变,并接入实现 diff 过滤", () => {
    const source = readFileSync(".github/scripts/kimi-review.mjs", "utf8");

    expect(source).toContain("绝不检出");
    expect(source).toContain("绝不执行");
    expect(source).toMatch(/fetchRepoFile\(\s*['"]AGENTS\.md['"],\s*pr\.base\.sha\s*\)/);
    expect(source).not.toContain("process.exit(1)");
    expect(source).not.toMatch(/process\.exitCode\s*=\s*1/);
    expect(source).toContain("kimi-review-diff.mjs");
    expect(source).toContain("filterKimiReviewDiff");
    expect(source).toContain("formatKimiExcludedFiles");
    expect(source).toContain("<excluded_files>");
  });

  it("AC-1: 截断在过滤之后计算(默认 120_000 字符)", () => {
    const bigLine = "x".repeat(50_000);
    const raw = joinDiff(
      diffHunk("src/large.ts", [bigLine, bigLine, bigLine]),
      diffHunk("tests/large.test.ts", ["should not appear in sent diff"]),
    );

    const filtered = filterKimiReviewDiff(raw);
    expect(listDiffPaths(filtered.text)).toEqual(["src/large.ts"]);

    const cut = truncateKimiReviewDiff(filtered.text);
    expect(cut.truncated).toBe(true);
    expect(cut.text.length).toBeLessThanOrEqual(120_000);
    expect(cut.text.length).toBe(filtered.text.length > 120_000 ? 120_000 : filtered.text.length);
  });

  it("AC-3: excluded 两类皆空时 formatKimiExcludedFiles 返回「无」", () => {
    expect(formatKimiExcludedFiles([], [])).toBe("无");
  });
});