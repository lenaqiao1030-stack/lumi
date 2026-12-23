import {
  estimateDeliveryCost,
  partitionPromptInputUsage,
  type CostPriceBook,
  type DeliveryAttempt,
} from "./cost.js";

export type DeliveryOutcome = "success" | "failure" | "timeout" | "unfinished";

/** Sanitized record: no prompt, response, URL, query, visitor id, or credential. */
export interface AccountedDelivery {
  outcome: DeliveryOutcome;
  attempts: readonly DeliveryAttempt[];
}

export interface DeliveryAccountingSummary {
  deliveries: number;
  successfulDeliveries: number;
  failedDeliveries: number;
  timedOutDeliveries: number;
  unfinishedDeliveries: number;
  /** Only completed successes are used as the unit-cost denominator. */
  denominatorSuccessfulDeliveries: number;
  attempts: number;
  failedAttempts: number;
  /** 中途换了供应商的交付。同一家重试不算 */
  fallbackDeliveries: number;
  /** 同一家供应商连着试了不止一次的交付。和回退可以同时发生 */
  retriedDeliveries: number;
  missingUsageAttempts: number;
  cacheBreakdownAttempts: number;
  /** 费用里有估算的尝试数：没报缓存明细、缺缓存单价或缓存数字矛盾 */
  estimatedAttempts: number;
  confirmedModelCny: number;
  confirmedSearchCny: number;
  /** 确切金额小计，不含估算，也不含没报用量的尝试 */
  confirmedSpendCny: number;
  /** 按假设单价估算的小计，可能比真实费用高 */
  estimatedSpendCny: number;
  exactSpendCny: number | null;
  /** 只由确切金额得出。有任何一次尝试用了估算就是 null */
  confirmedSpendPerSuccessfulDeliveryLowerBoundCny: number | null;
  exactCostPerSuccessfulDeliveryCny: number | null;
  exact: boolean;
  unknown: string[];
}

function countOutcome(records: readonly AccountedDelivery[], outcome: DeliveryOutcome): number {
  return records.filter((record) => record.outcome === outcome).length;
}

function changedProvider(record: AccountedDelivery): boolean {
  return new Set(record.attempts.map((attempt) => attempt.provider)).size > 1;
}

function retriedSameProvider(record: AccountedDelivery): boolean {
  return record.attempts.some((attempt, index) => index > 0 && record.attempts[index - 1]?.provider === attempt.provider);
}

/**
 * Aggregate provider usage without content or identity fields.
 *
 * All observed retry/failure/timeout attempts stay in the spend numerator.
 * Only successful deliveries enter the denominator. Missing usage keeps exact
 * totals null while the confirmed subtotal remains a lower bound. Estimated
 * amounts are kept apart: they may exceed the real bill, so any estimate makes
 * the lower bound null.
 */
export function summarizeDeliveryAccounting(
  records: readonly AccountedDelivery[],
  prices: CostPriceBook,
): DeliveryAccountingSummary {
  let confirmedModelCny = 0;
  let confirmedSearchCny = 0;
  let estimatedSpendCny = 0;
  let estimatedAttempts = 0;
  let attempts = 0;
  let failedAttempts = 0;
  let missingUsageAttempts = 0;
  let cacheBreakdownAttempts = 0;
  let exact = true;
  const unknown: string[] = [];

  for (const record of records) {
    if (record.outcome === "unfinished") {
      exact = false;
      unknown.push("未完成交付不进入成功分母，最终费用未知");
    }
    for (const attempt of record.attempts) {
      attempts += 1;
      if (attempt.status === "error") failedAttempts += 1;
      if (attempt.usage === undefined) missingUsageAttempts += 1;
      if (attempt.usage !== undefined && partitionPromptInputUsage(attempt.usage).cacheBreakdownReported) {
        cacheBreakdownAttempts += 1;
      }
      const cost = estimateDeliveryCost([attempt], prices);
      if (cost.modelEstimated) {
        estimatedAttempts += 1;
        estimatedSpendCny += cost.modelCny ?? 0;
      } else {
        confirmedModelCny += cost.modelCny ?? 0;
      }
      confirmedSearchCny += cost.searchCny ?? 0;
      if (!cost.exact) exact = false;
      unknown.push(...cost.unknown);
    }
  }

  const successfulDeliveries = countOutcome(records, "success");
  const confirmedSpendCny = confirmedModelCny + confirmedSearchCny;
  return {
    deliveries: records.length,
    successfulDeliveries,
    failedDeliveries: countOutcome(records, "failure"),
    timedOutDeliveries: countOutcome(records, "timeout"),
    unfinishedDeliveries: countOutcome(records, "unfinished"),
    denominatorSuccessfulDeliveries: successfulDeliveries,
    attempts,
    failedAttempts,
    fallbackDeliveries: records.filter(changedProvider).length,
    retriedDeliveries: records.filter(retriedSameProvider).length,
    missingUsageAttempts,
    cacheBreakdownAttempts,
    estimatedAttempts,
    confirmedModelCny,
    confirmedSearchCny,
    confirmedSpendCny,
    estimatedSpendCny,
    exactSpendCny: exact ? confirmedSpendCny : null,
    confirmedSpendPerSuccessfulDeliveryLowerBoundCny:
      successfulDeliveries === 0 || estimatedAttempts > 0 ? null : confirmedSpendCny / successfulDeliveries,
    exactCostPerSuccessfulDeliveryCny:
      exact && successfulDeliveries > 0 ? confirmedSpendCny / successfulDeliveries : null,
    exact,
    unknown,
  };
}
