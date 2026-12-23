import type { ModelUsage } from "../agent/types.js";
import { hasCacheConflict } from "../billing/cost.js";

export interface DeliveryAttempt {
  provider: string;
  status: "success" | "error";
  usage?: ModelUsage;
  search?: {
    requests: number;
    /** Non-empty, billable searches. Omit when the provider did not report it. */
    billableRequests?: number;
  };
}

export interface ModelPrice {
  inputPerMillionCny: number;
  outputPerMillionCny: number;
  cachedInputPerMillionCny?: number;
  cacheWritePerMillionCny?: number;
}

export interface CostPriceBook {
  models: Record<string, ModelPrice>;
  searchPerRequestCny: number;
}

export interface DeliveryCost {
  modelCny: number | null;
  searchCny: number | null;
  totalCny: number | null;
  /** modelCny 里有按假设单价算的部分，可能比真实费用高，不能当下界 */
  modelEstimated: boolean;
  exact: boolean;
  unknown: string[];
  attempts: number;
  successful: boolean;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  searchRequests: number;
  billableSearchRequests: number | null;
}

export interface PromptInputPartition {
  /** Provider-reported total prompt input. Cache categories are included here. */
  totalInputTokens: number;
  regularInputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  cacheBreakdownReported: boolean;
  /** 缓存数字互相矛盾：不拆分，全部输入按最贵的单价算 */
  cacheConflict: boolean;
}

function validAmount(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function millionCost(tokens: number, price: number): number {
  return (tokens * price) / 1_000_000;
}

function validTokens(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

/**
 * Split provider prompt usage into mutually exclusive billing categories.
 *
 * Kimi's contract defines prompt_tokens as the total. cached_tokens and
 * cache_write_tokens are partitions inside that total, never additions to it.
 */
export function partitionPromptInputUsage(usage: ModelUsage): PromptInputPartition {
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheWriteInputTokens ?? 0;
  if (![usage.inputTokens, cached, written].every(validTokens)) {
    throw new RangeError("模型输入 usage 必须是非负整数");
  }
  if (hasCacheConflict(usage)) {
    return {
      totalInputTokens: usage.inputTokens,
      regularInputTokens: usage.inputTokens,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      cacheBreakdownReported: false,
      cacheConflict: true,
    };
  }
  return {
    totalInputTokens: usage.inputTokens,
    regularInputTokens: usage.inputTokens - cached - written,
    cachedInputTokens: cached,
    cacheWriteInputTokens: written,
    cacheBreakdownReported:
      usage.cachedInputTokens !== undefined || usage.cacheWriteInputTokens !== undefined,
    cacheConflict: false,
  };
}

export function estimateDeliveryCost(
  attempts: readonly DeliveryAttempt[],
  prices: CostPriceBook,
): DeliveryCost {
  let modelCny = 0;
  let searchCny = 0;
  let modelKnown = true;
  let modelEstimated = false;
  let searchKnown = true;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let cacheWriteInputTokens = 0;
  let cacheObserved = false;
  let searchRequests = 0;
  let billableSearchRequests = 0;
  const unknown: string[] = [];

  for (const attempt of attempts) {
    const usage = attempt.usage;
    if (usage === undefined) {
      if (attempt.status === "error") unknown.push(`失败尝试 ${attempt.provider} 没有 usage，可能仍会计费`);
      else unknown.push(`成功尝试 ${attempt.provider} 没有 usage`);
      modelKnown = false;
    } else {
      const partition = partitionPromptInputUsage(usage);
      inputTokens += usage.inputTokens;
      outputTokens += usage.outputTokens;
      const cached = partition.cacheConflict ? undefined : usage.cachedInputTokens;
      const written = partition.cacheConflict ? undefined : usage.cacheWriteInputTokens;
      if (partition.cacheConflict) {
        unknown.push(`尝试 ${attempt.provider} 的缓存字段互相矛盾，按最贵的输入单价估算`);
        modelEstimated = true;
      } else if (cached !== undefined || written !== undefined) {
        cacheObserved = true;
        cachedInputTokens += cached ?? 0;
        cacheWriteInputTokens += written ?? 0;
      } else {
        unknown.push(`尝试 ${attempt.provider} 的缓存字段未报告，按全部输入未命中估算`);
        modelEstimated = true;
      }
      const price = prices.models[attempt.provider];
      if (price === undefined || !validAmount(price.inputPerMillionCny) || !validAmount(price.outputPerMillionCny)) {
        unknown.push(`没有 ${attempt.provider} 的模型单价`);
        modelKnown = false;
      } else {
        const regularPrice = partition.cacheConflict
          ? Math.max(price.inputPerMillionCny, price.cachedInputPerMillionCny ?? 0, price.cacheWritePerMillionCny ?? 0)
          : price.inputPerMillionCny;
        modelCny += millionCost(partition.regularInputTokens, regularPrice);
        modelCny += millionCost(
          cached ?? 0,
          price.cachedInputPerMillionCny ?? price.inputPerMillionCny,
        );
        modelCny += millionCost(
          written ?? 0,
          price.cacheWritePerMillionCny ?? price.inputPerMillionCny,
        );
        modelCny += millionCost(usage.outputTokens, price.outputPerMillionCny);
        if (cached !== undefined && price.cachedInputPerMillionCny === undefined) {
          unknown.push(`${attempt.provider} 缺少缓存读取单价，按普通输入单价估算`);
          modelEstimated = true;
        }
        if (written !== undefined && price.cacheWritePerMillionCny === undefined) {
          unknown.push(`${attempt.provider} 缺少缓存写入单价，按普通输入单价估算`);
          modelEstimated = true;
        }
      }
    }

    if (attempt.search !== undefined) {
      searchRequests += attempt.search.requests;
      if (attempt.search.billableRequests === undefined) {
        unknown.push(`尝试 ${attempt.provider} 的搜索计费次数未知`);
        searchKnown = false;
      } else {
        billableSearchRequests += attempt.search.billableRequests;
      }
    }
  }

  if (!validAmount(prices.searchPerRequestCny)) {
    unknown.push("搜索单价不合法");
    searchKnown = false;
  } else if (searchKnown) {
    searchCny = billableSearchRequests * prices.searchPerRequestCny;
  }

  const knownModel = modelKnown ? modelCny : null;
  const knownSearch = searchKnown ? searchCny : null;
  return {
    modelCny: knownModel,
    searchCny: knownSearch,
    totalCny: knownModel === null || knownSearch === null ? null : knownModel + knownSearch,
    modelEstimated,
    exact: unknown.length === 0,
    unknown,
    attempts: attempts.length,
    successful: attempts.some((attempt) => attempt.status === "success"),
    inputTokens,
    outputTokens,
    cachedInputTokens: cacheObserved ? cachedInputTokens : null,
    cacheWriteInputTokens: cacheObserved ? cacheWriteInputTokens : null,
    searchRequests,
    billableSearchRequests: searchKnown ? billableSearchRequests : null,
  };
}
