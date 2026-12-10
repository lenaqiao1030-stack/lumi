import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { newId } from "../../src/pa/index.js";
import { goalSchema } from "../../src/schemas/index.js";
import { createMemoryStore } from "../../src/store/index.js";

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

describe("boundaries", () => {
  it("AC-12: 新增代码不调用模型、不发网络请求、不读环境变量", () => {
    expect(typeof newId).toBe("function");
    expect(typeof goalSchema.safeParse).toBe("function");
    expect(typeof createMemoryStore).toBe("function");
    const files = [
      ...sourceFiles("src/pa"),
      ...sourceFiles("src/store"),
      "src/schemas/pa.ts",
    ];
    const forbidden = [
      /process\.env/,
      /\bfetch\s*\(/,
      /from ["']node:https?["']/,
      /from ["']node:net["']/,
      /from ["'][^"']*\/model(?:\/|["'])/,
    ];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const pattern of forbidden) {
        expect(text, file).not.toMatch(pattern);
      }
    }
  });
});
