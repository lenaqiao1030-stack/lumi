import type { Store } from "../../src/store/index.js";

/** 文件不存在时的等效内容（见 P-19 spec 3.1） */
export const EMPTY_MEMORY_MD = `# 关于你\n\n# Lumi 记下的\n`;

export type NumberedLine = { line: number; text: string };

export type LoadedMemoryMd = {
  aboutYou: string;
  lines: NumberedLine[];
  memory: NumberedLine[];
};

/** 读取规则中的 memory.loadLines(P-19);实现前回退 100 */
export function memoryLoadLines(rules: { memory: { maxFacts: number; loadLines?: number } }): number {
  return rules.memory.loadLines ?? 100;
}

import {
  deleteLines,
  insertMemory,
  loadForModel,
  replaceLine,
} from "../../src/pa/memory-md.js";

export { deleteLines, insertMemory, loadForModel, replaceLine };

export function loadMemoryMd(text: string, loadLines: number): LoadedMemoryMd {
  return loadForModel(text, loadLines) as LoadedMemoryMd;
}

export type TextStore = Store & {
  readText(name: "memory_md", empty: string): string;
  writeText(name: "memory_md", text: string): void;
};

export function asTextStore(store: Store): TextStore {
  return store as TextStore;
}

export function readMemoryMd(store: Store): string {
  return asTextStore(store).readText("memory_md", EMPTY_MEMORY_MD);
}

export function writeMemoryMd(store: Store, text: string): void {
  asTextStore(store).writeText("memory_md", text);
}

export function memoryDateLabel(date: Date): string {
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function memoryBullet(content: string, date: Date): string {
  const trimmed = content.trim();
  return `- ${trimmed}(${memoryDateLabel(date)})`;
}

/** 构造共 150 行的 memory.md；第 deepLineNo 行（1 起）为记忆行 */
export function largeMemoryMd(deepLineNo: number, deepText: string, date: Date): string {
  const lines: string[] = [];
  for (let lineNo = 1; lineNo <= 150; lineNo += 1) {
    if (lineNo === 1) lines.push("# 关于你");
    else if (lineNo === 2) lines.push("关于你正文");
    else if (lineNo === 3) lines.push("");
    else if (lineNo === 4) lines.push("# Lumi 记下的");
    else if (lineNo === deepLineNo) lines.push(memoryBullet(deepText, date));
    else lines.push(`填充行${lineNo}`);
  }
  return `${lines.join("\n")}\n`;
}

export function sampleMemoryMd(date: Date): string {
  return [
    "# 关于你",
    "",
    "在找 AI 产品经理的工作,base 北京。",
    "",
    "# Lumi 记下的",
    "",
    memoryBullet("资料优先给中文来源", date),
    memoryBullet("周末不看工作消息", new Date(date.getFullYear(), date.getMonth(), date.getDate() - 2)),
  ].join("\n");
}