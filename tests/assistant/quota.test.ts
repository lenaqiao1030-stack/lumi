import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { withQuota, type QuotaGate } from "../../src/assistant/quota.js";
import { BudgetError } from "../../src/cloud/budget.js";
import type { UsageStatus } from "../../src/cloud/db.js";
import { createQuotaGate, quotaStop } from "../../src/cloud/quota.js";

const full: UsageStatus = { state: "available", globalRemaining: 900_000, visitorRemaining: 100_000, backgroundRemaining: 0 };
const search = { search: async () => [] };
const gate = (status: UsageStatus): QuotaGate => createQuotaGate({ status: async () => status });

function failing(error: Error): { model: ModelClient; asked: () => number } {
  let asked = 0;
  return { asked: () => asked, model: { complete: async () => { asked += 1; throw error; } } };
}

/** 和真的检查一样：把错误变成文字，还会再问一次 */
async function twice(model: ModelClient): Promise<{ ok: false; error: string; tokens: number }> {
  const request = { system: "", messages: [], tools: [], signal: new AbortController().signal };
  await model.complete(request).catch(() => {});
  await model.complete(request).catch(() => {});
  return { ok: false, error: "模型没有回答", tokens: 7 };
}

describe("P-58 看额度", () => {
  it("AC-3: 剩下的钱不够做完一次、总额度用完、只有今天的用完，分得清", () => {
    expect(quotaStop(full, 600_000)).toBeNull();
    expect(quotaStop({ ...full, costRemainingMicros: 600_000 }, 600_000)).toBeNull();
    expect(quotaStop({ ...full, costRemainingMicros: 599_999 }, 600_000)).toBe("trial");
    expect(quotaStop({ ...full, costRemainingMicros: 599_999 }, 100_000)).toBeNull();
    expect(quotaStop({ ...full, state: "visitor" }, 600_000)).toBe("trial");
    expect(quotaStop({ ...full, state: "visitor", tomorrow: true }, 600_000)).toBe("today");
    expect(quotaStop({ ...full, state: "global", tomorrow: true }, 600_000)).toBe("today");
    expect(quotaStop({ ...full, state: "unknown" }, 600_000)).toBeNull();
  });

  it("AC-3: 是不是额度拦的只看错误类型；价格没配好、问不到额度不算", () => {
    const { blocked } = gate(full);
    for (const reason of ["global", "visitor", "background", "cost"] as const) expect(blocked(new BudgetError(reason))).toBe(true);
    for (const reason of ["pricing", "guarded", "unknown", "idempotency"] as const) expect(blocked(new BudgetError(reason))).toBe(false);
    expect(blocked(new Error(new BudgetError("visitor").message))).toBe(false);
  });

  it("AC-3: 不够就一次也不问；做到一半被拦下，后面的不再发出去", async () => {
    const never = failing(new Error("不该问"));
    const low = await withQuota(gate({ ...full, costRemainingMicros: 1 }), { model: never.model, writerModel: never.model, search }, ({ model }) => twice(model));
    expect([low, never.asked()]).toEqual([{ ok: false, error: "额度不够，没有做", tokens: 0, blocked: "trial" }, 0]);

    const half = failing(new BudgetError("cost"));
    const cut = await withQuota(gate(full), { model: half.model, writerModel: half.model, search }, ({ model }) => twice(model));
    expect([cut, half.asked()]).toEqual([{ ok: false, error: "额度不够，没有做", tokens: 7, blocked: "trial" }, 1]);
  });

  it("AC-3: 拦下时说不清是哪一种，就看总的和今天的哪个剩得少", async () => {
    const why = (status: Partial<UsageStatus>) => gate({ ...full, ...status }).why(new BudgetError("visitor"));
    expect(await why({ visitorRemaining: 500, trialVisitorRemaining: 90_000 })).toBe("today");
    expect(await why({ visitorRemaining: 90_000, trialVisitorRemaining: 500 })).toBe("trial");
    expect(await why({ state: "unknown" })).toBe("today");
  });

  it("AC-3: 别的错误照旧算没查成", async () => {
    const broken = failing(new Error("额度用完了"));
    const result = await withQuota(gate(full), { model: broken.model, writerModel: broken.model, search }, ({ model }) => twice(model));
    expect([result, broken.asked()]).toEqual([{ ok: false, error: "模型没有回答", tokens: 7 }, 2]);
  });
});
