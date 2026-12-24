import type { ResearchStats } from "../assistant/harness/meter.js";
import { actualModelMicros, type MoneyCostPolicy } from "../billing/cost.js";

/** 每次查完记一行，用来比改前改后花了多少、用了多久。没有查询、网页内容和网址 */
export function researchLog(
  stats: ResearchStats,
  policy: MoneyCostPolicy | undefined,
): string {
  const sum = (pick: (usage: ResearchStats["usages"][number]) => number | undefined): number =>
    stats.usages.reduce((total, usage) => total + (pick(usage) ?? 0), 0);
  let micros: number | null = policy === undefined ? null : (stats.searches - stats.searchesFailed) * policy.searchMaxMicros;
  for (const usage of stats.usages) {
    const provider = usage.provider ?? "original";
    const rate = policy?.models[provider];
    const one = actualModelMicros(policy, provider, rate?.modelId, rate?.cacheTtl ?? undefined, { text: "", toolCalls: [], usage });
    micros = one === null || micros === null ? null : micros + one;
  }
  return JSON.stringify({
    event: "research_done",
    task: stats.task,
    method: stats.method,
    ok: stats.ok,
    rounds: stats.rounds,
    searches: stats.searches,
    pages_tried: stats.pagesTried,
    pages_read: stats.pagesRead,
    model_calls: stats.modelCalls,
    total_ms: stats.ms.total,
    // 同时进行的只算一遍；search_ms 和 model_ms 包含 queued_ms
    search_ms: stats.ms.search,
    read_ms: stats.ms.read,
    pick_ms: stats.ms.pick,
    model_ms: stats.ms.model,
    queued_ms: stats.ms.queued,
    input_tokens: sum((usage) => usage.inputTokens),
    output_tokens: sum((usage) => usage.outputTokens),
    cached_input_tokens: sum((usage) => usage.cachedInputTokens),
    // 只算成功的；有失败的时候，记账那边可能按预留另外记了钱。没有价格表是 null
    cost_yuan: micros === null ? null : micros / 1_000_000,
    searches_failed: stats.searchesFailed,
    model_failed: stats.modelFailed,
  });
}
