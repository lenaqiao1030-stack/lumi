import { describe, expect, it } from "vitest";

// @ts-expect-error AUTO-04: kimi-review-diff.mjs 无类型声明
import { filterKimiReviewDiff, formatKimiExcludedFiles, truncateKimiReviewDiff } from "../../.github/scripts/kimi-review-diff.mjs";
import { diffHunk, joinDiff, listDiffPaths } from "./kimi-review-diff-fixtures.ts";

describe("AUTO-04 diff 过滤边界", () => {
  it("AC-1: src、tests 与 pnpm-lock.yaml 同现时只送实现文件,两类排除都写明", () => {
    const raw = joinDiff(
      diffHunk("pnpm-lock.yaml", ['lockfileVersion: "9.0"']),
      diffHunk("src/feature.ts", ["export const x = 1;"]),
      diffHunk("tests/feature.test.ts", ["expect(x).toBe(1);"]),
    );

    const filtered = filterKimiReviewDiff(raw);

    expect(listDiffPaths(filtered.text)).toEqual(["src/feature.ts"]);
    expect(filtered.excludedLarge).toEqual(["pnpm-lock.yaml"]);
    expect(filtered.excludedTests).toEqual(["tests/feature.test.ts"]);

    const note = formatKimiExcludedFiles(filtered.excludedLarge, filtered.excludedTests);
    expect(note).toContain("体积大已排除:pnpm-lock.yaml");
    expect(note).toContain("测试文件未送审,由 CI 与 Claude 裁决核对:tests/feature.test.ts");
  });

  it("AC-2: 只剩测试文件与 pnpm-lock.yaml 时保留测试 diff,锁文件仍排除", () => {
    const raw = joinDiff(
      diffHunk("tests/only.test.ts", ["it('works', () => {});"]),
      diffHunk("pnpm-lock.yaml", ['lockfileVersion: "9.0"']),
    );

    const filtered = filterKimiReviewDiff(raw);

    expect(listDiffPaths(filtered.text)).toEqual(["tests/only.test.ts"]);
    expect(filtered.text).toContain("diff --git a/tests/only.test.ts");
    expect(filtered.text).not.toContain("pnpm-lock.yaml");
    expect(filtered.excludedTests).toEqual([]);
    expect(filtered.excludedLarge).toEqual(["pnpm-lock.yaml"]);
    expect(formatKimiExcludedFiles(filtered.excludedLarge, filtered.excludedTests)).not.toMatch(/测试文件未送审/);
  });

  it("AC-3: 路径中段的 tests/ 与仅文件名 tests 都不排除", () => {
    const raw = joinDiff(
      diffHunk("src/pkg/tests/helper.ts", ["export const n = 1;"]),
      diffHunk("tests", ["not a directory"]),
      diffHunk("src/app.ts", ["export {};"]),
    );

    const filtered = filterKimiReviewDiff(raw);

    expect(listDiffPaths(filtered.text)).toEqual(["src/pkg/tests/helper.ts", "tests", "src/app.ts"]);
    expect(filtered.excludedTests).toEqual([]);
    expect(filtered.excludedLarge).toEqual([]);
  });

  function hunk(header: string): string {
    return `${header}\n@@ -0,0 +1 @@\n+x\n`;
  }

  it("AC-1: 带引号或含空格的 tests/ 路径不送审,并按解码后的路径列入排除", () => {
    const raw = [
      hunk("diff --git a/src/feature.ts b/src/feature.ts"),
      hunk('diff --git "a/tests/foo bar.test.ts" "b/tests/foo bar.test.ts"'),
      hunk('diff --git "a/tests/a\\"b.test.ts" "b/tests/a\\"b.test.ts"'),
      hunk('diff --git "a/tests/\\346\\265\\213\\350\\257\\225.test.ts" "b/tests/\\346\\265\\213\\350\\257\\225.test.ts"'),
      hunk("diff --git a/tests/plain space.test.ts b/tests/plain space.test.ts"),
    ].join("");

    const filtered = filterKimiReviewDiff(raw);

    expect(listDiffPaths(filtered.text)).toEqual(["src/feature.ts"]);
    expect(filtered.text).not.toContain("tests/");
    expect(filtered.excludedTests).toEqual([
      "tests/foo bar.test.ts",
      'tests/a"b.test.ts',
      "tests/测试.test.ts",
      "tests/plain space.test.ts",
    ]);
    const note = formatKimiExcludedFiles(filtered.excludedLarge, filtered.excludedTests);
    expect(note).toContain("tests/foo bar.test.ts");
    expect(note).toContain('tests/a"b.test.ts');
    expect(note).toContain("tests/测试.test.ts");
    expect(note).toContain("tests/plain space.test.ts");
    expect(note).toMatch(/测试文件未送审,由 CI 与 Claude 裁决核对/);
  });

  it("AC-2: 只有带引号的 tests/ 文件时送审内容与过滤前相同", () => {
    const raw = hunk('diff --git "a/tests/only file.test.ts" "b/tests/only file.test.ts"');
    const filtered = filterKimiReviewDiff(raw);

    expect(filtered.text).toBe(raw);
    expect(filtered.excludedTests).toEqual([]);
    expect(filtered.excludedLarge).toEqual([]);
    expect(formatKimiExcludedFiles(filtered.excludedLarge, filtered.excludedTests)).toBe("无");
  });

  it("AC-3: 带引号或含空格、但不是 tests/ 前缀的路径仍保留", () => {
    const raw = [
      hunk("diff --git a/src/my tests.ts b/src/my tests.ts"),
      hunk('diff --git "a/docs/tests.md" "b/docs/tests.md"'),
      hunk('diff --git "a/src/\\346\\265\\213\\350\\257\\225.ts" "b/src/\\346\\265\\213\\350\\257\\225.ts"'),
    ].join("");

    const filtered = filterKimiReviewDiff(raw);

    expect(filtered.text).toBe(raw);
    expect(filtered.excludedTests).toEqual([]);
    expect(filtered.excludedLarge).toEqual([]);
  });

  it("AC-1: 过滤后不超过 120_000 字符时不截断", () => {
    const raw = joinDiff(diffHunk("src/small.ts", ["export const x = 1;"]));
    const filtered = filterKimiReviewDiff(raw);
    const cut = truncateKimiReviewDiff(filtered.text);

    expect(cut.truncated).toBe(false);
    expect(cut.text).toBe(filtered.text);
    expect(cut.text.length).toBeLessThanOrEqual(120_000);
  });
});
