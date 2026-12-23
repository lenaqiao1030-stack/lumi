import { describe, expect, it } from "vitest";
import type { Message } from "../../src/agent/index.js";
import { ModelConfigError, createProviderClient } from "../../src/model/index.js";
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
      cache: { key: "opaque-session-42" },
    });

    await client.complete(request);

    expect(parseJsonBody(calls[0]?.init)).toMatchObject({
      thinking: { type: "disabled" },
      prompt_cache_key: "opaque-session-42",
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
    expect(() =>
      createProviderClient({
        ...base,
        provider: "doubao",
        cache: { key: "someone@example.com" },
      }),
    ).toThrow(ModelConfigError);
  });
});
