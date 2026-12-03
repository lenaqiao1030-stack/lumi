// Kimi 送审 diff 的纯函数:去掉体积大的文件和 tests/,并格式化排除说明。
// 不读文件、不访问网络、不执行任何外部输入。
const LARGE = new Set(['pnpm-lock.yaml']);
const ESCAPE_BYTE = { '\\': 0x5c, '"': 0x22, n: 0x0a, t: 0x09, r: 0x0d, a: 0x07, b: 0x08, f: 0x0c, v: 0x0b };
const DIFF_PREFIX = 'diff --git ';

export const KIMI_REVIEW_DIFF_MAX_CHARS = 120_000;

function decodeGitQuoted(body) {
  const bytes = [];
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] !== '\\') {
      const code = body.charCodeAt(i);
      if (code > 0x7f) return null;
      bytes.push(code);
      continue;
    }
    const next = body[i + 1];
    if (next === undefined) return null;
    i += 1;
    if (Object.hasOwn(ESCAPE_BYTE, next)) {
      bytes.push(ESCAPE_BYTE[next]);
      continue;
    }
    if (next < '0' || next > '7') return null;
    let oct = next;
    while (oct.length < 3 && body[i + 1] >= '0' && body[i + 1] <= '7') {
      i += 1;
      oct += body[i];
    }
    const value = Number.parseInt(oct, 8);
    if (value > 0xff) return null;
    bytes.push(value);
  }
  return new globalThis.TextDecoder().decode(Uint8Array.from(bytes));
}

function readToken(line, start) {
  if (line[start] !== '"') {
    const match = /^\S+/.exec(line.slice(start));
    return match?.[0] ? { path: match[0], next: start + match[0].length } : null;
  }
  let body = '';
  for (let i = start + 1; i < line.length; i += 1) {
    if (line[i] === '"') {
      const path = decodeGitQuoted(body);
      return path === null ? null : { path, next: i + 1 };
    }
    if (line[i] !== '\\') {
      body += line[i];
      continue;
    }
    if (line[i + 1] === undefined) return null;
    body += `${line[i]}${line[i + 1]}`;
    i += 1;
  }
  return null;
}

function unquote(token) {
  const trimmed = token.endsWith('\t') ? token.slice(0, -1) : token;
  if (!trimmed.startsWith('"')) return trimmed === '' ? null : trimmed;
  const read = readToken(trimmed, 0);
  return read && read.next === trimmed.length ? read.path : null;
}

function dropPrefix(path, prefix) {
  if (path === null || path === '/dev/null' || !path.startsWith(prefix)) return null;
  return path.slice(prefix.length);
}

function headerPaths(part) {
  const end = part.indexOf('\n');
  const line = (end === -1 ? part : part.slice(0, end)).replace(/\r$/, '');
  if (!line.startsWith(DIFF_PREFIX)) return null;
  const rest = line.slice(DIFF_PREFIX.length);
  const a = readToken(rest, 0);
  if (a && rest[a.next] === ' ') {
    const b = readToken(rest, a.next + 1);
    if (b && b.next === rest.length) {
      const left = dropPrefix(a.path, 'a/');
      const right = dropPrefix(b.path, 'b/');
      if (left !== null && right !== null) return [left, right];
    }
  }
  if (!rest.startsWith('a/') || (rest.length - 5) % 2 !== 0) return null;
  const path = rest.slice(2, 2 + (rest.length - 5) / 2);
  return rest === `a/${path} b/${path}` ? [path] : null;
}

function bodyPaths(part) {
  const found = [];
  for (const raw of part.split('\n')) {
    const line = raw.replace(/\r$/, '');
    let path = null;
    if (line.startsWith('rename from ')) path = unquote(line.slice(12));
    else if (line.startsWith('rename to ')) path = unquote(line.slice(10));
    else if (line.startsWith('--- ')) path = dropPrefix(unquote(line.slice(4)), 'a/');
    else if (line.startsWith('+++ ')) path = dropPrefix(unquote(line.slice(4)), 'b/');
    if (path) found.push(path);
  }
  return found;
}

function partPaths(part) {
  if (!part.startsWith(DIFF_PREFIX)) return null;
  const header = headerPaths(part);
  if (header) return header;
  const body = bodyPaths(part);
  return body.length > 0 ? body : null;
}

function pick(paths, pred) {
  const listed = [];
  for (const path of paths) {
    if (pred(path) && !listed.includes(path)) listed.push(path);
  }
  return listed;
}

const isLarge = (path) => LARGE.has(path);
const isTest = (path) => path.startsWith('tests/');

// 先去掉体积大的文件;仅当还有非测试文件时才去掉 tests/。否则保留测试,避免空 diff。
export function filterKimiReviewDiff(diff) {
  const parsed = diff.split(/^(?=diff --git )/m).map((part) => ({ part, paths: partPaths(part) }));
  const hasReviewable = parsed.some(
    (item) => item.paths !== null && item.paths.some((path) => !isLarge(path)) && !item.paths.some(isTest),
  );
  const excludedLarge = [];
  const excludedTests = [];
  const kept = [];
  for (const item of parsed) {
    if (item.paths === null) {
      kept.push(item.part);
      continue;
    }
    const large = pick(item.paths, isLarge);
    if (large.length > 0) {
      excludedLarge.push(...large);
      continue;
    }
    const tests = hasReviewable ? pick(item.paths, isTest) : [];
    if (tests.length > 0) {
      excludedTests.push(...tests);
      continue;
    }
    kept.push(item.part);
  }
  return { text: kept.join(''), excludedLarge, excludedTests };
}

function escapeKimiPath(path) {
  let out = '';
  for (const ch of path) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\\') out += '\\\\';
    else if (ch === '`' || ch === '@') out += `\\${ch}`;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`;
    else out += ch;
  }
  return out;
}

function joinEscaped(paths) {
  return paths.map(escapeKimiPath).join('、');
}

export function formatKimiExcludedFiles(excludedLarge, excludedTests) {
  const lines = [];
  if (excludedLarge.length > 0) lines.push(`体积大已排除:${joinEscaped(excludedLarge)}`);
  if (excludedTests.length > 0) lines.push(`测试文件未送审,由 CI 与 Claude 裁决核对:${joinEscaped(excludedTests)}`);
  return lines.length > 0 ? lines.join('\n') : '无';
}

export function formatKimiExcludedComment(excludedLarge, excludedTests) {
  const paths = [...excludedLarge, ...excludedTests];
  return paths.length > 0 ? `被排除文件:${joinEscaped(paths)}` : null;
}

export function truncateKimiReviewDiff(text, maxChars = KIMI_REVIEW_DIFF_MAX_CHARS) {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}
