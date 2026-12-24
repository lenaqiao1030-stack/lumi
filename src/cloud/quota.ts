import type { QuotaGate, QuotaStop, SpendPlan } from "../assistant/quota.js";
import { BudgetError } from "./budget.js";
import type { UsageStatus } from "./db.js";

/** 开始一次检查、备资料或目标研究前，先看剩下的额度够不够。 */

/**
 * 剩下的钱少于这么多就不开始：0.5 元。
 * 查两步、搜一次约花 0.13 元，读 1 到 3 个网页写结论要占 0.32 到 0.43 元（资料和清单最多写 3,000 token）。
 */
export const CHECK_MIN_COST_MICROS = 500_000;
const WAIT_MS = 30_000;
const POLL_MS = 500;
/** 主模型停着时，后台的检查最多等这么久再开始；比最长的一次停顿多一分钟 */
const PAUSE_WAIT_MS = 6 * 60_000;

/** 问不到额度时返回 null：照常开始，真的不够时花钱那一步会拦 */
export function quotaStop(status: UsageStatus, minCostMicros: number): QuotaStop | null {
  // 全站停用不是谁用完了
  if (status.guard !== undefined) return null;
  if (status.costRemainingMicros !== undefined && status.costRemainingMicros < minCostMicros) return "trial";
  if (status.tooManyFailures === true) return "failures";
  if (status.state !== "global" && status.state !== "visitor") return null;
  return status.tomorrow === true ? "today" : "trial";
}

/** 做到一半被拦下：总的比今天的剩得还少，就是总额度用完了；问不到就当只是今天的 */
function stopAfter(error: unknown, status: UsageStatus, minCostMicros: number): QuotaStop {
  if (error instanceof BudgetError && error.reason === "cost") return "trial";
  if (error instanceof BudgetError && error.reason === "failures") return "failures";
  const known = quotaStop(status, minCostMicros);
  if (known !== null || status.state === "unknown") return known ?? "today";
  const mine = error instanceof BudgetError && error.reason === "visitor";
  const day = mine ? status.visitorRemaining : status.globalRemaining;
  const trial = mine
    ? status.trialVisitorRemaining
    : Math.min(status.trialGlobalRemaining ?? Number.POSITIVE_INFINITY, status.trialInteractiveRemaining ?? Number.POSITIVE_INFINITY);
  return trial !== undefined && trial <= day ? "trial" : "today";
}

const QUOTA_REASONS: ReadonlySet<BudgetError["reason"]> = new Set(["global", "visitor", "background", "cost", "failures"]);

export interface QuotaGateOptions {
  status: () => Promise<UsageStatus>;
  minCostMicros?: number;
  /** 这些要占多少钱；没有价格表是 null */
  planMicros?: (plan: SpendPlan) => number | null;
  /** 主模型停着 */
  paused?: () => boolean;
  waitMs?: number;
  pollMs?: number;
}

export function createQuotaGate(options: QuotaGateOptions): QuotaGate {
  const min = options.minCostMicros ?? CHECK_MIN_COST_MICROS;
  const poll = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, options.pollMs ?? POLL_MS));

  /** 做到一半被拦下时剩多少：开始前看着够、做着做着不够的，要比那时多了才算「够了」，不然会反复开始 */
  let shortAt: number[] | null = null;
  const lefts = (status: UsageStatus, held: number): number[] => [(status.costRemainingMicros ?? 0) + held, status.visitorRemaining, status.globalRemaining];

  /** 钱不够、但加上占着的就够：等它结算再看 */
  async function settledStatus(): Promise<UsageStatus> {
    const deadline = Date.now() + (options.waitMs ?? WAIT_MS);
    for (;;) {
      const status = await options.status();
      const left = status.costRemainingMicros;
      const held = status.costHeldMicros ?? 0;
      if (left === undefined || left >= min || held === 0 || left + held < min || Date.now() >= deadline) return status;
      await poll();
    }
  }

  return {
    async before() {
      const deadline = Date.now() + PAUSE_WAIT_MS;
      while (options.paused?.() === true && Date.now() < deadline) await poll();
      const status = await settledStatus();
      const held = status.costHeldMicros ?? 0;
      // 等了还没结算：不是用完了，照常开始，真不够时占钱那一步会拦
      if (held > 0 && (status.costRemainingMicros ?? min) < min && (status.costRemainingMicros ?? 0) + held >= min) return null;
      return quotaStop(status, min);
    },
    closed: (error) => error instanceof BudgetError && error.reason === "guarded",
    ended: (error) => error instanceof BudgetError && error.reason === "closed",
    async enough() {
      const status = await options.status();
      if (status.guard !== undefined || status.state === "unknown" || quotaStop(status, min) !== null) return false;
      const before = shortAt;
      if (before !== null && !lefts(status, 0).some((left, index) => left > (before[index] ?? 0))) return false;
      shortAt = null;
      return true;
    },
    async spare(plan) {
      const micros = options.planMicros?.(plan) ?? null;
      if (micros === null) return true;
      const left = (await options.status()).costRemainingMicros;
      return left === undefined || left >= micros;
    },
    // 价格表没配好、用量记录对不上不是额度用完，照旧算没查成
    blocked: (error) => error instanceof BudgetError && QUOTA_REASONS.has(error.reason),
    async why(error) {
      const status = await options.status();
      if (status.state !== "unknown") shortAt = lefts(status, status.costHeldMicros ?? 0);
      return stopAfter(error, status, min);
    },
  };
}
