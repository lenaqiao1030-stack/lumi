import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, parseRules } from "../../src/pa/rules.js";

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      found.push(...sourceFiles(path));
    } else if (entry.endsWith(".ts")) {
      found.push(path);
    }
  }
  return found;
}

describe("rules", () => {
  it("AC-9: 文件不存在时返回默认规则;JSON 无法解析时 invalidKeys 为 *", () => {
    const parsed = parseRules(null);
    expect(parsed.invalidKeys).toEqual([]);
    expect(parsed.rules).toEqual(DEFAULT_RULES);
    parsed.rules.watch.autoMax = 1;
    parsed.rules.watch.blockedCategories.push("work");
    expect(DEFAULT_RULES.watch.autoMax).toBe(20);
    expect(DEFAULT_RULES.watch.blockedCategories).toEqual(["health", "money", "relationship"]);
    expect(parseRules("{")).toEqual({ rules: DEFAULT_RULES, invalidKeys: ["*"] });
  });

  it("AC-10: 合法叶子保留,不合法叶子回退默认并记名,未知键忽略", () => {
    const parsed = parseRules('{"watch":{"autoMax":5,"checkAt":"9点"},"decide":{"dailyMax":-1},"foo":1}');
    expect(parsed.rules.watch.autoMax).toBe(5);
    expect(parsed.rules.watch.checkAt).toBe("09:00");
    expect(parsed.rules.watch.defaultDays).toBe(14);
    expect(parsed.rules.decide.dailyMax).toBe(10);
    expect(parsed.rules.timers.scanSeconds).toBe(30);
    expect(parsed.rules.cost.dailyTokenCap).toBeNull();
    expect(parsed.invalidKeys).toHaveLength(2);
    expect(parsed.invalidKeys).toEqual(expect.arrayContaining(["watch.checkAt", "decide.dailyMax"]));
  });

  it("AC-11: cost.dailyTokenCap 接受 null 与正整数,0 回退默认并记入 invalidKeys", () => {
    const nulled = parseRules('{"cost":{"dailyTokenCap":null}}');
    expect(nulled.rules.cost.dailyTokenCap).toBeNull();
    expect(nulled.invalidKeys).toEqual([]);

    const capped = parseRules('{"cost":{"dailyTokenCap":50000}}');
    expect(capped.rules.cost.dailyTokenCap).toBe(50000);
    expect(capped.invalidKeys).toEqual([]);

    const zero = parseRules('{"cost":{"dailyTokenCap":0}}');
    expect(zero.rules.cost.dailyTokenCap).toBeNull();
    expect(zero.invalidKeys).toEqual(["cost.dailyTokenCap"]);

    const repair = parseRules('{"model":{"repairRetries":0},"list":{"weekday":0}}');
    expect(repair.rules.model.repairRetries).toBe(0);
    expect(repair.rules.list.weekday).toBe(0);
    expect(repair.invalidKeys).toEqual([]);

    const outOfRange = parseRules('{"model":{"repairRetries":4},"list":{"weekday":7}}');
    expect(outOfRange.rules.model.repairRetries).toBe(1);
    expect(outOfRange.rules.list.weekday).toBe(1);
    expect(outOfRange.invalidKeys).toHaveLength(2);
    expect(outOfRange.invalidKeys).toEqual(expect.arrayContaining(["model.repairRetries", "list.weekday"]));
  });

  it("AC-14: pa、store、schema 与 rules 不引用模型、不发网络请求、不读环境变量", () => {
    const files = [...sourceFiles("src/pa"), ...sourceFiles("src/store"), "src/schemas/pa.ts"];
    expect(files.some((file) => file.endsWith(`${join("pa", "rules.ts")}`))).toBe(true);
    const forbidden = [
      /process\.env/,
      /\bfetch\s*\(/,
      /from ["']node:https?["']/,
      /from ["']node:net["']/,
      /from ["'][^"']*\/model(?:\/|["'])/,
    ];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const pattern of forbidden) {
        expect(text, file).not.toMatch(pattern);
      }
    }
  });
});
