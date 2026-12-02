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

export function countChars(text: string): number {
  const chars = [...text];
  let count = 0;
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index];
    if (char === undefined || isWhitespace(char)) continue;
    if (!isAsciiAlnum(char)) {
      count += 1;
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
    index = end - 1;
  }
  return count;
}
