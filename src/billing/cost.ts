import type { ModelResponse, ModelUsage } from "../agent/types.js";

export interface ModelMoneyRate {
  modelId: string;
  cacheTtl: "5m" | "1h" | null;
  inputMicrosPerMillion: number;
  outputMicrosPerMillion: number;
  cachedInputMicrosPerMillion: number;
  cacheWriteMicrosPerMillion: number;
}

export interface MoneyCostPolicy {
  id: string;
  models: Readonly<Record<string, ModelMoneyRate>>;
  searchMaxMicros: number;
}

function validMicros(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function validateMoneyCostPolicy(policy: MoneyCostPolicy): MoneyCostPolicy {
  if (!/^[a-zA-Z0-9._:-]{3,100}$/.test(policy.id)) throw new Error("cost policy id 不合法");
  if (!Number.isSafeInteger(policy.searchMaxMicros) || policy.searchMaxMicros <= 0) throw new Error("搜索最坏成本必须是正整数微元");
  for (const [provider, rate] of Object.entries(policy.models)) {
    const prices = [rate.inputMicrosPerMillion, rate.outputMicrosPerMillion, rate.cachedInputMicrosPerMillion, rate.cacheWriteMicrosPerMillion];
    if (provider.length === 0 || rate.modelId.length === 0 || !prices.every(validMicros) || rate.outputMicrosPerMillion <= 0) {
      throw new Error("模型价格必须是已核对的非负整数微元/百万 token");
    }
  }
  return policy;
}

function priced(tokens: number, microsPerMillion: number): number {
  if (!Number.isSafeInteger(tokens) || tokens < 0) throw new Error("token 数不合法");
  const value = Math.ceil(tokens * microsPerMillion / 1_000_000);
  if (!Number.isSafeInteger(value)) throw new Error("成本超出安全整数范围");
  return value;
}

/** 缓存数字互相矛盾：适配层已经标出，或者读写之和超过输入总数 */
export function hasCacheConflict(usage: ModelUsage): boolean {
  return usage.cacheConflict === true || (usage.cachedInputTokens ?? 0) + (usage.cacheWriteInputTokens ?? 0) > usage.inputTokens;
}

function worstInputRate(rate: ModelMoneyRate): number {
  return Math.max(rate.inputMicrosPerMillion, rate.cachedInputMicrosPerMillion, rate.cacheWriteMicrosPerMillion);
}

/** 预留按 2 字节 1 个输入 token 算；线上 20 次实测最密的一次是 3.44 字节 1 个（P-57） */
export function reserveInputTokens(requestBytes: number): number {
  return Math.ceil(requestBytes / 2);
}

/** 这么多输入和输出 token 最多多少钱：输入按最贵的类别算 */
export function modelMicros(policy: MoneyCostPolicy | undefined, provider: string, modelId: string | undefined, cacheTtl: "5m" | "1h" | undefined, inputTokens: number, maxOutputTokens: number): number | null {
  const rate = policy?.models[provider];
  if (rate === undefined || modelId !== rate.modelId || (cacheTtl ?? null) !== rate.cacheTtl) return null;
  return priced(inputTokens, worstInputRate(rate)) + priced(maxOutputTokens, rate.outputMicrosPerMillion);
}

/** 调用前占多少钱。输入按最贵的类别算；实际可能超过它，但超不过天花板 */
export function reserveModelMicros(policy: MoneyCostPolicy | undefined, provider: string, modelId: string | undefined, cacheTtl: "5m" | "1h" | undefined, requestBytes: number, maxOutputTokens: number): number | null {
  return modelMicros(policy, provider, modelId, cacheTtl, reserveInputTokens(requestBytes), maxOutputTokens);
}

/** 天花板：1 字节最多 1 个输入 token。实付超过它，说明单价或计费方式配错了 */
export function ceilingModelMicros(policy: MoneyCostPolicy | undefined, provider: string, modelId: string | undefined, cacheTtl: "5m" | "1h" | undefined, requestBytes: number, maxOutputTokens: number): number | null {
  return modelMicros(policy, provider, modelId, cacheTtl, requestBytes, maxOutputTokens);
}

export function actualModelMicros(policy: MoneyCostPolicy | undefined, provider: string, modelId: string | undefined, cacheTtl: "5m" | "1h" | undefined, response: ModelResponse): number | null {
  const rate = policy?.models[provider];
  if (rate === undefined || modelId !== rate.modelId || (cacheTtl ?? null) !== rate.cacheTtl) return null;
  const { inputTokens, outputTokens, cachedInputTokens: cached = 0, cacheWriteInputTokens } = response.usage;
  // 报 0 不可信：请求一定有输入，有回答就一定有输出。不可信时按预留上界记
  if (inputTokens <= 0 || (outputTokens <= 0 && (response.text.length > 0 || response.toolCalls.length > 0))) return null;
  // 缓存数字矛盾：不享受缓存价，全部输入按最贵的单价算
  if (hasCacheConflict(response.usage)) return priced(inputTokens, worstInputRate(rate)) + priced(outputTokens, rate.outputMicrosPerMillion);
  const written = cacheWriteInputTokens ?? 0;
  const uncached = inputTokens - cached - written;
  // 没报缓存写入，就不知道有没有写：按两者里贵的算
  const plain = cacheWriteInputTokens === undefined && rate.cacheTtl !== null
    ? Math.max(rate.inputMicrosPerMillion, rate.cacheWriteMicrosPerMillion)
    : rate.inputMicrosPerMillion;
  return priced(uncached, plain)
    + priced(cached, rate.cachedInputMicrosPerMillion)
    + priced(written, rate.cacheWriteMicrosPerMillion)
    + priced(outputTokens, rate.outputMicrosPerMillion);
}
