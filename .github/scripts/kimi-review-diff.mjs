// Kimi 送审 diff 的纯函数:去掉体积大的文件和 tests/,并格式化排除说明。
// 不读文件、不访问网络、不执行任何外部输入。
const EXCLUDED_LARGE = new Set(['pnpm-lock.yaml']);
const SIMPLE_ESCAPES = {
  '\\': '\\',
  '"': '"',
  n: '\n',
  t: '\t',
  r: '\r',
  a: '\u0007',
  b: '\b',
  f: '\f',
  v: '\v',
};

export const KIMI_REVIEW_DIFF_MAX_CHARS = 120_000;

function decodeUtf8(bytes) {
  return new globalThis.TextDecoder().decode(Uint8Array.from(bytes));
}

// Git quoted-path:引号内的八进制转义是原始字节,按 UTF-8 还原成路径。
function decodeGitQuoted(body) {
  const bytes = [];
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch !== '\\') {
      const code = ch.charCodeAt(0);
      if (code > 0x7f) return null;
      bytes.push(code);
      continue;
    }
    const next = body[i + 1];
    if (next === undefined) return null;
    if (Object.hasOwn(SIMPLE_ESCAPES, next)) {
      bytes.push(SIMPLE_ESCAPES[next].charCodeAt(0));
      i += 1;
      continue;
    }
    if (next < '0' || next > '7') return null;
    let oct = next;
    let j = i + 2;
    while (oct.length < 3 && j < body.length && body[j] >= '0' && body[j] <= '7') {
      oct += body[j];
      j += 1;
    }
    const value = Number.parseInt(oct, 8);
    if (value > 0xff) return null;
    bytes.push(value);
    i = j - 1;
  }
  return decodeUtf8(bytes);
}

function readDiffPathToken(line, start) {
  if (line[start] === '"') {
    let body = '';
    for (let i = start + 1; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        const path = decodeGitQuoted(body);
        if (path === null) return null;
        return { path, next: i + 1 };
      }
      if (ch === '\\') {
        const next = line[i + 1];
        if (next === undefined) return null;
        body += ch + next;
        i += 1;
        continue;
      }
      body += ch;
    }
    return null;
  }
  const match = /^\S+/.exec(line.slice(start));
  if (!match?.[0]) return null;
  return { path: match[0], next: start + match[0].length };
}

function stripDiffSide(path, prefix) {
  if (!path.startsWith(prefix)) return null;
  return path.slice(prefix.length);
}

function parseTokenPair(rest) {
  const aToken = readDiffPathToken(rest, 0);
  if (!aToken || rest[aToken.next] !== ' ') return null;
  const bToken = readDiffPathToken(rest, aToken.next + 1);
  if (!bToken || bToken.next !== rest.length) return null;
  const a = stripDiffSide(aToken.path, 'a/');
  const b = stripDiffSide(bToken.path, 'b/');
  if (a === null || b === null) return null;
  return { a, b };
}

// 两侧路径相同且含空格时,Git 2.43 不加引号,整行是 a/P b/P。
function parseIdenticalSides(rest) {
  if (!rest.startsWith('a/') || (rest.length - 5) % 2 !== 0) return null;
  const pathLen = (rest.length - 5) / 2;
  const path = rest.slice(2, 2 + pathLen);
  if (rest !== `a/${path} b/${path}`) return null;
  return { a: path, b: path };
}

function headerPaths(part) {
  const lineEnd = part.indexOf('\n');
  const line = (lineEnd === -1 ? part : part.slice(0, lineEnd)).replace(/\r$/, '');
  const prefix = 'diff --git ';
  if (!line.startsWith(prefix)) return null;
  const rest = line.slice(prefix.length);
  return parseTokenPair(rest) ?? parseIdenticalSides(rest);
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
