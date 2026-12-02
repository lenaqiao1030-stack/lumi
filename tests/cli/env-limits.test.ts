import { describe, expect, it } from "vitest";
import {
  agentEventSchema,
  DEFAULT_LIMITS,
  LIMIT_CAPS,
  type AgentEvent,
  type Limits,
} from "../../src/agent/index.js";
import { CLI_LIMITS, readLimits, runCli, type CliDeps } from "../../src/cli/run.js";
import { FakeModelClient, textResponse } from "../helpers/fake-model.js";

const DURATION_CAP_SECONDS = LIMIT_CAPS.maxDurationMs / 1000;

function validEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: "llm-test-key",
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: "search-test-key",
    ...overrides,
  };
}

function range(name: string, cap: number): string {
  return `${name} 必须是 1 到 ${cap} 之间的整数`;
}

function configError(parts: readonly string[]): string {
  return `配置错误: ${parts.join("; ")}\n`;
}

function withoutTrace(stderr: string): string {
  return stderr.split("\n").filter((line) => !line.startsWith("trace:")).join("\n");
}

async function runQuestion(
  env: Record<string, string | undefined>,
  argv: readonly string[] = ["问题"],
  model = new FakeModelClient([textResponse("回答 https://example.com/a")]),
) {
  const events: AgentEvent[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  let fetchCount = 0;
  const deps: CliDeps = {
    env,
    stdout: (text) => {
      stdout.push(text);
    },
    stderr: (text) => {
      stderr.push(text);
    },
    writeTrace: (_runId, line) => {
      events.push(agentEventSchema.parse(JSON.parse(line) as unknown));
    },
    fetchImpl: async () => {
      fetchCount += 1;
      return new Response("正文", { status: 200, headers: { "content-type": "text/plain" } });
    },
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
  const code = await runCli([...argv], deps);
  return { code, stdout: stdout.join(""), stderr: stderr.join(""), events, fetchCount, model };
}

function startedLimits(events: readonly AgentEvent[]) {
  const started = events[0];
  if (started === undefined || started.type !== "run_started") {
    throw new Error("run_started missing");
  }
  return started.limits;
}

describe("CLI env limits", () => {
  it("AC-1: 四个变量都不设时 runAgent 收到的上限等于 CLI_LIMITS,run_started 同样如此", async () => {
    expect(CLI_LIMITS).toEqual({
      maxTurns: 8,
      maxToolCalls: 16,
      maxTotalTokens: 200_000,
      maxDurationMs: 300_000,
    });
    const blank = {
      LUMI_MAX_TURNS: "   ",
      LUMI_MAX_TOOL_CALLS: "\n",
      LUMI_MAX_TOTAL_TOKENS: "\t",
      LUMI_MAX_DURATION_SECONDS: "",
    };
    expect(readLimits({})).toEqual({ ok: true, limits: CLI_LIMITS });
    expect(readLimits(blank)).toEqual({ ok: true, limits: CLI_LIMITS });

    const unset = await runQuestion(validEnv());
    const whitespace = await runQuestion(validEnv(blank));
    expect(unset.code).toBe(0);
    expect(unset.model.requests).toHaveLength(1);
    expect(startedLimits(unset.events)).toEqual(CLI_LIMITS);
    expect(whitespace.code).toBe(0);
    expect(startedLimits(whitespace.events)).toEqual(CLI_LIMITS);
  });

  it("AC-2: 每个变量单独设置时只覆盖对应一项,时长按秒换算,首尾空白被忽略", async () => {
    const individuals: Array<{ env: Record<string, string>; expected: Limits }> = [
      { env: { LUMI_MAX_TURNS: "\t4\n" }, expected: { ...CLI_LIMITS, maxTurns: 4 } },
      { env: { LUMI_MAX_TOOL_CALLS: "0009" }, expected: { ...CLI_LIMITS, maxToolCalls: 9 } },
      { env: { LUMI_MAX_TOTAL_TOKENS: "123456" }, expected: { ...CLI_LIMITS, maxTotalTokens: 123_456 } },
      { env: { LUMI_MAX_DURATION_SECONDS: "  600  " }, expected: { ...CLI_LIMITS, maxDurationMs: 600_000 } },
    ];
    for (const item of individuals) {
      expect(readLimits(item.env)).toEqual({ ok: true, limits: item.expected });
      const result = await runQuestion(validEnv(item.env));
      expect(result.code).toBe(0);
      expect(result.model.requests).toHaveLength(1);
      expect(startedLimits(result.events)).toEqual(item.expected);
      const visible = `${result.stdout}${withoutTrace(result.stderr)}`;
      for (const value of Object.values(item.env)) expect(visible).not.toContain(value);
    }

    const combined = {
      LUMI_MAX_TURNS: "4",
      LUMI_MAX_TOOL_CALLS: "9",
      LUMI_MAX_TOTAL_TOKENS: "123456",
      LUMI_MAX_DURATION_SECONDS: "600",
    };
    const combinedLimits = { maxTurns: 4, maxToolCalls: 9, maxTotalTokens: 123_456, maxDurationMs: 600_000 };
    expect(readLimits(combined)).toEqual({ ok: true, limits: combinedLimits });
    const together = await runQuestion(validEnv(combined));
    expect(startedLimits(together.events)).toEqual(combinedLimits);
    expect(`${together.stdout}${withoutTrace(together.stderr)}`).not.toContain("123456");

    expect(readLimits({
      LUMI_MAX_TURNS: String(LIMIT_CAPS.maxTurns),
      LUMI_MAX_TOOL_CALLS: String(LIMIT_CAPS.maxToolCalls),
      LUMI_MAX_TOTAL_TOKENS: String(LIMIT_CAPS.maxTotalTokens),
      LUMI_MAX_DURATION_SECONDS: String(DURATION_CAP_SECONDS),
    })).toEqual({
      ok: true,
      limits: {
        maxTurns: LIMIT_CAPS.maxTurns,
        maxToolCalls: LIMIT_CAPS.maxToolCalls,
        maxTotalTokens: LIMIT_CAPS.maxTotalTokens,
        maxDurationMs: LIMIT_CAPS.maxDurationMs,
      },
    });
    expect(readLimits({ LUMI_MAX_TURNS: "1" })).toEqual({
      ok: true,
      limits: { ...CLI_LIMITS, maxTurns: 1 },
    });
  });

  it("AC-3: 非法值按配置错误退出且不调用模型、不发请求,多个非法一次列出", async () => {
    const model = new FakeModelClient([textResponse("不应出现")]);
    const cases: Array<[Record<string, string>, string[]]> = [
      [{ LUMI_MAX_TURNS: "0" }, [range("LUMI_MAX_TURNS", LIMIT_CAPS.maxTurns)]],
      [{ LUMI_MAX_TURNS: "  0  " }, [range("LUMI_MAX_TURNS", LIMIT_CAPS.maxTurns)]],
      [{ LUMI_MAX_TOOL_CALLS: "-1" }, [range("LUMI_MAX_TOOL_CALLS", LIMIT_CAPS.maxToolCalls)]],
      [{ LUMI_MAX_TOTAL_TOKENS: "1.5" }, [range("LUMI_MAX_TOTAL_TOKENS", LIMIT_CAPS.maxTotalTokens)]],
      [{ LUMI_MAX_DURATION_SECONDS: "abc" }, [range("LUMI_MAX_DURATION_SECONDS", DURATION_CAP_SECONDS)]],
      [{ LUMI_MAX_TURNS: "1e3" }, [range("LUMI_MAX_TURNS", LIMIT_CAPS.maxTurns)]],
      [{ LUMI_MAX_TURNS: String(LIMIT_CAPS.maxTurns + 1) }, [range("LUMI_MAX_TURNS", LIMIT_CAPS.maxTurns)]],
      [
        { LUMI_MAX_TOOL_CALLS: String(LIMIT_CAPS.maxToolCalls + 1) },
        [range("LUMI_MAX_TOOL_CALLS", LIMIT_CAPS.maxToolCalls)],
      ],
      [
        { LUMI_MAX_TOTAL_TOKENS: String(LIMIT_CAPS.maxTotalTokens + 1) },
        [range("LUMI_MAX_TOTAL_TOKENS", LIMIT_CAPS.maxTotalTokens)],
      ],
      [
        { LUMI_MAX_DURATION_SECONDS: String(DURATION_CAP_SECONDS + 1) },
        [range("LUMI_MAX_DURATION_SECONDS", DURATION_CAP_SECONDS)],
      ],
      [
        { LUMI_MAX_TURNS: "0", LUMI_MAX_TOOL_CALLS: "-1", LUMI_MAX_TOTAL_TOKENS: "1.5", LUMI_MAX_DURATION_SECONDS: "abc" },
        [
          range("LUMI_MAX_TURNS", LIMIT_CAPS.maxTurns),
          range("LUMI_MAX_TOOL_CALLS", LIMIT_CAPS.maxToolCalls),
          range("LUMI_MAX_TOTAL_TOKENS", LIMIT_CAPS.maxTotalTokens),
          range("LUMI_MAX_DURATION_SECONDS", DURATION_CAP_SECONDS),
        ],
      ],
      [
        { LUMI_MAX_TURNS: "4", LUMI_MAX_TOOL_CALLS: "1e3", LUMI_MAX_TOTAL_TOKENS: "abc" },
        [
          range("LUMI_MAX_TOOL_CALLS", LIMIT_CAPS.maxToolCalls),
          range("LUMI_MAX_TOTAL_TOKENS", LIMIT_CAPS.maxTotalTokens),
        ],
      ],
    ];

    for (const [env, parts] of cases) {
      const message = configError(parts);
      expect(readLimits(env)).toEqual({ ok: false, message: message.trimEnd() });
      const result = await runQuestion(validEnv(env), ["问题"], model);
      expect(result.code).toBe(2);
      expect(result.stderr).toBe(message);
      expect(result.stdout).toBe("");
      expect(result.events).toHaveLength(0);
      expect(result.fetchCount).toBe(0);
      for (const value of Object.values(env)) {
        if (!message.includes(value)) expect(result.stderr).not.toContain(value);
      }
    }
    expect(model.requests).toHaveLength(0);
  });

  it("AC-4: --help 输出包含四个变量名及默认值", async () => {
    const model = new FakeModelClient([textResponse("不应出现")]);
    const result = await runQuestion({}, ["--help"], model);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("LUMI_MAX_TURNS");
    expect(result.stdout).toContain("默认 8 轮");
    expect(result.stdout).toContain("LUMI_MAX_TOOL_CALLS");
    expect(result.stdout).toContain("默认 16 次");
    expect(result.stdout).toContain("LUMI_MAX_TOTAL_TOKENS");
    expect(result.stdout).toContain("默认 200000 token");
    expect(result.stdout).toContain("LUMI_MAX_DURATION_SECONDS");
    expect(result.stdout).toContain("默认 300 秒");
    expect(model.requests).toHaveLength(0);
    expect(result.fetchCount).toBe(0);
  });

  it("AC-5: DEFAULT_LIMITS 与 LIMIT_CAPS 不变,maxTotalTokens 仍为 50000", () => {
    expect(DEFAULT_LIMITS).toEqual({
      maxTurns: 8,
      maxToolCalls: 16,
      maxTotalTokens: 50_000,
      maxDurationMs: 120_000,
    });
    expect(LIMIT_CAPS).toEqual({
      maxTurns: 100,
      maxToolCalls: 200,
      maxTotalTokens: 2_000_000,
      maxDurationMs: 1_800_000,
    });
    expect(DEFAULT_LIMITS.maxTotalTokens).toBe(50_000);
  });
});
