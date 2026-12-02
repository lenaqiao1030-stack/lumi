import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const VAR_NAMES = [
  "LUMI_LLM_API_KEY",
  "LUMI_LLM_MODEL",
  "LUMI_LLM_BASE_URL",
  "LUMI_LLM_REASONING_EFFORT",
  "LUMI_SEARCH_API_KEY",
  "LUMI_SEARCH_BASE_URL",
  "LUMI_USER_ID",
];

describe("pnpm lumi", () => {
  it("AC-10: pnpm lumi --help 真实运行,输出用法且退出码 0", async () => {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (key.startsWith("LUMI_")) delete env[key];
    }
    const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      execFile(
        "pnpm",
        ["lumi", "--help"],
        { cwd: root, env, encoding: "utf8", timeout: 120_000 },
        (error, out, err) => {
          if (error) {
            reject(new Error(`${error.message}\n${out}\n${err}`));
            return;
          }
          resolve({ stdout: out, stderr: err });
        },
      );
    });
    const output = `${stdout}\n${stderr}`;
    expect(output).toContain("用法");
    for (const name of VAR_NAMES) expect(output).toContain(name);
  }, 120_000);
});
