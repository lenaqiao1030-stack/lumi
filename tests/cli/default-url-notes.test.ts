import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { defaultUrlNotes, runCli, type CliDeps } from "../../src/cli/run.js";
import { textResponse } from "../helpers/fake-model.js";

const LLM_NOTE = "没有设置 LUMI_LLM_BASE_URL,正在用默认地址 https://api.moonshot.ai/v1。";
const SEARCH_NOTE = "没有设置 LUMI_SEARCH_BASE_URL,正在用默认地址 https://api.moonshot.ai/v1。";
const LLM_URL = "https://llm.example/v1";
const SEARCH_URL = "https://search.example/v1";

function completeEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: "llm-test-key",
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: "search-test-key",
    ...overrides,
  };
}

function depsFor(env: Record<string, string | undefined>, stderr: string[]): CliDeps {
  const model: ModelClient = {
    async complete() {
      return textResponse("结束");
    },
  };
  return {
    env,
    stdout: () => {},
    stderr: (text) => {
      stderr.push(text);
    },
    writeTrace: () => {},
    fetchImpl: async () => new Response("正文", { status: 200, headers: { "content-type": "text/plain" } }),
    resolveHost: async () => ["127.0.0.1"],
    signal: AbortSignal.abort(),
    now: () => new Date(2026, 11, 16, 8, 0, 0),
    model,
    searchProvider: {
      async search() {
        return [];
      },
    },
    readFile: () => null,
    writeFile: () => {},
    listen: async () => ({ close: async () => {} }),
  };
}

describe("默认接口地址提示", () => {
  it("AC-6: 两个地址都没设置时返回两行;只设置模型地址时只返回搜索那一行;都设置时为空;空白当作没设置", () => {
    expect(defaultUrlNotes({})).toEqual([LLM_NOTE, SEARCH_NOTE]);
    expect(defaultUrlNotes({ LUMI_LLM_BASE_URL: undefined, LUMI_SEARCH_BASE_URL: undefined })).toEqual([
      LLM_NOTE,
      SEARCH_NOTE,
    ]);
    expect(defaultUrlNotes({ LUMI_LLM_BASE_URL: LLM_URL })).toEqual([SEARCH_NOTE]);
    expect(defaultUrlNotes({ LUMI_LLM_BASE_URL: LLM_URL, LUMI_SEARCH_BASE_URL: SEARCH_URL })).toEqual([]);
    expect(defaultUrlNotes({ LUMI_LLM_BASE_URL: "   ", LUMI_SEARCH_BASE_URL: " \t\n " })).toEqual([
      LLM_NOTE,
      SEARCH_NOTE,
    ]);
    expect(defaultUrlNotes({ LUMI_LLM_BASE_URL: " ", LUMI_SEARCH_BASE_URL: SEARCH_URL })).toEqual([LLM_NOTE]);
  });

  it("AC-7: serve、probe、daily 没设置 LUMI_LLM_BASE_URL 时 stderr 含提示,设置了就不含", async () => {
    const commands: string[][] = [["serve"], ["probe", "查询"], ["daily"]];
    for (const argv of commands) {
      const missing: string[] = [];
      await runCli(argv, depsFor(completeEnv(), missing));
      expect(missing.join("")).toContain(LLM_NOTE);

      const set: string[] = [];
      await runCli(argv, depsFor(completeEnv({ LUMI_LLM_BASE_URL: LLM_URL }), set));
      expect(set.join("")).not.toContain("没有设置 LUMI_LLM_BASE_URL");
    }
  });

  it("AC-7: 缺密钥时 serve、probe、daily 只打印原来的错误", async () => {
    const commands: string[][] = [["serve"], ["probe", "查询"], ["daily"]];
    for (const argv of commands) {
      const stderr: string[] = [];
      await runCli(argv, depsFor({}, stderr));
      const text = stderr.join("");
      expect(text).toContain("缺少必填环境变量");
      expect(text).not.toContain("没有设置 LUMI_LLM_BASE_URL");
      expect(text).not.toContain("没有设置 LUMI_SEARCH_BASE_URL");
    }
  });
});
