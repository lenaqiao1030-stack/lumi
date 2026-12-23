import { describe, expect, it } from "vitest";
import { modelAttemptLog } from "../../src/cloud/attempt-log.js";

const config = { modelId: "kimi-main", cacheTtl: "5m" as const, pricingPolicy: "price-table-1" };

describe("P-47 调用日志", () => {
  it("AC-14: model_attempt 写明缓存数字是否矛盾；没有用量时不下结论", () => {
    const line = (usage?: { inputTokens: number; outputTokens: number; cachedInputTokens?: number; cacheConflict?: true }): unknown =>
      JSON.parse(modelAttemptLog({ task: "research", provider: "original", status: usage === undefined ? "error" : "success", usage }, config));
    expect(line({ inputTokens: 100, outputTokens: 20, cacheConflict: true })).toMatchObject({
      event: "model_attempt", model_id: "kimi-main", input_tokens: 100, cached_input_tokens: null, cache_write_input_tokens: null, cache_conflict: true,
    });
    expect(line({ inputTokens: 100, outputTokens: 20, cachedInputTokens: 30 })).toMatchObject({ cached_input_tokens: 30, cache_conflict: false });
    expect(line()).toMatchObject({ status: "error", cache_conflict: null });
  });
});
