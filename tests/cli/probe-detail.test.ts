import { describe, expect, it } from "vitest";
import { cleanDetail } from "../../src/assistant/harness/trace.js";
import { runCli, type CliDeps } from "../../src/cli/run.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { fetchTool, searchTool, textStep } from "../helpers/harness-test-kit.js";

const PAGE_URL = "https://jobs.example/northwind";
const LLM_KEY = "llm-test-key";

function validEnv(): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: LLM_KEY,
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

function nonEmptyStdoutLines(stdoutText: string): string[] {
  return stdoutText.split("\n").filter((line) => line.length > 0);
}

function resultTraceRecord(traces: ProbeRun["traces"]): Record<string, unknown> | undefined {
  for (const row of traces) {
    const parsed = JSON.parse(row.line) as { type?: string };
    if (parsed.type === "result") return parsed as Record<string, unknown>;
  }
  return undefined;
}

describe("probe failure detail (P-16)", () => {
  it('AC-1: 研究员第 2 轮 HTTP 429 时退出码 1 且 stdout 依次含失败说明、原因行与 trace 路径', async () => {
    const model = new FakeModelClient([
      searchTool("t1", "Northwind 招聘"),
      () => {
        throw new Error("HTTP 429: rate limited");
      },
    ]);
    const result = await runProbe(["probe", "Northwind 招聘"], model);
    expect(result.code).toBe(1);

    const lines = nonEmptyStdoutLines(result.stdoutText);
    const failIdx = lines.findIndex((line) => line.includes("检索失败了,没有查完。"));
    const reasonIdx = lines.findIndex(
      (line) => line.startsWith("原因:") && line.includes("HTTP 429: rate limited"),
    );
    const traceIdx = lines.findIndex((line) => line.startsWith("trace:runs/probe-"));
    expect(failIdx).toBeGreaterThanOrEqual(0);
    expect(reasonIdx).toBeGreaterThan(failIdx);
    expect(traceIdx).toBeGreaterThan(reasonIdx);
  });

  it("AC-3: 错误原文含模型密钥时 stdout 与 trace 脱敏为 ***", async () => {
    const model = new FakeModelClient([
      searchTool("t1", "Northwind 招聘"),
      () => {
        throw new Error(`Unauthorized bearer ${LLM_KEY}`);
      },
    ]);
    const result = await runProbe(["probe", "Northwind 招聘"], model);
    expect(result.code).toBe(1);

    const blob = `${result.stdoutText}\n${result.traces.map((t) => t.line).join("\n")}`;
    expect(blob).not.toContain(LLM_KEY);
    expect(blob).toContain("***");

    const reasonLine = nonEmptyStdoutLines(result.stdoutText).find((line) => line.startsWith("原因:"));
    expect(reasonLine).toBeDefined();
    expect(reasonLine).toContain("***");
  });

  it("AC-4: 超长多行错误时 stdout 原因行与 trace detail 同为 cleanDetail 结果", async () => {
    const raw = `${"段落".repeat(120)}\n${"x\r\n".repeat(80)}${"尾".repeat(50)}`;
    const expected = cleanDetail(raw);

    const model = new FakeModelClient([
      searchTool("t1", "Northwind 招聘"),
      () => {
        throw new Error(raw);
      },
    ]);
    const result = await runProbe(["probe", "Northwind 招聘"], model);
    expect(result.code).toBe(1);

    const reasonLine = nonEmptyStdoutLines(result.stdoutText).find((line) => line.startsWith("原因:"));
    expect(reasonLine).toBe(`原因:${expected}`);

    const resultRecord = resultTraceRecord(result.traces);
    expect(resultRecord?.detail).toBe(expected);
    expect(String(resultRecord?.detail)).not.toMatch(/[\n\r]/);
    expect(Array.from(String(resultRecord?.detail)).length).toBe(500);
  });

  it("AC-5: 来源不匹配时 stdout 与 trace detail 含 unknownIds", async () => {
    const model = new FakeModelClient([
      searchTool("t1", "Northwind 招聘"),
      fetchTool("f1", PAGE_URL),
      textStep("研究结束"),
      textStep(JSON.stringify({ body: "假来源[s9]" })),
    ]);
    const result = await runProbe(["probe", "Northwind 招聘"], model);
    expect(result.code).toBe(1);

    const reasonLine = nonEmptyStdoutLines(result.stdoutText).find((line) => line.startsWith("原因:"));
    expect(reasonLine).toBeDefined();
    expect(reasonLine).toContain("unknownIds");

    const resultRecord = resultTraceRecord(result.traces);
    expect(String(resultRecord?.detail)).toContain("unknownIds");
  });

  it("AC-6: 成功时 stdout 不含原因行且 trace result.detail 为 null", async () => {
    const model = new FakeModelClient([
      searchTool("t1", "Northwind 招聘"),
      fetchTool("f1", PAGE_URL),
      textStep("研究结束"),
      textStep(JSON.stringify({ body: "招人[s1]" })),
    ]);
    const result = await runProbe(["probe", "Northwind 招聘"], model);
    expect(result.code).toBe(0);
    expect(result.stdoutText).not.toContain("原因:");

    const resultRecord = resultTraceRecord(result.traces);
    expect(resultRecord?.ok).toBe(true);
    expect(resultRecord?.detail).toBeNull();
  });
});