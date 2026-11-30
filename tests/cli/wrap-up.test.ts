import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { runCli, SYSTEM_PROMPT, type CliDeps } from "../../src/cli/run.js";
import type { SearchProvider } from "../../src/tools/index.js";
import { FakeModelClient, textResponse, toolResponse } from "../helpers/fake-model.js";

const INSTRUCTION =
  "已达到本次运行的工具调用或轮数上限,不能再调用工具。请只根据上面已经取得的材料,用中文给出你能给出的最好回答,每个结论后附来源链接,并在开头用一句话说明资料可能不完整。";
const PROGRESS = "收尾:不再调用工具,用已有材料作答";

function linesOf(chunks: readonly string[]): string[] {
  return chunks.join("").split("\n").filter((line) => line.length > 0);
}

function validEnv(): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: "llm-test-key",
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: "search-test-key",
  };
}

async function run(argv: string[], options: { model?: ModelClient; now: () => Date; signal?: AbortSignal }) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const searchProvider: SearchProvider = {
    async search() {
      return [{ title: "标题", url: "https://example.com/a", snippet: "摘要" }];
    },
  };
  const deps: CliDeps = {
    env: validEnv(),
    stdout: (text) => {
      stdout.push(text);
    },
    stderr: (text) => {
      stderr.push(text);
    },
    writeTrace: () => undefined,
    fetchImpl: async () => new Response("正文", { status: 200, headers: { "content-type": "text/plain" } }),
    resolveHost: async () => ["1.1.1.1"],
    signal: options.signal ?? new AbortController().signal,
    now: options.now,
    model: options.model ?? new FakeModelClient([textResponse("直接回答 https://example.com/a")]),
    searchProvider,
  };
  const code = await runCli(argv, deps);
  return {
    code,
    stdoutText: stdout.join(""),
    stderrText: stderr.join(""),
    stderrLines: linesOf(stderr),
    model: deps.model,
  };
}

describe("runCli date and wrap-up", () => {
  it("AC-7: 系统提示在 M0-05 常量后追加注入时钟的日期和中文星期", async () => {
    const cases = [
      {
        now: new Date(2026, 10, 30, 8, 0, 0),
        line: "今天是 2026-11-30(星期一)。搜索时以这个日期为准,不要用你训练数据里的日期。",
      },
      {
        now: new Date(2026, 0, 4, 0, 30, 0),
        line: "今天是 2026-01-04(星期日)。搜索时以这个日期为准,不要用你训练数据里的日期。",
      },
      {
        now: new Date(2024, 1, 29, 23, 0, 0),
        line: "今天是 2024-02-29(星期四)。搜索时以这个日期为准,不要用你训练数据里的日期。",
      },
    ];
    expect(SYSTEM_PROMPT).not.toContain("今天是");
    for (const item of cases) {
      const model = new FakeModelClient([textResponse("好")]);
      const result = await run(["问题"], { model, now: () => item.now });
      expect(result.code).toBe(0);
      expect(model.requests[0]?.system).toBe(`${SYSTEM_PROMPT}\n${item.line}`);
    }
  });

  it("AC-8: 撞到最大轮数时传入收尾指令,stderr 先出现进度行再出现原因行,回答在 stdout,退出码 1", async () => {
    const answer = "资料可能不完整。已有结论 https://example.com/a";
    const model = new FakeModelClient([
      ...Array.from({ length: 8 }, (_, index) =>
        toolResponse([{ id: `c${index}`, name: "web_search", input: { query: "q" } }]),
      ),
      textResponse(answer),
    ]);
    const result = await run(["问题"], { model, now: () => new Date(2026, 10, 30, 12, 0, 0) });
    const wrap = model.requests.at(-1);
    expect(model.requests).toHaveLength(9);
    expect(wrap?.tools).toEqual([]);
    expect(wrap?.messages.at(-1)).toEqual({ role: "user", content: INSTRUCTION });
    expect(result.stdoutText).toBe(`${answer}\n`);
    expect(result.stderrText).not.toContain(answer);
    const progressAt = result.stderrLines.indexOf(PROGRESS);
    const reasonAt = result.stderrLines.indexOf("达到最大轮数,以下是根据已有材料的回答");
    expect(progressAt).toBeGreaterThanOrEqual(0);
    expect(reasonAt).toBeGreaterThan(progressAt);
    expect(result.stderrText).not.toContain("达到最大轮数,以下是已有结果");
    expect(result.stderrLines.at(-1)).toMatch(/^trace:runs\/.+\.jsonl$/);
    expect(result.code).toBe(1);
  });

  it("AC-8: 撞到工具调用上限时原因行改用上限名,退出码仍为 1;直接答完则不收尾且退出码 0", async () => {
    const answer = "根据已搜到的页面 https://example.com/a";
    const calls = [
      ...Array.from({ length: 16 }, (_, index) => ({
        id: `c${index}`,
        name: "web_search",
        input: { query: "q" },
      })),
      { id: "overflow", name: "web_search", input: { query: "more" } },
    ];
    const model = new FakeModelClient([toolResponse(calls), textResponse(answer)]);
    const limited = await run(["问题"], { model, now: () => new Date(2026, 10, 30, 12, 0, 0) });
    expect(model.requests).toHaveLength(2);
    expect(model.requests[1]?.tools).toEqual([]);
    expect(model.requests[1]?.messages.at(-1)).toEqual({ role: "user", content: INSTRUCTION });
    expect(limited.stdoutText).toBe(`${answer}\n`);
    const progressAt = limited.stderrLines.indexOf(PROGRESS);
    const reasonAt = limited.stderrLines.indexOf("达到工具调用上限,以下是根据已有材料的回答");
    expect(progressAt).toBeGreaterThanOrEqual(0);
    expect(reasonAt).toBeGreaterThan(progressAt);
    expect(limited.stderrText).toContain("16 次工具");
    expect(limited.stderrText).not.toContain("达到工具调用上限,以下是已有结果");
    expect(limited.code).toBe(1);

    const done = await run(["问题"], { now: () => new Date(2026, 10, 30, 12, 0, 0) });
    expect(done.code).toBe(0);
    expect(done.stdoutText).toBe("直接回答 https://example.com/a\n");
    expect(done.stderrText).not.toContain(PROGRESS);
    expect(done.stderrText).not.toContain("以下是根据已有材料的回答");
  });
});
