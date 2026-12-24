import { describe, expect, it } from "vitest";
import type { ResearchStats } from "../../src/assistant/harness/index.js";
import type { MoneyCostPolicy } from "../../src/billing/cost.js";
import { researchLog } from "../../src/cloud/research-log.js";

const policy: MoneyCostPolicy = {
  id: "test-price", searchMaxMicros: 30_000,
  models: { original: { modelId: "m", cacheTtl: "5m", inputMicrosPerMillion: 13_000_000, outputMicrosPerMillion: 68_000_000, cachedInputMicrosPerMillion: 1_300_000, cacheWriteMicrosPerMillion: 13_000_000 } },
};
const stats: ResearchStats = {
  task: "check", method: "lean", ok: true, rounds: 2, searches: 2, searchesFailed: 0, pagesTried: 7, pagesRead: 6, modelCalls: 2, modelFailed: 0,
  ms: { total: 24_000, search: 2_000, read: 4_000, pick: 40, model: 18_000, queued: 500 },
  usages: [{ inputTokens: 5_000, outputTokens: 400, cachedInputTokens: 1_000, cacheWriteInputTokens: 0 }, { inputTokens: 9_000, outputTokens: 300, cachedInputTokens: 0, cacheWriteInputTokens: 0 }],
};

describe("P-72 每次查完一条日志", () => {
  it("AC-7: 写清哪种查法、第几轮、各几次、每段多久、多少字、多少钱", () => {
    expect(JSON.parse(researchLog(stats, policy))).toEqual({
      event: "research_done", task: "check", method: "lean", ok: true, rounds: 2, searches: 2, pages_tried: 7, pages_read: 6, model_calls: 2,
      total_ms: 24_000, search_ms: 2_000, read_ms: 4_000, pick_ms: 40, model_ms: 18_000, queued_ms: 500,
      input_tokens: 14_000, output_tokens: 700, cached_input_tokens: 1_000, cost_yuan: 0.2779, searches_failed: 0, model_failed: 0,
    });
  });

  it("P-76 AC-9: 先问便宜的、没答好又换主模型：两份都算，各按自己的单价", () => {
    const both = { ...policy, models: { ...policy.models, candidate: { modelId: "c", cacheTtl: null, inputMicrosPerMillion: 2_000_000, outputMicrosPerMillion: 8_000_000, cachedInputMicrosPerMillion: 40_000, cacheWriteMicrosPerMillion: 2_000_000 } } };
    const usage = { inputTokens: 5_000, outputTokens: 400 };
    expect(JSON.parse(researchLog({ ...stats, searches: 0, usages: [{ ...usage, provider: "candidate" }, { ...usage, provider: "original" }] }, both)))
      .toMatchObject({ input_tokens: 10_000, cost_yuan: 0.1054 });
  });

  it("AC-7: 没有价格表时金额是 null，不写 0", () => {
    expect(JSON.parse(researchLog(stats, undefined))).toMatchObject({ cost_yuan: null, input_tokens: 14_000 });
  });
});
