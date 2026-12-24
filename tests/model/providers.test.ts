import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Message } from "../../src/agent/index.js";
import { ModelConfigError, createOpenAICompatibleClient, createProviderClient } from "../../src/model/index.js";
import { createRecordingFetch, jsonResponse, parseJsonBody } from "./fetch-recording.js";
import { TEST_API_KEY, defaultChatCompletionBody } from "./openai-fixtures.js";

const request = {
  system: "你是 Lumi",
  messages: [{ role: "user", content: "确认日期" }] satisfies Message[],
  tools: [],
  signal: new AbortController().signal,
};

function usageBody(usage: Record<string, unknown>) {
  return defaultChatCompletionBody({ usage });
}

describe("P-47 供应商适配", () => {
  it("AC-1: Kimi 发送低推理和 5m 缓存选项，并解析缓存读写与推理 usage", async () => {
    const { fetchImpl, calls } = createRecordingFetch(() =>
      jsonResponse(
        200,
        usageBody({
          prompt_tokens: 100,
          completion_tokens: 20,
          prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 30 },
          completion_tokens_details: { reasoning_tokens: 12 },
        }),
      ),
    );
    const client = createProviderClient({
      provider: "kimi",
      baseUrl: "https://api.moonshot.cn/v1",
      apiKey: TEST_API_KEY,
      model: "configured-kimi",
      fetchImpl,
      reasoning: "low",
      cache: { ttl: "5m" },
    });

    const result = await client.complete({ ...request, maxOutputTokens: 2048 });

    expect(parseJsonBody(calls[0]?.init)).toMatchObject({
      reasoning_effort: "low",
      max_completion_tokens: 2048,
      prompt_cache_options: { mode: "implicit", ttl: "5m" },
    });
    expect(parseJsonBody(calls[0]?.init)).not.toHaveProperty("max_tokens");
    expect(result.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 60,
      cacheWriteInputTokens: 30,
      reasoningTokens: 12,
    });
  });

  it("P-76 AC-10: DeepSeek 可以要 JSON：没有工具时带上 response_format，有工具时不带；别家不收这个选项", async () => {
    const { fetchImpl, calls } = createRecordingFetch(() => jsonResponse(200, defaultChatCompletionBody({})));
    const common = { baseUrl: "https://api.deepseek.com", apiKey: TEST_API_KEY, model: "configured-deepseek", fetchImpl, json: true };
    const client = createProviderClient({ ...common, provider: "deepseek", reasoning: "off" });
    await client.complete(request);
    await client.complete({ ...request, tools: [{ name: "web-search", description: "搜索", inputSchema: z.object({ query: z.string() }), sideEffect: "read", timeoutMs: 1_000, execute: async () => ({ ok: true, content: "" }) }] });
    expect(parseJsonBody(calls[0]?.init)).toMatchObject({ response_format: { type: "json_object" }, thinking: { type: "disabled" } });
    expect(parseJsonBody(calls[1]?.init)).not.toHaveProperty("response_format");
    expect(() => createProviderClient({ ...common, provider: "kimi" })).toThrow(ModelConfigError);
  });

  it("AC-2: DeepSeek 低风险任务可显式关闭思考，并解析缓存命中字段", async () => {
    const { fetchImpl, calls } = createRecordingFetch(() =>
      jsonResponse(
        200,
        usageBody({
          prompt_tokens: 90,
          completion_tokens: 10,
          prompt_cache_hit_tokens: 55,
          prompt_cache_miss_tokens: 35,
        }),
      ),
    );
    const client = createProviderClient({
      provider: "deepseek",
      baseUrl: "https://api.deepseek.com",
      apiKey: TEST_API_KEY,
      model: "configured-deepseek",
      fetchImpl,
      reasoning: "off",
    });

    const result = await client.complete(request);

    expect(parseJsonBody(calls[0]?.init)).toMatchObject({ thinking: { type: "disabled" } });
    expect(parseJsonBody(calls[0]?.init)).not.toHaveProperty("reasoning_effort");
    expect(result.usage.cachedInputTokens).toBe(55);
  });

  it("AC-3: 豆包使用 Chat API 的 thinking 和会话隔离缓存键", async () => {
    const { fetchImpl, calls } = createRecordingFetch(() =>
      jsonResponse(200, usageBody({ prompt_tokens: 50, completion_tokens: 8 })),
    );
    const client = createProviderClient({
      provider: "doubao",
      baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
      apiKey: TEST_API_KEY,
      model: "configured-doubao",
      fetchImpl,
      reasoning: "off",
      cache: { key: "lumi-0123456789abcdef0123456789abcdef" },
    });

    await client.complete(request);

    expect(parseJsonBody(calls[0]?.init)).toMatchObject({
      thinking: { type: "disabled" },
      prompt_cache_key: "lumi-0123456789abcdef0123456789abcdef",
    });
  });

  it("AC-4: 不支持的供应商选项和可读隐私缓存键在调用前失败", () => {
    const base = {
      baseUrl: "https://api.example.com/v1",
      apiKey: TEST_API_KEY,
      model: "configured-model",
      fetchImpl: async () => new Response(),
    };
    expect(() => createProviderClient({ ...base, provider: "kimi", reasoning: "off" })).toThrow(ModelConfigError);
  });

  it.each([
    ["手机号", "13800000000"],
    ["证件号", "110101199001010000"],
    ["证件号末位 X", "11010119900101000X"],
    ["邮箱", "someone@example.com"],
    ["拼音姓名", "zhangsan"],
    ["带前缀的手机号", "lumi-13800000000"],
    ["带前缀的拼音姓名", "lumi-zhang-san"],
    ["没有前缀的十六进制", "0123456789abcdef0123456789abcdef"],
  ])("AC-4: 缓存键不收%s，两个入口都在调用前失败", (_name, key) => {
    const base = { baseUrl: "https://api.example.com/v1", apiKey: TEST_API_KEY, model: "configured-model", fetchImpl: async () => new Response() };
    expect(() => createProviderClient({ ...base, provider: "doubao", cache: { key } })).toThrow(ModelConfigError);
    expect(() => createOpenAICompatibleClient({ ...base, promptCacheKey: key })).toThrow(ModelConfigError);
  });

  it.each([
    ["几处命中数不一致，0 不遮住真实值", { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 }, prompt_cache_hit_tokens: 60 }],
    ["顶层和明细不一致", { prompt_tokens: 100, completion_tokens: 20, cached_tokens: 50, prompt_tokens_details: { cached_tokens: 60 } }],
    ["缓存加写入超过输入", { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 80, cache_write_tokens: 30 } }],
    ["单是缓存就超过输入", { prompt_tokens: 100, completion_tokens: 20, cached_tokens: 101 }],
  ])("AC-14: %s时回答照常返回，用量标成矛盾", async (_name, usage) => {
    const { fetchImpl } = createRecordingFetch(() => jsonResponse(200, usageBody(usage)));
    const client = createProviderClient({ provider: "kimi", baseUrl: "https://api.example.com/v1", apiKey: TEST_API_KEY, model: "configured-model", fetchImpl });
    const result = await client.complete(request);
    expect(result.text.length).toBeGreaterThan(0);
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 20, cacheConflict: true });
  });

  it("AC-14: 几处命中数一致时照常使用，不标矛盾", async () => {
    const { fetchImpl } = createRecordingFetch(() => jsonResponse(200, usageBody({
      prompt_tokens: 100, completion_tokens: 20, cached_tokens: 60, prompt_cache_hit_tokens: 60, prompt_tokens_details: { cached_tokens: 60 },
    })));
    const client = createProviderClient({ provider: "deepseek", baseUrl: "https://api.example.com/v1", apiKey: TEST_API_KEY, model: "configured-model", fetchImpl });
    expect((await client.complete(request)).usage).toEqual({ inputTokens: 100, outputTokens: 20, cachedInputTokens: 60 });
  });
});
