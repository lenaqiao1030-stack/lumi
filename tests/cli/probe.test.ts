import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runCli, type CliDeps } from "../../src/cli/run.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { fetchTool, searchTool, textStep } from "../helpers/harness-test-kit.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const PAGE_URL = "https://jobs.example/northwind";

function validEnv(): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: "llm-test-key",
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: "search-test-key",
  };
}

interface ProbeRun {
  code: number;
  stdoutText: string;
  stderrText: string;
  traces: Array<{ runId: string; line: string }>;
}

async function runProbe(argv: string[], model: FakeModelClient): Promise<ProbeRun> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const traces: Array<{ runId: string; line: string }> = [];
  const deps: CliDeps = {
    env: validEnv(),
    stdout: (text) => {
      stdout.push(text);
    },
    stderr: (text) => {
      stderr.push(text);
    },
    writeTrace: (runId, line) => {
      traces.push({ runId, line });
    },
    fetchImpl: async () =>
      new Response("招聘正文", { status: 200, headers: { "content-type": "text/plain" } }),
    resolveHost: async () => ["1.1.1.1"],
    signal: new AbortController().signal,
    now: () => new Date(2026, 11, 11, 9, 30, 0),
    model,
    searchProvider: {
      async search() {
        return [{ title: "Northwind 招聘", url: PAGE_URL, snippet: "摘要" }];
      },
    },
    readFile: (path) => (path === "data/rules.json" ? null : null),
  };
  const code = await runCli(argv, deps);
  return {
    code,
    stdoutText: stdout.join(""),
    stderrText: stderr.join(""),
    traces,
  };
}

describe("pnpm lumi probe", () => {
  it('AC-27: probe "Northwind 招聘" 成功时退出码 0 且输出进度、body 与 trace 路径', async () => {
    const model = new FakeModelClient([
      searchTool("t1", "Northwind 招聘"),
      fetchTool("f1", PAGE_URL),
      textStep("研究结束"),
      textStep(JSON.stringify({ body: "招人[s1]" })),
    ]);
    const result = await runProbe(["probe", "Northwind 招聘"], model);
    expect(result.code).toBe(0);
    expect(result.stdoutText).toContain("招人[s1]");
    expect(result.stdoutText).toContain(PAGE_URL);
    expect(result.stdoutText).toMatch(/检索:已读 1 个网页/);
    expect(result.stdoutText).toContain("写作");
    expect(result.stdoutText).toMatch(/runs\/probe-/);
    expect(result.traces.some((t) => t.runId.startsWith("probe-"))).toBe(true);
  });

  it("AC-28: 写作引用不存在来源时退出码 1 且不打印 body", async () => {
    const model = new FakeModelClient([
      searchTool("t1", "Northwind 招聘"),
      fetchTool("f1", PAGE_URL),
      textStep("研究结束"),
      textStep(JSON.stringify({ body: "假来源[s9]" })),
    ]);
    const result = await runProbe(["probe", "Northwind 招聘"], model);
    expect(result.code).toBe(1);
    expect(result.stdoutText).not.toContain("假来源[s9]");
    expect(result.stdoutText + result.stderrText).toMatch(/失败|来源|核对/);
  });

  it("AC-29: 查询非法或多参数时退出码 2", async () => {
    const model = new FakeModelClient([textStep("{}")]);
    const empty = await runProbe(["probe", ""], model);
    expect(empty.code).toBe(2);
    const long = await runProbe(["probe", "字".repeat(81)], model);
    expect(long.code).toBe(2);
    const extra = await runProbe(["probe", "a", "b"], model);
    expect(extra.code).toBe(2);
  });

  it("AC-29: pnpm lumi --help 含 probe 一行", async () => {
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
    expect(output).toContain("pnpm lumi probe");
  }, 120_000);
});