import { describe, expect, it } from "vitest";
import {
  EMPTY_MEMORY_MD,
  deleteLines,
  insertMemory,
  largeMemoryMd,
  loadMemoryMd,
  memoryBullet,
  memoryDateLabel,
  replaceLine,
  sampleMemoryMd,
} from "../helpers/memory-md-kit.js";

const DEC_12 = new Date(2026, 11, 12, 10, 0, 0);

describe("memory-md", () => {
  it("AC-1: 空文件无记忆行;insertMemory 后新行在「Lumi 记下的」首行且带当天日期", () => {
    const loaded = loadMemoryMd(EMPTY_MEMORY_MD, 100);
    expect(loaded.aboutYou).toBe("");
    expect(loaded.memory).toEqual([]);

    const inserted = insertMemory(EMPTY_MEMORY_MD, "周末不看工作消息", DEC_12);
    expect(inserted).toContain("# 关于你");
    expect(inserted).toContain("# Lumi 记下的");
    const section = inserted.split("# Lumi 记下的")[1] ?? "";
    const firstLine = section.split("\n").find((line: string) => line.startsWith("- "));
    expect(firstLine).toBe(`- 周末不看工作消息(${memoryDateLabel(DEC_12)})`);
  });

  it("AC-2: 后插入的在上方;与已有行去日期后相同则不变", () => {
    const withA = insertMemory(EMPTY_MEMORY_MD, "条目A", DEC_12);
    const withB = insertMemory(withA, "条目B", DEC_12);
    const lumi = withB.split("# Lumi 记下的")[1] ?? "";
    const bullets = lumi.split("\n").filter((line: string) => line.startsWith("- "));
    expect(bullets[0]).toContain("条目B");
    expect(bullets[1]).toContain("条目A");

    const duplicate = insertMemory(withB, "条目B", DEC_12);
    expect(duplicate).toBe(withB);
  });

  it("AC-3: 150 行文件只加载前 100 行;第 120 行记忆不出现在给模型的内容里", () => {
    const deep = "DEPTH-MARKER-P19-AC3";
    const text = largeMemoryMd(120, deep, DEC_12);
    const loaded = loadMemoryMd(text, 100);
    expect(loaded.lines.length).toBe(100);
    expect(loaded.lines[0]?.line).toBe(1);
    expect(loaded.lines[99]?.line).toBe(100);
    const serialized = loaded.memory.map((row) => row.text).join("\n");
    expect(serialized).not.toContain(deep);
    const line120 = loaded.lines.find((row) => row.line === 120);
    expect(line120).toBeUndefined();
  });

  it("AC-4: replaceLine 对非记忆行抛错;对记忆行整行替换", () => {
    const base = sampleMemoryMd(DEC_12);
    const loaded = loadMemoryMd(base, 100);
    const firstMemory = loaded.memory[0];
    expect(firstMemory).toBeDefined();
    const titleLine = loaded.lines.find((row) => row.text.startsWith("# "))?.line;
    expect(titleLine).toBeDefined();
    expect(() => replaceLine(base, titleLine!, "新内容", DEC_12)).toThrow();
    const aboutLine = loaded.lines.find((row) => row.text.includes("产品经理"))?.line;
    expect(aboutLine).toBeDefined();
    expect(() => replaceLine(base, aboutLine!, "新内容", DEC_12)).toThrow();

    const replaced = replaceLine(base, firstMemory!.line, "偏好英文来源", DEC_12);
    expect(replaced).toContain(memoryBullet("偏好英文来源", DEC_12));
    expect(replaced).not.toContain(memoryBullet("资料优先给中文来源", DEC_12));
  });

  it("AC-5: deleteLines 只删记忆行;非 - 开头段落保留", () => {
    const custom = [
      "# 关于你",
      "",
      "手写的说明,不要删",
      "",
      "# Lumi 记下的",
      "",
      memoryBullet("保留这条", DEC_12),
      "中间的普通段落",
      memoryBullet("删掉这条", DEC_12),
    ].join("\n");
    const loaded = loadMemoryMd(custom, 100);
    const dropLine = loaded.memory.find((row) => row.text.includes("删掉这条"))?.line;
    const keepLine = loaded.memory.find((row) => row.text.includes("保留这条"))?.line;
    expect(dropLine).toBeDefined();
    expect(keepLine).toBeDefined();
    const titleLine = loaded.lines.find((row) => row.text === "# Lumi 记下的")?.line;
    const { text, removed } = deleteLines(custom, [dropLine!, titleLine!, keepLine!]);
    expect(removed).toHaveLength(2);
    expect(removed.some((line: string) => line.includes("删掉这条"))).toBe(true);
    expect(removed.some((line: string) => line.includes("保留这条"))).toBe(true);
    expect(text).toContain("手写的说明,不要删");
    expect(text).toContain("中间的普通段落");
    expect(text).not.toContain("删掉这条");
    expect(text).not.toContain("保留这条");
  });
});