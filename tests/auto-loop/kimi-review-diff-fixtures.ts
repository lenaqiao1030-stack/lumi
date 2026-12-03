/** 构造最小可用的 git diff 文件块,仅供 AUTO-04 单测使用。 */

export function diffHunk(path: string, addedLines: readonly string[]): string {
  const body = addedLines.map((line) => `+${line}`).join("\n");
  return [
    `diff --git a/${path} b/${path}`,
    "index 1111111..2222222 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -0,0 +1 @@",
    body,
    "",
  ].join("\n");
}

export function joinDiff(...hunks: string[]): string {
  return hunks.join("");
}

const DIFF_GIT_PATH = /^diff --git a\/(\S+) b\//gm;

/** 列出 diff 中出现的文件路径(按出现顺序)。 */
export function listDiffPaths(diff: string): string[] {
  const paths: string[] = [];
  for (const match of diff.matchAll(DIFF_GIT_PATH)) {
    const path = match[1];
    if (path !== undefined) paths.push(path);
  }
  return paths;
}