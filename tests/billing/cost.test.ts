import { describe, expect, it } from "vitest";
import type { ModelUsage } from "../../src/agent/types.js";
import { actualModelMicros, ceilingModelMicros, reserveModelMicros, validateMoneyCostPolicy } from "../../src/billing/cost.js";

const policy = validateMoneyCostPolicy({
  id: "official-kimi-2026-12-23",
  models: {
    original: {
      modelId: "kimi-k3.1-pro",
      cacheTtl: "5m",
      inputMicrosPerMillion: 1_000_000,
      outputMicrosPerMillion: 4_000_000,
      cachedInputMicrosPerMillion: 500_000,
      cacheWriteMicrosPerMillion: 2_000_000,
    },
  },
  searchMaxMicros: 20_000,
});

describe("P-43 人民币微元成本上界", () => {
  it("AC-13: 请求前按最贵输入类别和含推理的输出上限预留", () => {
    expect(reserveModelMicros(policy, "original", "kimi-k3.1-pro", "5m", 100, 50)).toBe(300);
    expect(ceilingModelMicros(policy, "original", "kimi-k3.1-pro", "5m", 100, 50)).toBe(400);
    expect(reserveModelMicros(policy, "original", "kimi-k3.1-pro", "1h", 100, 50)).toBeNull();
    expect(reserveModelMicros(policy, "unknown", "kimi-k3.1-pro", "5m", 100, 50)).toBeNull();
  });

  it("AC-13: 结算区分普通输入、缓存读取、缓存写入且输出不重复加推理", () => {
    expect(actualModelMicros(policy, "original", "kimi-k3.1-pro", "5m", {
      text: "ok", toolCalls: [],
      usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 30, cacheWriteInputTokens: 40, reasoningTokens: 10 },
    })).toBe(205);
  });

  it("AC-13: 价格缺失时不伪造金额", () => {
    const response = { text: "ok", toolCalls: [], usage: { inputTokens: 10, outputTokens: 1 } };
    expect(actualModelMicros(policy, "unknown", "kimi-k3.1-pro", "5m", response)).toBeNull();
    expect(actualModelMicros(policy, "original", "other-model", "5m", response)).toBeNull();
  });

  it("P-47 AC-14: 缓存数字矛盾时全部输入按最贵的单价算，不享受缓存价", () => {
    const micros = (usage: ModelUsage) => actualModelMicros(policy, "original", "kimi-k3.1-pro", "5m", { text: "ok", toolCalls: [], usage });
    // 100 个输入都按 2 元、20 个输出按 4 元
    expect(micros({ inputTokens: 100, outputTokens: 20, cacheConflict: true })).toBe(280);
    expect(micros({ inputTokens: 100, outputTokens: 20, cachedInputTokens: 80, cacheWriteInputTokens: 30 })).toBe(280);
    expect(micros({ inputTokens: 0, outputTokens: 20, cacheConflict: true })).toBeNull();
  });

  it("AC-13: 供应商没报缓存写入时按两者里贵的算；用量报 0 时不当成免费", () => {
    const usage = { inputTokens: 100, outputTokens: 20, cachedInputTokens: 30 };
    expect(actualModelMicros(policy, "original", "kimi-k3.1-pro", "5m", { text: "ok", toolCalls: [], usage })).toBe(235);
    for (const zero of [{ inputTokens: 0, outputTokens: 0 }, { inputTokens: 100, outputTokens: 0 }]) {
      expect(actualModelMicros(policy, "original", "kimi-k3.1-pro", "5m", { text: "ok", toolCalls: [], usage: zero })).toBeNull();
    }
  });
});
