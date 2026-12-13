import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import {
  buildBriefJobInput,
  shouldCreateReadySuggestion,
} from "../../src/pa/material.js";
import {
  briefMaterial,
  briefTodo,
  briefWatch,
  BRIEF_TODAY,
  sampleGoal,
} from "../helpers/brief-harness.js";

describe("pa material brief", () => {
  it("AC-20: src/pa/material.ts 不引入模型、网络和环境变量", () => {
    const text = readFileSync("src/pa/material.ts", "utf8");
    const forbidden = [
      /process\.env/,
      /\bfetch\s*\(/,
      /from ["']node:https?["']/,
      /from ["']node:net["']/,
      /from ["'][^"']*\/model(?:\/|["'])/,
      /from ["'][^"']*\/assistant\/material(?:\/|["'])/,
    ];
    for (const pattern of forbidden) {
      expect(text).not.toMatch(pattern);
    }
  });

  it("AC-18: buildBriefJobInput 只读现有数据,不改待办日期和时间", () => {
    const todo = briefTodo({ goalId: sampleGoal().id });
    const before = structuredClone(todo);
    const input = buildBriefJobInput({
      jobId: "j_buildbrief01",
      today: BRIEF_TODAY,
      todo,
      watches: [briefWatch(todo.id, { createdAt: "2026-12-05T00:00:00.000Z" }), briefWatch(todo.id, { id: "w_later0000001", createdAt: "2026-12-10T00:00:00.000Z" })],
      goals: [sampleGoal()],
      rules: DEFAULT_RULES,
    });
    expect(input?.query).toBe("Anthropic 产品经理招聘");
    expect(input?.todo.title).toBe(todo.title);
    expect(input?.todo.date).toBe(todo.date);
    expect(todo).toEqual(before);
  });

  it("AC-9: 第一次写好速览时要出 ready 卡;已有资料时不再出卡", () => {
    expect(shouldCreateReadySuggestion(null)).toBe(true);
    expect(shouldCreateReadySuggestion(briefMaterial("t_brief0000001"))).toBe(false);
  });
});