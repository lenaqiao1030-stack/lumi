import { describe, expect, it } from "vitest";
import { agentEventSchema, DEFAULT_LIMITS, type AgentEvent } from "../../src/agent/index.js";
import { CLI_LIMITS, runCli, type CliDeps } from "../../src/cli/run.js";
import { FakeModelClient, textResponse } from "../helpers/fake-model.js";

function validEnv(): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: "llm-test-key",
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: "search-test-key",
  };
}

async function runQuestion(model: FakeModelClient): Promise<{ code: number; events: AgentEvent[] }> {
  const events: AgentEvent[] = [];
  const deps: CliDeps = {
    env: validEnv(),
    stdout: () => undefined,
    stderr: () => undefined,
    writeTrace: (_runId, line) => {
      events.push(agentEventSchema.parse(JSON.parse(line) as unknown));
    },
    fetchImpl: async () => new Response("正文", { status: 200, headers: { "content-type": "text/plain" } }),
    resolveHost: async () => ["1.1.1.1"],
    signal: new AbortController().signal,
    now: () => new Date(2026, 10, 30, 12, 0, 0),
    model,
    searchProvider: {
      async search() {
        return [{ title: "标题", url: "https://example.com/a", snippet: "摘要" }];
      },
    },
  };
  const code = await runCli(["问题"], deps);
  return { code, events };
}

describe("CLI duration limit", () => {
  it("AC-1: runAgent 收到的 limits 中 maxDurationMs 为 300_000,其余三项等于 DEFAULT_LIMITS,run_started 同样如此", async () => {
    expect(CLI_LIMITS).toEqual({
      maxTurns: DEFAULT_LIMITS.maxTurns,
      maxToolCalls: DEFAULT_LIMITS.maxToolCalls,
      maxTotalTokens: DEFAULT_LIMITS.maxTotalTokens,
      maxDurationMs: 300_000,
    });

    const model = new FakeModelClient([textResponse("回答 https://example.com/a")]);
    const result = await runQuestion(model);
    expect(result.code).toBe(0);
    expect(model.requests).toHaveLength(1);

    const started = result.events[0];
    expect(started?.type).toBe("run_started");
    if (started === undefined || started.type !== "run_started") {
      throw new Error("run_started missing");
    }
    expect(started.limits.maxDurationMs).toBe(300_000);
    expect(started.limits.maxTurns).toBe(DEFAULT_LIMITS.maxTurns);
    expect(started.limits.maxToolCalls).toBe(DEFAULT_LIMITS.maxToolCalls);
    expect(started.limits.maxTotalTokens).toBe(DEFAULT_LIMITS.maxTotalTokens);
    expect(started.limits).toEqual(CLI_LIMITS);
  });

  it("AC-2: DEFAULT_LIMITS 本身不变,maxDurationMs 仍为 120_000", () => {
    expect(DEFAULT_LIMITS).toEqual({
      maxTurns: 8,
      maxToolCalls: 16,
      maxTotalTokens: 50_000,
      maxDurationMs: 120_000,
    });
    expect(CLI_LIMITS).not.toBe(DEFAULT_LIMITS);
  });
});
