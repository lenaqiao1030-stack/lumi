import type { ModelAttemptAudit } from "../model/index.js";

/** 每次模型调用记一行：只有用量和配置，没有正文 */
export function modelAttemptLog(
  attempt: ModelAttemptAudit,
  config: { modelId: string | null; cacheTtl: "5m" | null; pricingPolicy: string | null },
): string {
  return JSON.stringify({
    event: "model_attempt",
    task: attempt.task,
    provider: attempt.provider,
    model_id: config.modelId,
    cache_ttl: config.cacheTtl,
    pricing_policy: config.pricingPolicy,
    status: attempt.status,
    // 从发出到收完，不含预留、结算和排队；没有发出去是 null
    latency_ms: attempt.latencyMs ?? null,
    // 写到输出上限被截断；没有回答时是 null
    truncated: attempt.status === "success" ? attempt.truncated === true : null,
    error_kind: attempt.errorKind ?? null,
    input_tokens: attempt.usage?.inputTokens ?? null,
    output_tokens: attempt.usage?.outputTokens ?? null,
    cached_input_tokens: attempt.usage?.cachedInputTokens ?? null,
    cache_write_input_tokens: attempt.usage?.cacheWriteInputTokens ?? null,
    // 供应商报的缓存数字互相矛盾，这次按最贵的输入单价算；没有用量时是 null
    cache_conflict: attempt.usage === undefined ? null : attempt.usage.cacheConflict === true,
    reasoning_tokens: attempt.usage?.reasoningTokens ?? null,
    // 哪一类（chat、research、recheck）、这一类先问谁；没有备用模型时是 null
    route: attempt.route?.kind ?? null,
    route_first: attempt.route?.first ?? null,
    // 升级：便宜的不行，换主模型重答
    escalated: attempt.route?.switched?.from === "candidate",
    escalation_reason: attempt.route?.switched?.from === "candidate" ? attempt.route.switched.reason : null,
    // 反过来：主模型没回应，换备用模型
    backup_reason: attempt.route?.switched?.from === "original" ? attempt.route.switched.reason : null,
  });
}
