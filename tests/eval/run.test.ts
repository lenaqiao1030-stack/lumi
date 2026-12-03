import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { runWriterEval, type WriterCase } from "../../src/eval/index.js";

const SECRET = "sk-eval-secret-7731";

function oneCase(): WriterCase {
  return {
    id: "leak",
    description: "虚构",
    date: "2026-12-02",
    materials: [
      { url: "https://a.example/a", title: "甲", text: "正文甲" },
      { url: "https://b.example/b", title: "乙", text: "正文乙" },
      { url: "https://c.example/c", title: "丙", text: "正文丙" },
    ],
    expect: { minCards: 1 },
  };
}

describe("runWriterEval", () => {
  it("AC-10: 结果文件和终端输出不出现注入的密钥", async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const files = new Map<string, string>();
    const model: ModelClient = {
      async complete() {
        throw new Error(`调用失败 ${SECRET} ${JSON.stringify(SECRET)}`);
      },
    };
    const code = await runWriterEval({
      readFile: () => JSON.stringify([oneCase()]),
      writeFile: (path, content) => {
        files.set(path, content);
      },
      stdout: (text) => {
        stdout.push(text);
      },
      stderr: (text) => {
        stderr.push(text);
      },
      now: () => new Date(2026, 11, 3, 15, 35, 0),
      model,
      signal: new AbortController().signal,
      userId: "me",
      modelName: "kimi-test",
      secrets: [SECRET],
    });
    const output = `${stdout.join("")}\n${stderr.join("")}\n${[...files.values()].join("\n")}`;
    expect(code).toBe(1);
    expect(output).not.toContain(SECRET);
    expect(output).toContain("***");
    expect(files.size).toBe(1);
  });
});
