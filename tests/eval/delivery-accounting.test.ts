import { describe, expect, it } from "vitest";
import {
  estimateDeliveryCost,
  partitionPromptInputUsage,
  summarizeDeliveryAccounting,
} from "../../src/eval/index.js";

const prices = {
  models: {
    kimi: {
      inputPerMillionCny: 13,
      cachedInputPerMillionCny: 1.3,
      cacheWritePerMillionCny: 13,
      outputPerMillionCny: 68,
    },
  },
  searchPerRequestCny: 0.01,
};

describe("P-47 成功交付的成本口径", () => {
  it("AC-13: Kimi prompt total is partitioned instead of charging cache write twice", () => {
    expect(partitionPromptInputUsage({
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 60,
      cacheWriteInputTokens: 30,
    })).toEqual({
      totalInputTokens: 100,
      regularInputTokens: 10,
      cachedInputTokens: 60,
      cacheWriteInputTokens: 30,
      cacheBreakdownReported: true,
    });

    const cost = estimateDeliveryCost([{
      provider: "kimi",
      status: "success",
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        cachedInputTokens: 60,
        cacheWriteInputTokens: 30,
      },
    }], prices);

    // 10*13 + 60*1.3 + 30*13 + 20*68, not 100*13 plus cache charges.
    expect(cost.modelCny).toBeCloseTo(0.001958, 9);
  });

  it("AC-14: inconsistent cache fields fail instead of hiding overlap with max(0)", () => {
    expect(() => partitionPromptInputUsage({
      inputTokens: 100,
      outputTokens: 1,
      cachedInputTokens: 80,
      cacheWriteInputTokens: 30,
    })).toThrow(/超过总输入/);

    expect(() => estimateDeliveryCost([{
      provider: "kimi",
      status: "success",
      usage: {
        inputTokens: 100,
        outputTokens: 1,
        cachedInputTokens: 80,
        cacheWriteInputTokens: 30,
      },
    }], prices)).toThrow(/超过总输入/);
  });

  it("AC-15: missing usage, timeout, cache, fallback and unfinished denominator stay separate", () => {
    const summary = summarizeDeliveryAccounting([
      {
        outcome: "success",
        attempts: [
          {
            provider: "kimi",
            status: "error",
            usage: { inputTokens: 100, outputTokens: 0 },
          },
          {
            provider: "kimi",
            status: "success",
            usage: {
              inputTokens: 200,
              outputTokens: 20,
              cachedInputTokens: 100,
              cacheWriteInputTokens: 50,
            },
            search: { requests: 2, billableRequests: 1 },
          },
        ],
      },
      {
        outcome: "failure",
        attempts: [{ provider: "kimi", status: "error" }],
      },
      {
        outcome: "timeout",
        attempts: [{
          provider: "kimi",
          status: "error",
          usage: { inputTokens: 50, outputTokens: 0 },
        }],
      },
      {
        outcome: "unfinished",
        attempts: [],
      },
    ], prices);

    expect(summary).toMatchObject({
      deliveries: 4,
      successfulDeliveries: 1,
      failedDeliveries: 1,
      timedOutDeliveries: 1,
      unfinishedDeliveries: 1,
      denominatorSuccessfulDeliveries: 1,
      attempts: 4,
      failedAttempts: 3,
      fallbackDeliveries: 1,
      missingUsageAttempts: 1,
      cacheBreakdownAttempts: 1,
      exact: false,
      exactSpendCny: null,
      exactCostPerSuccessfulDeliveryCny: null,
    });
    expect(summary.knownSpendCny).toBeGreaterThan(0);
    expect(summary.knownSpendPerSuccessfulDeliveryLowerBoundCny).toBe(summary.knownSpendCny);
    expect(summary.unknown).toEqual(expect.arrayContaining([
      expect.stringContaining("失败尝试 kimi 没有 usage"),
      expect.stringContaining("未完成交付"),
    ]));
  });

  it("AC-16: exact failures and retries are charged into the successful-delivery denominator", () => {
    const summary = summarizeDeliveryAccounting([
      {
        outcome: "success",
        attempts: [
          {
            provider: "kimi",
            status: "error",
            usage: {
              inputTokens: 100,
              outputTokens: 0,
              cachedInputTokens: 0,
              cacheWriteInputTokens: 100,
            },
          },
          {
            provider: "kimi",
            status: "success",
            usage: {
              inputTokens: 100,
              outputTokens: 10,
              cachedInputTokens: 80,
              cacheWriteInputTokens: 0,
            },
          },
        ],
      },
    ], prices);

    expect(summary.exact).toBe(true);
    expect(summary.exactSpendCny).toBeCloseTo(0.002344, 9);
    expect(summary.exactCostPerSuccessfulDeliveryCny).toBeCloseTo(0.002344, 9);
    expect(summary.fallbackDeliveries).toBe(1);
  });
});
