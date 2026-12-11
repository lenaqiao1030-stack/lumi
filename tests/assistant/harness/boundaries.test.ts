import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return found;
  }
  for (const entry of entries) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      found.push(...sourceFiles(path));
    } else if (entry.endsWith(".ts")) {
      found.push(path);
    }
  }
  return found;
}

describe("harness boundaries", () => {
  it("AC-30: harness 源码不读环境变量不写文件,且 pa 边界约束仍成立", () => {
    const harnessFiles = sourceFiles("src/assistant/harness");
    expect(harnessFiles.length).toBeGreaterThan(0);
    const harnessForbidden = [/process\.env/, /from ["']node:fs["']/, /\bwriteFile\b/, /\bappendFile\b/];
    for (const file of harnessFiles) {
      const text = readFileSync(file, "utf8");
      for (const pattern of harnessForbidden) {
        expect(text, file).not.toMatch(pattern);
      }
    }

    const paFiles = [
      ...sourceFiles("src/pa"),
      ...sourceFiles("src/store"),
      "src/schemas/pa.ts",
    ];
    const paForbidden = [
      /process\.env/,
      /\bfetch\s*\(/,
      /from ["']node:https?["']/,
      /from ["']node:net["']/,
      /from ["'][^"']*\/model(?:\/|["'])/,
    ];
    for (const file of paFiles) {
      const text = readFileSync(file, "utf8");
      for (const pattern of paForbidden) {
        expect(text, file).not.toMatch(pattern);
      }
    }
  });
});