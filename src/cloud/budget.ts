import type { ModelClient, ModelResponse } from "../agent/index.js";
import { isModelDown } from "../model/busy.js";
import { ModelHttpError } from "../model/openai-compatible.js";
import { isCallNotSent, isCallRejected } from "../billing/call-boundary.js";
import { actualModelMicros, ceilingModelMicros, hasCacheConflict, reserveInputTokens, reserveModelMicros, type MoneyCostPolicy } from "../billing/cost.js";
import { localDate } from "../pa/clock.js";
import type { SearchHit, SearchProvider } from "../tools/index.js";
import type { CloudDb, UsageAudit, UsageBlockReason, UsageScope, UsageStatus } from "./db.js";

/** 搜索接口不返回 token，用配置的等价内部单位预留；这不是供应商账单。 */
export const SEARCH_TOKENS = 5_000;
/** 「够不够再说一句」按这么大的请求估；线上真实的对话请求 11.5 KB 起，随历史变长 */
const CHAT_REQUEST_BYTES = 16 * 1024;
const RESERVATION_MS = 10 * 60 * 1000;

export class BudgetError extends Error {
  readonly reason: UsageBlockReason | "unknown";

  constructor(reason: UsageBlockReason | "unknown" = "global") {
    const message = reason === "visitor"
      ? "你今天的体验额度用完了"
      : reason === "background"
        ? "今天的后台额度用完了"
        : reason === "idempotency"
          ? "这次调用的预算凭据已经结束，未再次发出请求"
          : reason === "guarded"
            ? "用量记录超过上界，已暂停新的付费调用"
          : reason === "cost"
            ? "这份试用的三元总额度已不足，未发出请求"
          : reason === "pricing"
            ? "当前调用没有可核对的价格上界，未发出请求"
        : reason === "unknown"
          ? "暂时无法确认体验额度"
          : "今天的体验总额度用完了";
    super(message);
    this.name = "BudgetError";
    this.reason = reason;
  }
}

export interface Budget {
  /** 兼容旧入口；只表示全站交互是否可接受新调用。 */
  open(): Promise<boolean>;
  status(visitorId: string | null, scope: UsageScope): Promise<UsageStatus>;
  wrapModel(model: ModelClient): ModelClient;
  wrapModel(visitorId: string | null, scope: UsageScope, model: ModelClient): ModelClient;
  /** 路由器的每个供应商都须先单独包装，保证回退是第二笔独立预留与结算。 */
  wrapModelAttempt(
    visitorId: string | null,
    scope: UsageScope,
    provider: string,
    model: ModelClient,
    /**
     * maxOutputTokens：这个客户端自己的输出上限，可以高过全站的；不传就用全站的。
     * hasFallback：用不了时还有别的模型接着答，被拒绝也先占着这一句，不还。
     */
    metadata?: { modelId?: string; cacheTtl?: "5m" | "1h"; maxOutputTokens?: number; hasFallback?: boolean },
  ): ModelClient;
  wrapSearch(search: SearchProvider): SearchProvider;
  wrapSearch(visitorId: string | null, scope: UsageScope, search: SearchProvider): SearchProvider;
}

type AtomicBudgetDb = Pick<CloudDb, "reserveUsage" | "settleUsage" | "releaseUsage" | "usageStatus"> & Partial<Pick<CloudDb, "commitMessage" | "releaseMessage">>;
type LegacyBudgetDb = Pick<CloudDb, "addUsage">;

export interface BudgetOptions {
  db: AtomicBudgetDb | LegacyBudgetDb;
  dailyTokens: number;
  visitorDailyTokens?: number;
  backgroundDailyTokens?: number;
  trialTotalTokens?: number;
  interactiveTrialTokens?: number;
  visitorTrialTokens?: number;
  backgroundTrialTokens?: number;
  trialUserCapacity?: number;
  modelMaxOutputTokens?: number;
  searchTokens?: number;
  moneyCostPolicy?: MoneyCostPolicy;
  /** 每花一笔说一声；没有价格表时金额是 0 */
  onSpend?: (spend: { visitorId: string | null; kind: "model" | "search"; costMicros: number }) => void;
  now: () => Date;
}

