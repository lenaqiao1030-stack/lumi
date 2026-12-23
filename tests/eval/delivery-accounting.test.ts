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
      cacheConflict: false,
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

  it("AC-14: 缓存数字矛盾时不报错，按最贵的输入单价估算并标成不精确", () => {
    const usage = { inputTokens: 100, outputTokens: 0, cachedInputTokens: 80, cacheWriteInputTokens: 30 };
    expect(partitionPromptInputUsage(usage)).toEqual({
      totalInputTokens: 100,
      regularInputTokens: 100,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      cacheBreakdownReported: false,
      cacheConflict: true,
    });
    const dearWrite = { ...prices, models: { kimi: { inputPerMillionCny: 10, outputPerMillionCny: 1, cachedInputPerMillionCny: 1, cacheWritePerMillionCny: 20 } } };
    for (const conflicted of [usage, { inputTokens: 100, outputTokens: 0, cacheConflict: true as const }]) {
      const cost = estimateDeliveryCost([{ provider: "kimi", status: "success", usage: conflicted }], dearWrite);
      expect(cost).toMatchObject({ exact: false, cachedInputTokens: null, cacheWriteInputTokens: null });
      expect(cost.modelCny).toBeCloseTo(0.002, 9);
      expect(cost.unknown.join("")).toContain("互相矛盾");
    }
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
      fallbackDeliveries: 0,
      retriedDeliveries: 1,
      estimatedAttempts: 2,
      missingUsageAttempts: 1,
      cacheBreakdownAttempts: 1,
      exact: false,
      exactSpendCny: null,
      exactCostPerSuccessfulDeliveryCny: null,
    });
    // 确切：50*13 + 100*1.3 + 50*13 + 20*68，加一次搜索；估算：没报缓存的 150 个输入
    expect(summary.confirmedSpendCny).toBeCloseTo(0.01279, 9);
    expect(summary.estimatedSpendCny).toBeCloseTo(0.00195, 9);
    expect(summary.confirmedSpendPerSuccessfulDeliveryLowerBoundCny).toBeNull();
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
    expect(summary.confirmedSpendPerSuccessfulDeliveryLowerBoundCny).toBeCloseTo(0.002344, 9);
    expect(summary.estimatedSpendCny).toBe(0);
  });

  it("AC-15: 同一家重试不算回退；换了供应商才算，两种都有就各计一次", () => {
    const attempt = (provider: string) => ({ provider, status: "success" as const });
    const count = (...providers: string[]) => {
      const { fallbackDeliveries, retriedDeliveries } = summarizeDeliveryAccounting([{ outcome: "success", attempts: providers.map(attempt) }], prices);
      return { fallbackDeliveries, retriedDeliveries };
    };
    expect(count("kimi")).toEqual({ fallbackDeliveries: 0, retriedDeliveries: 0 });
    expect(count("kimi", "kimi", "kimi")).toEqual({ fallbackDeliveries: 0, retriedDeliveries: 1 });
    expect(count("cheap", "kimi")).toEqual({ fallbackDeliveries: 1, retriedDeliveries: 0 });
    expect(count("cheap", "cheap", "kimi")).toEqual({ fallbackDeliveries: 1, retriedDeliveries: 1 });
  });

  it.each([
    ["没报缓存明细", { inputTokens: 100, outputTokens: 0 }, prices.models.kimi],
    ["缺缓存读取单价", { inputTokens: 100, outputTokens: 0, cachedInputTokens: 80, cacheWriteInputTokens: 0 }, { ...prices.models.kimi, cachedInputPerMillionCny: undefined }],
    ["缺缓存写入单价", { inputTokens: 100, outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 80 }, { ...prices.models.kimi, cacheWritePerMillionCny: undefined }],
    ["缓存数字矛盾", { inputTokens: 100, outputTokens: 0, cacheConflict: true as const }, prices.models.kimi],
  ])("AC-16: %s时金额只算估算，不进确切金额，下界为 null", (_name, usage, price) => {
    const summary = summarizeDeliveryAccounting(
      [{ outcome: "success", attempts: [{ provider: "kimi", status: "success", usage }] }],
      { ...prices, models: { kimi: price } },
    );
    expect(summary).toMatchObject({ estimatedAttempts: 1, confirmedSpendCny: 0, exactSpendCny: null, confirmedSpendPerSuccessfulDeliveryLowerBoundCny: null });
    expect(summary.estimatedSpendCny).toBeCloseTo(0.0013, 9);
  });

  it("AC-16: 只是有尝试没报用量、没有估算时，确切部分仍是可靠的下界", () => {
    const usage = { inputTokens: 100, outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0 };
    const summary = summarizeDeliveryAccounting(
      [{ outcome: "success", attempts: [{ provider: "kimi", status: "error" }, { provider: "kimi", status: "success", usage }] }],
      prices,
    );
    expect(summary).toMatchObject({ exact: false, exactSpendCny: null, estimatedAttempts: 0 });
    expect(summary.confirmedSpendPerSuccessfulDeliveryLowerBoundCny).toBeCloseTo(0.0013, 9);
  });
});
