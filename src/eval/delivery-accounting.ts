import {
  estimateDeliveryCost,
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
  fallbackDeliveries: number;
  missingUsageAttempts: number;
  cacheBreakdownAttempts: number;
  knownModelCny: number;
  knownSearchCny: number;
  knownSpendCny: number;
  exactSpendCny: number | null;
  knownSpendPerSuccessfulDeliveryLowerBoundCny: number | null;
  exactCostPerSuccessfulDeliveryCny: number | null;
  exact: boolean;
  unknown: string[];
}

function countOutcome(records: readonly AccountedDelivery[], outcome: DeliveryOutcome): number {
  return records.filter((record) => record.outcome === outcome).length;
}

/**
 * Aggregate provider usage without content or identity fields.
 *
 * All observed retry/failure/timeout attempts stay in the spend numerator.
 * Only successful deliveries enter the denominator. Missing usage keeps exact
 * totals null while the known subtotal remains available as a lower bound.
 */
export function summarizeDeliveryAccounting(
  records: readonly AccountedDelivery[],
  prices: CostPriceBook,
): DeliveryAccountingSummary {
  let knownModelCny = 0;
  let knownSearchCny = 0;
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
      if (
        attempt.usage?.cachedInputTokens !== undefined ||
        attempt.usage?.cacheWriteInputTokens !== undefined
      ) {
        cacheBreakdownAttempts += 1;
      }
      const cost = estimateDeliveryCost([attempt], prices);
      if (cost.modelCny !== null) knownModelCny += cost.modelCny;
      if (cost.searchCny !== null) knownSearchCny += cost.searchCny;
      if (!cost.exact) exact = false;
      unknown.push(...cost.unknown);
    }
  }

  const successfulDeliveries = countOutcome(records, "success");
  const knownSpendCny = knownModelCny + knownSearchCny;
  return {
    deliveries: records.length,
    successfulDeliveries,
    failedDeliveries: countOutcome(records, "failure"),
    timedOutDeliveries: countOutcome(records, "timeout"),
    unfinishedDeliveries: countOutcome(records, "unfinished"),
    denominatorSuccessfulDeliveries: successfulDeliveries,
    attempts,
    failedAttempts,
    fallbackDeliveries: records.filter((record) => record.attempts.length > 1).length,
    missingUsageAttempts,
    cacheBreakdownAttempts,
    knownModelCny,
    knownSearchCny,
    knownSpendCny,
    exactSpendCny: exact ? knownSpendCny : null,
    knownSpendPerSuccessfulDeliveryLowerBoundCny:
      successfulDeliveries === 0 ? null : knownSpendCny / successfulDeliveries,
    exactCostPerSuccessfulDeliveryCny:
      exact && successfulDeliveries > 0 ? knownSpendCny / successfulDeliveries : null,
    exact,
    unknown,
  };
}
