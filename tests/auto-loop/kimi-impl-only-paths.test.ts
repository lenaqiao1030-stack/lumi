import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// @ts-expect-error AUTO-04: kimi-review-diff.mjs 无类型声明
import { filterKimiReviewDiff, formatKimiExcludedComment, formatKimiExcludedFiles } from "../../.github/scripts/kimi-review-diff.mjs";
import { listDiffPaths } from "./kimi-review-diff-fixtures.ts";

function hasControlChar(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

describe("AUTO-04 路径兜底与评论头转义", () => {
  it("AC-1: 路径含换行、回车和反引号时评论头与 excluded_files 不含原始控制字符", () => {
    const path = "tests/a\nb\rc`d.ts";
    const header = formatKimiExcludedComment([path], []);
    const note = formatKimiExcludedFiles([], [path]);

    expect(header).toBe("被排除文件:tests/a\\nb\\rc\\`d.ts");
    expect(hasControlChar(header ?? "")).toBe(false);
    expect(note).toContain("tests/a\\nb\\rc\\`d.ts");
    expect(hasControlChar(note)).toBe(false);
    expect(readFileSync(".github/scripts/kimi-review.mjs", "utf8")).toContain("formatKimiExcludedComment");
  });

  it("AC-1: src 与 tests 重命名(两侧路径不同且含空格)时不送审该测试块", () => {
    const raw = [
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1 +1 @@",
      "+export const x = 1;",
      "",
      "diff --git a/tests/old name.ts b/tests/new name.ts",
      "similarity index 100%",
      "rename from tests/old name.ts",
      "rename to tests/new name.ts",
      "",
    ].join("\n");

    const filtered = filterKimiReviewDiff(raw);

    expect(listDiffPaths(filtered.text)).toEqual(["src/app.ts"]);
    expect(filtered.text).not.toContain("old name");
    expect(filtered.text).not.toContain("new name");
    expect(filtered.excludedTests).toEqual(["tests/old name.ts", "tests/new name.ts"]);
    expect(filtered.excludedLarge).toEqual([]);
  });
});
