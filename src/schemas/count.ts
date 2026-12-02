const SEPARATORS = new Set([".", "-", "_"]);

function isWhitespace(char: string): boolean {
  return /^\s$/u.test(char);
}

function isAsciiAlnum(char: string): boolean {
  return /^[A-Za-z0-9]$/.test(char);
}

// `.` `-` `_` 只有夹在英文字母或数字之间时,才并进同一个词。
function separatorJoinsToken(chars: readonly string[], start: number): boolean {
  let cursor = start;
  while (cursor < chars.length) {
    const char = chars[cursor];
    if (char === undefined || !SEPARATORS.has(char)) break;
    cursor += 1;
  }
  const next = chars[cursor];
  return next !== undefined && isAsciiAlnum(next);
}

function walk(text: string, limit: number | undefined): { count: number; end: number } {
  const chars = [...text];
  let count = 0;
  let index = 0;
  while (index < chars.length && (limit === undefined || count < limit)) {
    const char = chars[index];
    if (char === undefined || isWhitespace(char)) {
      index += 1;
      continue;
    }
    if (!isAsciiAlnum(char)) {
      count += 1;
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < chars.length) {
      const current = chars[end];
      if (current !== undefined && isAsciiAlnum(current)) {
        end += 1;
        continue;
      }
      if (current !== undefined && SEPARATORS.has(current) && separatorJoinsToken(chars, end)) {
        end += 1;
        continue;
      }
      break;
    }
    count += 1;
    index = end;
  }
  return { count, end: index };
}

export function countChars(text: string): number {
  return walk(text, undefined).count;
}

/** 取恰好覆盖前 units 个 countChars 单位的原文前缀;不足则取全文。 */
export function leadingByCount(text: string, units: number): string {
  if (units <= 0) return "";
  return [...text].slice(0, walk(text, units).end).join("");
}
