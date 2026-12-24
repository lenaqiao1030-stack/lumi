const ABOUT_HEADING = "# 关于你";
const MEMORY_HEADING = "# Lumi 记下的";

/** 文件不存在时的等效全文。 */
export const EMPTY_MEMORY_MD = "# 关于你\n\n# Lumi 记下的\n";

export interface NumberedLine {
  line: number;
  text: string;
}

export interface LoadedMemory {
  aboutYou: string;
  lines: NumberedLine[];
  memory: NumberedLine[];
}

interface SplitFile {
  lines: string[];
  trailingNewline: boolean;
}

function splitFile(text: string): SplitFile {
  if (text.length === 0) return { lines: [], trailingNewline: false };
  const trailingNewline = text.endsWith("\n");
  const lines = text.split("\n");
  if (trailingNewline) lines.pop();
  return { lines, trailingNewline };
}

function joinFile(lines: readonly string[], trailingNewline: boolean): string {
  if (lines.length === 0) return trailingNewline ? "\n" : "";
  const body = lines.join("\n");
  return trailingNewline ? `${body}\n` : body;
}

function isHeading(line: string): boolean {
  return line.trim().startsWith("#");
}

function headingIndex(lines: readonly string[], heading: string): number {
  return lines.findIndex((line) => line.trim() === heading);
}

function nextHeading(lines: readonly string[], after: number): number {
  for (let index = after + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line !== undefined && isHeading(line)) return index;
  }
  return lines.length;
}

function memoryIndexes(lines: readonly string[]): Set<number> {
  const found = new Set<number>();
  const start = headingIndex(lines, MEMORY_HEADING);
  if (start < 0) return found;
  const end = nextHeading(lines, start);
  for (let index = start + 1; index < end; index += 1) {
    const line = lines[index];
    if (line !== undefined && line.startsWith("- ")) found.add(index);
  }
  return found;
}

function aboutYouOf(lines: readonly string[]): string {
  const start = headingIndex(lines, ABOUT_HEADING);
  if (start < 0) return "";
  const end = nextHeading(lines, start);
  const body = lines.slice(start + 1, end);
  let from = 0;
  let to = body.length;
  while (from < to && (body[from]?.trim() ?? "") === "") from += 1;
  while (to > from && (body[to - 1]?.trim() ?? "") === "") to -= 1;
  return body.slice(from, to).join("\n");
}

/** 去掉换行和首尾空白，并截到 60 字。 */
export function memoryBody(content: string): string {
  const flat = content.replace(/[\r\n]+/g, "").trim();
  return Array.from(flat).slice(0, 60).join("");
}

function dateLabel(date: Date): string {
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function bullet(content: string, date: Date): string {
  return `- ${content}(${dateLabel(date)})`;
}

/** 去掉行首的「- 」和记下的日期 */
export function bareContent(line: string): string {
  return line.slice(2).replace(/\(\d{1,2}月\d{1,2}日\)$/, "");
}

export function loadForModel(text: string, loadLines: number): LoadedMemory {
  const { lines } = splitFile(text);
  const limit = Number.isInteger(loadLines) && loadLines > 0 ? loadLines : 0;
  const shownLines = lines.slice(0, limit);
  const shown = shownLines.map((line, index) => ({ line: index + 1, text: line }));
  const indexes = memoryIndexes(lines);
  return {
    aboutYou: aboutYouOf(shownLines),
    lines: shown,
    memory: shown.filter((row) => indexes.has(row.line - 1)),
  };
}

export function insertMemory(text: string, content: string, date: Date): string {
  const body = memoryBody(content);
  if (body.length === 0) return text;
  const file = splitFile(text);
  for (const index of memoryIndexes(file.lines)) {
    const line = file.lines[index];
    if (line !== undefined && bareContent(line) === body) return text;
  }
  const lines = [...file.lines];
  let heading = headingIndex(lines, MEMORY_HEADING);
  if (heading < 0) {
    lines.push(MEMORY_HEADING);
    heading = lines.length - 1;
  }
  lines.splice(heading + 1, 0, bullet(body, date));
  return joinFile(lines, file.trailingNewline);
}

export function replaceLine(text: string, lineNo: number, content: string, date: Date): string {
  const body = memoryBody(content);
  const file = splitFile(text);
  const index = lineNo - 1;
  if (body.length === 0 || !Number.isInteger(lineNo) || !memoryIndexes(file.lines).has(index)) {
    throw new Error("只能替换记忆行");
  }
  const nextBullet = bullet(body, date);
  if (file.lines[index] === nextBullet) return text;
  const lines = file.lines.map((line, position) => (position === index ? nextBullet : line));
  return joinFile(lines, file.trailingNewline);
}

export function deleteLines(text: string, lineNos: readonly number[]): { text: string; removed: string[] } {
  const file = splitFile(text);
  const indexes = memoryIndexes(file.lines);
  const drop = new Set<number>();
  for (const lineNo of lineNos) {
    if (!Number.isInteger(lineNo)) continue;
    const index = lineNo - 1;
    if (indexes.has(index)) drop.add(index);
  }
  if (drop.size === 0) return { text, removed: [] };
  const removed: string[] = [];
  const lines: string[] = [];
  file.lines.forEach((line, index) => {
    if (drop.has(index)) removed.push(line);
    else lines.push(line);
  });
  return { text: joinFile(lines, file.trailingNewline), removed };
}
