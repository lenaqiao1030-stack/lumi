// Kimi 送审 diff 的纯函数:去掉体积大的文件和 tests/,并格式化排除说明。
// 不读文件、不访问网络、不执行任何外部输入。
const EXCLUDED_LARGE = new Set(['pnpm-lock.yaml']);
const DIFF_HEADER = /^diff --git a\/(\S+) b\/(\S+)/;

export const KIMI_REVIEW_DIFF_MAX_CHARS = 120_000;

function headerPaths(part) {
  const match = DIFF_HEADER.exec(part);
  if (!match) return null;
  const a = match[1];
  const b = match[2];
  if (a === undefined || b === undefined) return null;
  return { a, b };
}

function isLargePath(path) {
  return EXCLUDED_LARGE.has(path);
}

function isTestPath(path) {
  return path.startsWith('tests/');
}

function listedLargePaths(paths) {
  const listed = [];
  if (isLargePath(paths.a)) listed.push(paths.a);
  if (isLargePath(paths.b) && paths.b !== paths.a) listed.push(paths.b);
  return listed;
}

function listedTestPaths(paths) {
  const listed = [];
  if (isTestPath(paths.a)) listed.push(paths.a);
  if (isTestPath(paths.b) && paths.b !== paths.a) listed.push(paths.b);
  return listed;
}

// 先去掉体积大的文件;仅当剩下的 diff 里还有非测试文件时,才去掉 tests/。
// 否则保留测试文件,避免送审内容变成空 diff。
export function filterKimiReviewDiff(diff) {
  const parts = diff.split(/^(?=diff --git )/m);
  const parsed = parts.map((part) => ({ part, paths: headerPaths(part) }));
  const hasReviewableFile = parsed.some((item) => {
    if (!item.paths) return false;
    return !isLargePath(item.paths.a) && !isLargePath(item.paths.b) && !isTestPath(item.paths.a) && !isTestPath(item.paths.b);
  });

  const excludedLarge = [];
  const excludedTests = [];
  const kept = [];
  for (const item of parsed) {
    if (!item.paths) {
      kept.push(item.part);
      continue;
    }
    const large = listedLargePaths(item.paths);
    if (large.length > 0) {
      excludedLarge.push(...large);
      continue;
    }
    if (hasReviewableFile) {
      const tests = listedTestPaths(item.paths);
      if (tests.length > 0) {
        excludedTests.push(...tests);
        continue;
      }
    }
    kept.push(item.part);
  }

  return { text: kept.join(''), excludedLarge, excludedTests };
}

export function formatKimiExcludedFiles(excludedLarge, excludedTests) {
  const lines = [];
  if (excludedLarge.length > 0) {
    lines.push(`体积大已排除:${excludedLarge.join('、')}`);
  }
  if (excludedTests.length > 0) {
    lines.push(`测试文件未送审,由 CI 与 Claude 裁决核对:${excludedTests.join('、')}`);
  }
  return lines.length > 0 ? lines.join('\n') : '无';
}

export function truncateKimiReviewDiff(text, maxChars = KIMI_REVIEW_DIFF_MAX_CHARS) {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}
