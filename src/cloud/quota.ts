import type { QuotaGate, QuotaStop } from "../assistant/quota.js";
import { BudgetError } from "./budget.js";
import type { UsageStatus } from "./db.js";

/** 开始一次检查、备资料或目标研究前，先看剩下的额度够不够。 */

/** 剩下的钱少于这么多就不开始：0.6 元 */
export const CHECK_MIN_COST_MICROS = 600_000;

/** 问不到额度时返回 null：照常开始，真的不够时花钱那一步会拦 */
export function quotaStop(status: UsageStatus, minCostMicros: number): QuotaStop | null {
  if (status.costRemainingMicros !== undefined && status.costRemainingMicros < minCostMicros) return "trial";
  if (status.state !== "global" && status.state !== "visitor") return null;
  return status.tomorrow === true ? "today" : "trial";
}

/** 做到一半被拦下：总的比今天的剩得还少，就是总额度用完了；问不到就当只是今天的 */
function stopAfter(error: unknown, status: UsageStatus, minCostMicros: number): QuotaStop {
  if (error instanceof BudgetError && error.reason === "cost") return "trial";
  const known = quotaStop(status, minCostMicros);
  if (known !== null || status.state === "unknown") return known ?? "today";
  const mine = error instanceof BudgetError && error.reason === "visitor";
  const day = mine ? status.visitorRemaining : status.globalRemaining;
  const trial = mine
    ? status.trialVisitorRemaining
    : Math.min(status.trialGlobalRemaining ?? Number.POSITIVE_INFINITY, status.trialInteractiveRemaining ?? Number.POSITIVE_INFINITY);
  return trial !== undefined && trial <= day ? "trial" : "today";
}

const QUOTA_REASONS: ReadonlySet<BudgetError["reason"]> = new Set(["global", "visitor", "background", "cost"]);

export function createQuotaGate(options: { status: () => Promise<UsageStatus>; minCostMicros?: number }): QuotaGate {
  const min = options.minCostMicros ?? CHECK_MIN_COST_MICROS;
  return {
    before: async () => quotaStop(await options.status(), min),
    // 价格表没配好、用量记录对不上不是额度用完，照旧算没查成
    blocked: (error) => error instanceof BudgetError && QUOTA_REASONS.has(error.reason),
    why: async (error) => stopAfter(error, await options.status(), min),
  };
}