export interface TrialBudgetPlan {
  trialTotalTokens: number;
  interactiveTrialTokens: number;
  visitorTrialTokens: number;
  backgroundTrialTokens: number;
  trialUserCapacity: number;
}

export interface ValidatedTrialBudgetPlan extends TrialBudgetPlan {
  guaranteedUsers: number;
  unallocatedTokens: number;
}

/** 配置校验只证明预算池算术成立，不代表真实成本目标已经达成。 */
export function validateTrialBudgetPlan(plan: TrialBudgetPlan): ValidatedTrialBudgetPlan {
  for (const [name, value] of Object.entries(plan)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} 必须是正整数`);
  }
  if (plan.interactiveTrialTokens + plan.backgroundTrialTokens > plan.trialTotalTokens) {
    throw new Error("前台池和后台池超过试用全周期硬上限");
  }
  const needed = plan.visitorTrialTokens * plan.trialUserCapacity;
  if (plan.interactiveTrialTokens < needed) {
    throw new Error(`前台池不足：${String(plan.trialUserCapacity)} 人保障需要至少 ${String(needed)} 单位`);
  }
  return {
    ...plan,
    guaranteedUsers: Math.floor(plan.interactiveTrialTokens / plan.visitorTrialTokens),
    unallocatedTokens: plan.trialTotalTokens - plan.interactiveTrialTokens - plan.backgroundTrialTokens,
  };
}

function atomic(db: AtomicBudgetDb | LegacyBudgetDb): db is AtomicBudgetDb {
  return "reserveUsage" in db && "settleUsage" in db && "releaseUsage" in db && "usageStatus" in db;
}

function bytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value));
  } catch {
    return 0;
  }
}

function modelAudit(
  response: ModelResponse,
  requestBytes: number,
  provider?: string,
  metadata?: { modelId?: string; cacheTtl?: "5m" | "1h"; pricingPolicy?: string },
  actualCostMicros?: number | null,
  costBasis?: "provider_usage_categories" | "provider_usage_worst_input" | "reserved_upper_bound" | null,
): UsageAudit {
  return {
    actualTokens: response.usage.inputTokens + response.usage.outputTokens,
    providerInputTokens: response.usage.inputTokens,
    providerOutputTokens: response.usage.outputTokens,
    providerCachedInputTokens: response.usage.cachedInputTokens ?? null,
    providerCacheWriteInputTokens: response.usage.cacheWriteInputTokens ?? null,
    providerReasoningTokens: response.usage.reasoningTokens ?? null,
    providerCacheTtl: metadata?.cacheTtl ?? null,
    searchRequests: 0,
    resultCount: 0,
    requestBytes,
    responseBytes: bytes({ text: response.text, toolCalls: response.toolCalls }),
    basis: "provider_usage",
    ...(provider === undefined ? {} : { provider }),
    failureCode: null,
    actualCostMicros: actualCostMicros ?? null,
    providerModel: metadata?.modelId ?? null,
    pricingPolicy: metadata?.pricingPolicy ?? null,
    costBasis: costBasis ?? null,
  };
}

function searchAudit(results: readonly SearchHit[], requestBytes: number, estimate: number, actualCostMicros?: number | null, pricingPolicy?: string): UsageAudit {
  return {
    actualTokens: estimate,
    providerInputTokens: null,
    providerOutputTokens: null,
    providerCachedInputTokens: null,
    providerCacheWriteInputTokens: null,
    providerReasoningTokens: null,
    providerCacheTtl: null,
    searchRequests: 1,
    resultCount: results.length,
    requestBytes,
    responseBytes: bytes(results),
    basis: "configured_search_estimate",
    provider: "search",
    failureCode: null,
    actualCostMicros: actualCostMicros ?? null,
    providerModel: null,
    pricingPolicy: pricingPolicy ?? null,
    costBasis: actualCostMicros === null || actualCostMicros === undefined ? null : "configured_search_max",
  };
}

function failureCode(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "aborted";
  return error instanceof Error ? error.name.slice(0, 80) : "unknown_error";
}

function failureAudit(input: {
  amount: number;
  requestBytes: number;
  provider: string;
  error: unknown;
  search: boolean;
  reservedCostMicros?: number | null;
  modelId?: string;
  cacheTtl?: "5m" | "1h";
  pricingPolicy?: string;
}): UsageAudit {
  return {
    actualTokens: input.amount,
    providerInputTokens: null,
    providerOutputTokens: null,
    providerCachedInputTokens: null,
    providerCacheWriteInputTokens: null,
    providerReasoningTokens: null,
    providerCacheTtl: input.cacheTtl ?? null,
    searchRequests: input.search ? 1 : 0,
    resultCount: 0,
    requestBytes: input.requestBytes,
    responseBytes: 0,
    basis: "conservative_failure_reservation",
    provider: input.provider,
    failureCode: failureCode(input.error),
    actualCostMicros: input.reservedCostMicros ?? null,
    providerModel: input.modelId ?? null,
    pricingPolicy: input.pricingPolicy ?? null,
    costBasis: input.reservedCostMicros === null || input.reservedCostMicros === undefined ? null : "reserved_upper_bound",
  };
}

/**
 * 原子预算规则：
 * 1. 调用前在 Postgres 里预留；并发进程不能一起越过硬上限。
 * 2. 成功后用供应商 usage 结算并释放差额；搜索只记配置估算，不伪装成账单。
 *    预留按 2 字节 1 个输入 token 算，另外交一个天花板（1 字节 1 个）：实际在两者之间按实记账，
 *    超过天花板才全站停用。
 * 3. 调用已发出后抛错且供应商用量未知时，按预留量保守结算并记录去敏错误分类；
 *    这样重试/回退必须重新通过预算门，不能静默吃掉其他访客的保障。
 */
export function createBudget(options: BudgetOptions): Budget {
  const visitorLimit = options.visitorDailyTokens ?? options.dailyTokens;
  const backgroundLimit = options.backgroundDailyTokens ?? Math.max(1, Math.floor(options.dailyTokens / 4));
  const trialTotal = options.trialTotalTokens ?? options.dailyTokens;
  const trialBackground = options.backgroundTrialTokens ?? Math.max(1, Math.min(backgroundLimit, trialTotal - 1));
  const trialInteractive = options.interactiveTrialTokens ?? Math.max(1, trialTotal - trialBackground);
  const trialVisitor = options.visitorTrialTokens ?? Math.max(1, Math.min(visitorLimit, trialInteractive));
  validateTrialBudgetPlan({
    trialTotalTokens: trialTotal,
    interactiveTrialTokens: trialInteractive,
    visitorTrialTokens: trialVisitor,
    backgroundTrialTokens: trialBackground,
    trialUserCapacity: options.trialUserCapacity ?? 1,
  });
  const maxOutput = options.modelMaxOutputTokens ?? Math.max(1, Math.floor(Math.min(32_768, options.dailyTokens) / 5));
  const interactiveReservation = Math.max(1, Math.ceil(maxOutput * 3) + 1);
  const backgroundReservation = Math.max(1, Math.ceil(maxOutput * 2) + 1);
  const searchEstimate = options.searchTokens ?? SEARCH_TOKENS;

  // 旧数据库滚动升级期间仍然 fail-closed；部署迁移后所有真实调用走下面的原子路径。
  let legacyDay = "";
  let legacySpent = 0;
  let legacyKnown = false;
  async function legacyStatus(): Promise<UsageStatus> {
    const day = localDate(options.now());
    if (legacyDay !== day) {
      legacyDay = day;
      legacySpent = 0;
      legacyKnown = false;
    }
    if (!legacyKnown) {
      try {
        legacySpent = await (options.db as LegacyBudgetDb).addUsage(day, 0);
        legacyKnown = true;
      } catch {
        return { state: "unknown", globalRemaining: 0, visitorRemaining: 0, backgroundRemaining: 0 };
      }
    }
    const remaining = Math.max(0, options.dailyTokens - legacySpent);
    return { state: remaining > 0 ? "available" : "global", globalRemaining: remaining, visitorRemaining: remaining, backgroundRemaining: remaining };
  }

  async function status(visitorId: string | null, scope: UsageScope): Promise<UsageStatus> {
    if (!atomic(options.db)) return legacyStatus();
    try {
      const found = await options.db.usageStatus(
        localDate(options.now()),
        visitorId,
        options.dailyTokens,
        visitorLimit,
        backgroundLimit,
        trialTotal,
        trialInteractive,
        trialVisitor,
        trialBackground,
      );
      const normalized = scope === "interactive" && found.state === "background" ? { ...found, state: "available" as const } : found;
      const required = scope === "background" ? backgroundReservation : interactiveReservation;
      const enough = (value: number | undefined): boolean => value === undefined || value >= required;
      if (normalized.costRemainingMicros !== undefined) {
        // 剩下的钱不够占一句对话，就是用完了；没有价格表时一句也发不出去
        const rate = options.moneyCostPolicy?.models.original;
        const oneCall = reserveModelMicros(options.moneyCostPolicy, "original", rate?.modelId, rate?.cacheTtl ?? undefined, CHAT_REQUEST_BYTES, maxOutput);
        if (oneCall === null) return { ...normalized, state: "unknown" };
        if (normalized.costRemainingMicros < oneCall) return { ...normalized, state: "visitor" };
      }
      const globalRemaining = Math.min(normalized.globalRemaining, normalized.trialGlobalRemaining ?? normalized.globalRemaining);
      const visitorRemaining = Math.min(normalized.visitorRemaining, normalized.trialVisitorRemaining ?? normalized.visitorRemaining);
      const backgroundRemaining = Math.min(normalized.backgroundRemaining, normalized.trialBackgroundRemaining ?? normalized.backgroundRemaining);
      if (globalRemaining < required) {
        return { ...normalized, state: "global", tomorrow: enough(normalized.trialGlobalRemaining) && enough(normalized.trialInteractiveRemaining) };
      }
      if (scope === "interactive" && (normalized.trialInteractiveRemaining ?? globalRemaining) < required) return { ...normalized, state: "global" };
      if (visitorId !== null && visitorRemaining < required) return { ...normalized, state: "visitor", tomorrow: enough(normalized.trialVisitorRemaining) };
      if (scope === "background" && backgroundRemaining < required) return { ...normalized, state: "background" };
      return normalized;
    } catch {
      return { state: "unknown", globalRemaining: 0, visitorRemaining: 0, backgroundRemaining: 0 };
    }
  }

  async function reserve(visitorId: string | null, scope: UsageScope, kind: "model" | "search", amount: number, taskKey?: string, reservedCostMicros?: number | null): Promise<string> {
    if (!atomic(options.db)) {
      const found = await legacyStatus();
      if (found.state !== "available") throw new BudgetError(found.state);
      return "legacy";
    }
    const found = await options.db.reserveUsage({
      day: localDate(options.now()),
      idempotencyKey: crypto.randomUUID(),
      visitorId,
      scope,
      kind,
      taskKey: taskKey ?? crypto.randomUUID(),
      reservedTokens: amount,
      globalLimit: options.dailyTokens,
      visitorLimit,
      backgroundLimit,
      trialGlobalLimit: trialTotal,
      interactiveTrialLimit: trialInteractive,
      visitorTrialLimit: trialVisitor,
      backgroundTrialLimit: trialBackground,
      expiresAt: new Date(options.now().getTime() + RESERVATION_MS).toISOString(),
      reservedCostMicros: reservedCostMicros ?? null,
      pricingPolicy: options.moneyCostPolicy?.id ?? null,
    });
    if (found.state !== "reserved") throw new BudgetError(found.state);
    return found.reservationId;
  }

  async function settle(id: string, audit: UsageAudit, visitorId: string | null): Promise<void> {
    options.onSpend?.({ visitorId, kind: audit.searchRequests > 0 ? "search" : "model", costMicros: audit.actualCostMicros ?? 0 });
    if (id === "legacy") {
      legacySpent = await (options.db as LegacyBudgetDb).addUsage(legacyDay, audit.actualTokens);
      return;
    }
    if (atomic(options.db)) await options.db.settleUsage(id, audit);
  }

  /** 按真正发出去的请求体算；请求体拼不出来时，发送那一步会以「没有发出」失败并退还 */
  function measure(model: ModelClient, request: Parameters<ModelClient["complete"]>[0]): number {
    const body = { system: request.system, messages: request.messages, tools: request.tools };
    try {
      return model.requestBytes?.(body) ?? bytes(body);
    } catch {
      return bytes(body);
    }
  }

  async function commitMessage(visitorId: string | null, taskKey: string | undefined): Promise<void> {
    if (visitorId !== null && taskKey !== undefined && atomic(options.db)) await options.db.commitMessage?.(visitorId, taskKey);
  }

  async function releaseMessage(visitorId: string | null, taskKey: string | undefined): Promise<void> {
    if (visitorId !== null && taskKey !== undefined && atomic(options.db)) await options.db.releaseMessage?.(visitorId, taskKey);
  }

  async function releaseNotSent(id: string, requestBytes: number, provider: string, error: unknown, search: boolean, metadata?: { modelId?: string; cacheTtl?: "5m" | "1h" }, reservedCostMicros?: number | null): Promise<void> {
    if (id === "legacy") return;
    if (atomic(options.db)) {
      await options.db.releaseUsage(id, isCallRejected(error) ? "provider_rejected" : "provider_not_sent", {
        requestBytes,
        billing: isCallRejected(error) ? "rejected" : "not_sent",
        provider,
        ...(metadata?.modelId === undefined ? {} : { providerModel: metadata.modelId }),
        ...(metadata?.cacheTtl === undefined ? {} : { providerCacheTtl: metadata.cacheTtl }),
        ...(options.moneyCostPolicy?.id === undefined ? {} : { pricingPolicy: options.moneyCostPolicy.id }),
        ...(reservedCostMicros === null || reservedCostMicros === undefined ? {} : { reservedCostMicros }),
        failureCode: failureCode(error),
        searchRequests: search ? 0 : undefined,
      });
    }
  }

  function modelArgs(
    first: ModelClient | string | null,
    second?: UsageScope,
    third?: ModelClient,
  ): { visitorId: string | null; scope: UsageScope; model: ModelClient } {
    return typeof first === "object" && first !== null && "complete" in first
      ? { visitorId: null, scope: "interactive", model: first }
      : { visitorId: first as string | null, scope: second ?? "interactive", model: third as ModelClient };
  }

  function searchArgs(
    first: SearchProvider | string | null,
    second?: UsageScope,
    third?: SearchProvider,
  ): { visitorId: string | null; scope: UsageScope; search: SearchProvider } {
    return typeof first === "object" && first !== null && "search" in first
      ? { visitorId: null, scope: "interactive", search: first }
      : { visitorId: first as string | null, scope: second ?? "interactive", search: third as SearchProvider };
  }

  const budget: Budget = {
    async open() {
      return (await status(null, "interactive")).state === "available";
    },
    status,
    wrapModel(first: ModelClient | string | null, second?: UsageScope, third?: ModelClient): ModelClient {
      const { visitorId, scope, model } = modelArgs(first, second, third);
      return budget.wrapModelAttempt(visitorId, scope, "original", model);
    },
    wrapModelAttempt(visitorId, scope, provider, model, metadata) {
      return {
        async complete(request) {
          const requestBytes = measure(model, request);
          const outputCap = metadata?.maxOutputTokens ?? maxOutput;
          // 单个任务可以要求更低的输出上限，不能调高。访客这边说好了更低的，就只按那么多预留
          const outputLimit = Math.min(outputCap, request.maxOutputTokens ?? outputCap);
          // 交互为输入上下文留出输出余量；共享早报使用单独的后台池。
          // 完整请求 JSON 的 UTF-8 字节数是输入 token 的天花板，包含工具 schema；预留只占一半。
          const amount = Math.max(
            scope === "background" ? backgroundReservation : outputLimit < maxOutput ? 0 : interactiveReservation,
            reserveInputTokens(requestBytes) + outputLimit,
          );
          const ceilingTokens = Math.max(amount, requestBytes + outputLimit);
          const ceilingCostMicros = ceilingModelMicros(options.moneyCostPolicy, provider, metadata?.modelId, metadata?.cacheTtl, requestBytes, outputLimit);
          const reservedCostMicros = reserveModelMicros(options.moneyCostPolicy, provider, metadata?.modelId, metadata?.cacheTtl, requestBytes, outputLimit);
          const reservation = await reserve(visitorId, scope, "model", amount, request.auditTaskId, reservedCostMicros);
          try {
            const response = await model.complete({ ...request, maxOutputTokens: outputLimit });
            await commitMessage(visitorId, request.auditTaskId);
            const actualCostMicros = actualModelMicros(options.moneyCostPolicy, provider, metadata?.modelId, metadata?.cacheTtl, response);
            const settledCostMicros = actualCostMicros ?? reservedCostMicros;
            await settle(reservation, { ...modelAudit(
              response,
              requestBytes,
              provider,
              { ...metadata, pricingPolicy: options.moneyCostPolicy?.id },
              settledCostMicros,
              settledCostMicros === null ? null : actualCostMicros === null ? "reserved_upper_bound"
                : hasCacheConflict(response.usage) ? "provider_usage_worst_input" : "provider_usage_categories",
            ), ceilingTokens, ceilingCostMicros }, visitorId);
            return response;
          } catch (error) {
            if (isCallNotSent(error)) {
              // 瞬时 HTTP 类错误可能由路由器回退；保留同一句的占位，
              // 成功回退只会幂等确认一次。真实本地预检错误会立即释放。
              if (metadata?.hasFallback !== true && !(error instanceof ModelHttpError && [0, 408, 500, 502, 503, 504].includes(error.status))) {
                await releaseMessage(visitorId, request.auditTaskId);
              }
              await releaseNotSent(reservation, requestBytes, provider, error, false, metadata, reservedCostMicros);
              throw error;
            }
            // 对方用不了，这句就没接住：钱照旧记，句数不扣。占位留给接着答的模型，问完还没确认就会还
            if (!isModelDown(error)) await commitMessage(visitorId, request.auditTaskId);
            // 请求已经越过预算门后，供应商失败是否计费不可知；保守按预留量计费，
            // 让回退成为下一笔独立预留，避免失败重试把其他访客的保障静默吃掉。
            await settle(reservation, failureAudit({ amount, requestBytes, provider, error, search: false, reservedCostMicros, modelId: metadata?.modelId, cacheTtl: metadata?.cacheTtl, pricingPolicy: options.moneyCostPolicy?.id }), visitorId);
            throw error;
          }
        },
      };
    },
    wrapSearch(first: SearchProvider | string | null, second?: UsageScope, third?: SearchProvider): SearchProvider {
      const { visitorId, scope, search } = searchArgs(first, second, third);
      return {
        async search(query, opts) {
          const reservedCostMicros = options.moneyCostPolicy?.searchMaxMicros ?? null;
          const reservation = await reserve(visitorId, scope, "search", searchEstimate, opts.auditTaskId, reservedCostMicros);
          try {
            const results = await search.search(query, opts);
            await commitMessage(visitorId, opts.auditTaskId);
            await settle(reservation, searchAudit(results, Buffer.byteLength(query), searchEstimate, reservedCostMicros, options.moneyCostPolicy?.id), visitorId);
            return results;
          } catch (error) {
            if (isCallNotSent(error)) {
              await releaseMessage(visitorId, opts.auditTaskId);
              await releaseNotSent(reservation, Buffer.byteLength(query), "search", error, true, undefined, reservedCostMicros);
              throw error;
            }
            await commitMessage(visitorId, opts.auditTaskId);
            await settle(reservation, failureAudit({
              amount: searchEstimate,
              requestBytes: Buffer.byteLength(query),
              provider: "search",
              error,
              search: true,
              reservedCostMicros,
              pricingPolicy: options.moneyCostPolicy?.id,
            }), visitorId);
            throw error;
          }
        },
      };
    },
  };
  return budget;
}
