import type { ModelClient, ModelResponse, RouteStep } from "../agent/index.js";
import type { SpendPlan } from "../assistant/quota.js";
import { ModelUnavailableError, isModelDown } from "../model/busy.js";
import { ModelHttpError } from "../model/openai-compatible.js";
import { isCallNotSent, isCallRejected, markCallNotSent } from "../billing/call-boundary.js";
import { actualModelMicros, ceilingModelMicros, hasCacheConflict, modelMicros, reserveInputTokens, reserveModelMicros, type MoneyCostPolicy } from "../billing/cost.js";
import { beijingDate } from "../pa/clock.js";
import type { SearchHit, SearchProvider } from "../tools/index.js";
import { CloudDbError, type CloudDb, type UsageAudit, type UsageBlockReason, type UsageFailureAudit, type UsageGuard, type UsageReservationRequest, type UsageScope, type UsageStatus } from "./db.js";
import { isProviderFailure, type FailureCap } from "./failures.js";
import { waitUnlessStopped } from "./patient-fetch.js";
import type { BriefingBundleBudget } from "./briefing-monthly-budget.js";

/** 搜索接口不返回 token，用配置的等价内部单位预留；这不是供应商账单。 */
export const SEARCH_TOKENS = 5_000;
/** 「够不够再说一句」按这么大的请求估；线上真实的对话请求 11.5 KB 起，随历史变长 */
const CHAT_REQUEST_BYTES = 16 * 1024;
const RESERVATION_MS = 10 * 60 * 1000;
/** 断线、超时没有用量：输入按 3 字节 1 个 token、输出按 600 估。线上每个输入 token 合 3.43 到 4.73 字节，输出最多 470 */
const FAILED_BYTES_PER_TOKEN = 3;
const FAILED_OUTPUT_TOKENS = 600;
/** 钱只是被正在进行的事占着时，最多等它结算这么久 */
const HOLD_WAIT_MS = 30_000;
const HOLD_POLL_MS = 500;

export class BudgetError extends Error {
  /** closed：邀请停用或到期了；failures：今天对方坏的次数太多 */
  readonly reason: UsageBlockReason | "unknown" | "closed" | "failures";

  constructor(reason: BudgetError["reason"] = "global") {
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
          : reason === "closed"
            ? "这份试用已经停用或到期，未发出请求"
          : reason === "failures"
            ? "今天连不上的次数太多，未发出请求"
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
     * draft：答得不合格还会换一家重答，不合格的那份不算一句话。
     */
    metadata?: {
      modelId?: string;
      cacheTtl?: "5m" | "1h";
      maxOutputTokens?: number;
      hasFallback?: boolean;
      draft?: boolean;
      /** 早报月账本按完整请求天花板占款；缺失 usage、超时也按这笔上界结算。 */
      strictCostUpperBound?: boolean;
    },
  ): ModelClient;
  /** 按主模型的单价，这些要占多少钱；没有价格表是 null */
  planMicros(plan: SpendPlan): number | null;
  wrapSearch(search: SearchProvider): SearchProvider;
  wrapSearch(visitorId: string | null, scope: UsageScope, search: SearchProvider): SearchProvider;
  wrapSearchAttempt(
    visitorId: string | null,
    scope: UsageScope,
    search: SearchProvider,
    metadata?: { strictCostUpperBound?: boolean },
  ): SearchProvider;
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
  /** 说一句最多输出多少；「够不够再说一句」按它估。不传就用全站的上限 */
  chatOutputTokens?: number;
  searchTokens?: number;
  moneyCostPolicy?: MoneyCostPolicy;
  /** 共享早报首轮已经原子整包占款；子调用只在整包内结算。 */
  briefingBudget?: BriefingBundleBudget;
  /** 每花一笔说一声；没有价格表时金额是 0 */
  onSpend?: (spend: { visitorId: string | null; kind: "model" | "search"; costMicros: number }) => void;
  /** 发现全站停用时说一声；每次发现都会说，由外面限次数 */
  onGuard?: (guard: UsageGuard) => void;
  /** 传入才限一天坏几次 */
  failures?: FailureCap;
  /** 钱被占着时最多等多久；测试用 */
  holdWaitMs?: number;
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

/** 哪一类、是不是换过来的：和访客、日期在同一行，按人按天数升级率就靠它 */
function routeAudit(route: RouteStep | undefined): Pick<UsageAudit, "route" | "switchedFrom" | "switchReason"> {
  if (route === undefined) return {};
  return { route: route.kind, ...(route.switched === undefined ? {} : { switchedFrom: route.switched.from, switchReason: route.switched.reason }) };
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
  /** 用量是估的，不是按预留记的 */
  estimated?: boolean;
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
    basis: input.estimated === true ? "estimated_failure_usage" : "conservative_failure_reservation",
    provider: input.provider,
    failureCode: failureCode(input.error),
    ...(isProviderFailure(input.error) ? { providerFailure: true as const } : {}),
    actualCostMicros: input.reservedCostMicros ?? null,
    providerModel: input.modelId ?? null,
    pricingPolicy: input.pricingPolicy ?? null,
    costBasis: input.reservedCostMicros === null || input.reservedCostMicros === undefined ? null : input.estimated === true ? "estimated_failure_usage" : "reserved_upper_bound",
  };
}

/**
 * 原子预算规则：
 * 1. 调用前在 Postgres 里预留；并发进程不能一起越过硬上限。
 * 2. 成功后用供应商 usage 结算并释放差额；搜索只记配置估算，不伪装成账单。
 *    预留按 2 字节 1 个输入 token 算，另外交一个天花板（1 字节 1 个）：实际在两者之间按实记账，
 *    超过天花板才全站停用。
 * 3. 对方明确回了错误就是没有答，退还预留。断线、超时的用量不知道，按估算的用量结算；
 *    回了 200 但看不懂的，按预留结算。重试和回退都是另一笔预留。
 * 4. 钱只是被正在进行的事占着时不算用完：等它结算，最多 30 秒。
 * 5. 对方断线、超时、5xx 一天满 20 次，当天不再替这份邀请发请求。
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
  const chatOutput = Math.min(maxOutput, options.chatOutputTokens ?? maxOutput);
  const chatReservation = chatOutput < maxOutput ? reserveInputTokens(CHAT_REQUEST_BYTES) + chatOutput : interactiveReservation;
  const searchEstimate = options.searchTokens ?? SEARCH_TOKENS;

  // 旧数据库滚动升级期间仍然 fail-closed；部署迁移后所有真实调用走下面的原子路径。
  let legacyDay = "";
  let legacySpent = 0;
  let legacyKnown = false;
  async function legacyStatus(): Promise<UsageStatus> {
    const day = beijingDate(options.now());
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

  async function readStatus(db: AtomicBudgetDb, visitorId: string | null): Promise<UsageStatus> {
    return db.usageStatus(
      beijingDate(options.now()),
      visitorId,
      options.dailyTokens,
      visitorLimit,
      backgroundLimit,
      trialTotal,
      trialInteractive,
      trialVisitor,
      trialBackground,
    );
  }

  /** 一次模型请求按主模型的单价要占多少钱 */
  function mainMicros(requestBytes: number, outputTokens: number): number | null {
    const rate = options.moneyCostPolicy?.models.original;
    return reserveModelMicros(options.moneyCostPolicy, "original", rate?.modelId, rate?.cacheTtl ?? undefined, requestBytes, outputTokens);
  }

  const failedTooOften = async (visitorId: string | null): Promise<boolean> =>
    visitorId !== null && (await options.failures?.over(visitorId)) === true;
  function noteFailure(visitorId: string | null, error: unknown): void {
    if (visitorId !== null && isProviderFailure(error)) options.failures?.hit(visitorId);
  }

  async function status(visitorId: string | null, scope: UsageScope): Promise<UsageStatus> {
    const found = await moneyStatus(visitorId, scope);
    if (found.state !== "available" || !(await failedTooOften(visitorId))) return found;
    return { ...found, state: "visitor", tomorrow: true, tooManyFailures: true };
  }

  async function moneyStatus(visitorId: string | null, scope: UsageScope): Promise<UsageStatus> {
    if (!atomic(options.db)) return legacyStatus();
    try {
      const found = await readStatus(options.db, visitorId);
      if (found.guard !== undefined) {
        options.onGuard?.(found.guard);
        return { ...found, state: "global" };
      }
      const normalized = scope === "interactive" && found.state === "background" ? { ...found, state: "available" as const } : found;
      const required = scope === "background" ? backgroundReservation : chatReservation;
      const enough = (value: number | undefined): boolean => value === undefined || value >= required;
      if (normalized.costRemainingMicros !== undefined) {
        // 剩下的钱不够占一句对话，就是用完了；没有价格表时一句也发不出去。
        // 正在进行的事占着的不算用完：说话时会等它结算
        const oneCall = mainMicros(CHAT_REQUEST_BYTES, chatOutput);
        if (oneCall === null) return { ...normalized, state: "unknown" };
        if (normalized.costRemainingMicros + (normalized.costHeldMicros ?? 0) < oneCall) return { ...normalized, state: "visitor" };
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

  interface ReserveInput {
    visitorId: string | null;
    scope: UsageScope;
    kind: "model" | "search";
    amount: number;
    taskKey: string | undefined;
    costMicros: number | null;
    signal: AbortSignal;
  }

  async function reserve(input: ReserveInput): Promise<string> {
    const day = beijingDate(options.now());
    if (options.briefingBudget !== undefined && input.scope === "background"
        && input.taskKey !== undefined && new RegExp(`^briefing:${day}:(search|first)$`).test(input.taskKey)) {
      try {
        return await options.briefingBudget.reserveItem({
          day,
          taskKey: input.taskKey,
          kind: input.kind,
          reservedTokens: input.amount,
          reservedCostMicros: input.costMicros,
        });
      } catch (error) {
        const reason = error !== null && typeof error === "object" && "reason" in error ? error.reason : "background";
        throw new BudgetError(typeof reason === "string" ? reason as BudgetError["reason"] : "background");
      }
    }
    const db = options.db;
    if (!atomic(db)) {
      const found = await legacyStatus();
      if (found.state !== "available") throw new BudgetError(found.state);
      return "legacy";
    }
    if (await failedTooOften(input.visitorId)) throw new BudgetError("failures");
    const request: UsageReservationRequest = {
      day,
      idempotencyKey: crypto.randomUUID(),
      visitorId: input.visitorId,
      scope: input.scope,
      kind: input.kind,
      taskKey: input.taskKey ?? crypto.randomUUID(),
      reservedTokens: input.amount,
      globalLimit: options.dailyTokens,
      visitorLimit,
      backgroundLimit,
      trialGlobalLimit: trialTotal,
      interactiveTrialLimit: trialInteractive,
      visitorTrialLimit: trialVisitor,
      backgroundTrialLimit: trialBackground,
      expiresAt: "",
      reservedCostMicros: input.costMicros,
      pricingPolicy: options.moneyCostPolicy?.id ?? null,
    };
    const deadline = Date.now() + (options.holdWaitMs ?? HOLD_WAIT_MS);
    for (;;) {
      const found = await db.reserveUsage({ ...request, expiresAt: new Date(options.now().getTime() + RESERVATION_MS).toISOString() }).catch((error: unknown) => {
        // 数据库连不上：没有占到就没有发出去，是暂时的
        if (error instanceof CloudDbError) throw markCallNotSent(new ModelUnavailableError("down", "占用额度时数据库连不上"));
        throw error;
      });
      if (found.state === "reserved") return found.reservationId;
      if (found.closed === true) throw new BudgetError("closed");
      if (found.state === "guarded") options.onGuard?.(found.guard ?? { type: null, at: null });
      // 钱被别的事占着：问模型等一等，搜索不等
      if (found.state !== "cost" || input.kind !== "model" || !(await heldEnough(db, input))) throw new BudgetError(found.state);
      if (Date.now() >= deadline) throw markCallNotSent(new ModelUnavailableError("busy", "钱还被正在进行的事占着"));
      await waitUnlessStopped(HOLD_POLL_MS, input.signal);
    }
  }

  /** 加上占着的就够：占着的结算以后会还回来 */
  async function heldEnough(db: AtomicBudgetDb, input: ReserveInput): Promise<boolean> {
    const found = await readStatus(db, input.visitorId).catch(() => null);
    const held = found?.costHeldMicros ?? 0;
    return held > 0 && (found?.costRemainingMicros ?? 0) + held >= (input.costMicros ?? 0);
  }

  async function settle(id: string, audit: UsageAudit, visitorId: string | null): Promise<void> {
    if (audit.ceilingCostMicros !== undefined && audit.ceilingCostMicros !== null && (audit.actualCostMicros ?? 0) > audit.ceilingCostMicros) {
      options.onGuard?.({ type: "cost_overrun", at: options.now().toISOString() });
    } else if (audit.ceilingTokens !== undefined && audit.actualTokens > audit.ceilingTokens) {
      options.onGuard?.({ type: "usage_overrun", at: options.now().toISOString() });
    }
    options.onSpend?.({ visitorId, kind: audit.searchRequests > 0 ? "search" : "model", costMicros: audit.actualCostMicros ?? 0 });
    if (id.startsWith("briefing-item:") && options.briefingBudget !== undefined) {
      await options.briefingBudget.settleItem(id, audit);
      return;
    }
    if (id === "legacy") {
      legacySpent = await (options.db as LegacyBudgetDb).addUsage(legacyDay, audit.actualTokens);
      return;
    }
    if (atomic(options.db)) await options.db.settleUsage(id, audit);
  }

  /** 按真正发出去的请求体算；请求体拼不出来时，发送那一步会以「没有发出」失败并退还 */
  function measure(model: ModelClient, request: Parameters<ModelClient["complete"]>[0]): number {
    const body = {
      system: request.system,
      messages: request.messages,
      tools: request.tools,
      ...(request.maxOutputTokens === undefined ? {} : { maxOutputTokens: request.maxOutputTokens }),
    };
    try {
      return model.requestBytes?.(request) ?? bytes(body);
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

  /** 不花钱的一次：退还预留，只留下为什么 */
  async function release(id: string, code: string, audit: UsageFailureAudit): Promise<void> {
    if (id.startsWith("briefing-item:") && options.briefingBudget !== undefined) {
      await options.briefingBudget.releaseItem(id, code, audit);
      return;
    }
    if (id === "legacy" || !atomic(options.db)) return;
    await options.db.releaseUsage(id, code, {
      ...audit,
      ...(options.moneyCostPolicy?.id === undefined ? {} : { pricingPolicy: options.moneyCostPolicy.id }),
    });
  }

  async function releaseNotSent(id: string, requestBytes: number, provider: string, error: unknown, search: boolean, metadata?: { modelId?: string; cacheTtl?: "5m" | "1h" }, reservedCostMicros?: number | null, route?: RouteStep): Promise<void> {
    await release(id, isCallRejected(error) ? "provider_rejected" : "provider_not_sent", {
      requestBytes,
      billing: isCallRejected(error) ? "rejected" : "not_sent",
      provider,
      ...(metadata?.modelId === undefined ? {} : { providerModel: metadata.modelId }),
      ...(metadata?.cacheTtl === undefined ? {} : { providerCacheTtl: metadata.cacheTtl }),
      ...(reservedCostMicros === null || reservedCostMicros === undefined ? {} : { reservedCostMicros }),
      failureCode: failureCode(error),
      ...(isProviderFailure(error) ? { providerFailure: true as const } : {}),
      searchRequests: search ? 0 : undefined,
      ...routeAudit(route),
    });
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
    planMicros(plan) {
      const searchMicros = options.moneyCostPolicy?.searchMaxMicros;
      if (searchMicros === undefined) return null;
      let total = plan.searches * searchMicros;
      for (const call of plan.calls) {
        const micros = mainMicros(call.requestBytes, call.outputTokens);
        if (micros === null) return null;
        total += micros;
      }
      return total;
    },
    wrapModel(first: ModelClient | string | null, second?: UsageScope, third?: ModelClient): ModelClient {
      const { visitorId, scope, model } = modelArgs(first, second, third);
      return budget.wrapModelAttempt(visitorId, scope, "original", model);
    },
    wrapModelAttempt(visitorId, scope, provider, model, metadata) {
      return {
        async complete(request) {
          const outputCap = metadata?.maxOutputTokens ?? maxOutput;
          // 单个任务可以要求更低的输出上限，不能调高。访客这边说好了更低的，就只按那么多预留
          const outputLimit = Math.min(outputCap, request.maxOutputTokens ?? outputCap);
          const requestBytes = measure(model, { ...request, maxOutputTokens: outputLimit });
          // 交互为输入上下文留出输出余量；共享早报使用单独的后台池。
          // 完整请求 JSON 的 UTF-8 字节数是输入 token 的天花板，包含工具 schema；预留只占一半。
          const estimatedAmount = Math.max(
            scope === "background" ? backgroundReservation : outputLimit < maxOutput ? 0 : interactiveReservation,
            reserveInputTokens(requestBytes) + outputLimit,
          );
          const ceilingTokens = metadata?.strictCostUpperBound === true
            ? Math.max(1, requestBytes + outputLimit)
            : Math.max(estimatedAmount, requestBytes + outputLimit);
          const amount = metadata?.strictCostUpperBound === true ? ceilingTokens : estimatedAmount;
          const ceilingCostMicros = ceilingModelMicros(options.moneyCostPolicy, provider, metadata?.modelId, metadata?.cacheTtl, requestBytes, outputLimit);
          const reservedCostMicros = metadata?.strictCostUpperBound === true
            ? ceilingCostMicros
            : reserveModelMicros(options.moneyCostPolicy, provider, metadata?.modelId, metadata?.cacheTtl, requestBytes, outputLimit);
          const reservation = await reserve({
            visitorId, scope, kind: "model", amount, taskKey: request.auditTaskId, costMicros: reservedCostMicros, signal: request.signal,
          });
          try {
            const response = await model.complete({ ...request, maxOutputTokens: outputLimit });
            const unusable = metadata?.draft === true && (request.check?.(response) ?? null) !== null;
            if (!unusable) await commitMessage(visitorId, request.auditTaskId);
            const zeroUsage = metadata?.strictCostUpperBound === true
              && response.usage.inputTokens + response.usage.outputTokens <= 0;
            const actualCostMicros = zeroUsage ? null : actualModelMicros(options.moneyCostPolicy, provider, metadata?.modelId, metadata?.cacheTtl, response);
            const settledCostMicros = actualCostMicros ?? reservedCostMicros;
            const audit = modelAudit(
              response,
              requestBytes,
              provider,
              { ...metadata, pricingPolicy: options.moneyCostPolicy?.id },
              settledCostMicros,
              settledCostMicros === null ? null : actualCostMicros === null ? "reserved_upper_bound"
                : hasCacheConflict(response.usage) ? "provider_usage_worst_input" : "provider_usage_categories",
            );
            await settle(reservation, {
              ...audit,
              ...(zeroUsage ? { actualTokens: amount, basis: "conservative_failure_reservation" as const } : {}),
              ceilingTokens,
              ceilingCostMicros,
              ...routeAudit(request.route),
            }, visitorId);
            return response;
          } catch (error) {
            noteFailure(visitorId, error);
            if (isCallNotSent(error)) {
              // 瞬时 HTTP 类错误可能由路由器回退；保留同一句的占位，
              // 成功回退只会幂等确认一次。真实本地预检错误会立即释放。
              if (metadata?.hasFallback !== true && !(error instanceof ModelHttpError && [0, 408, 500, 502, 503, 504].includes(error.status))) {
                await releaseMessage(visitorId, request.auditTaskId);
              }
              await releaseNotSent(reservation, requestBytes, provider, error, false, metadata, reservedCostMicros, request.route);
              throw error;
            }
            // 对方用不了，这句就没接住：钱照旧记，句数不扣。占位留给接着答的模型，问完还没确认就会还
            if (!isModelDown(error) && metadata?.draft !== true) await commitMessage(visitorId, request.auditTaskId);
            // 断线、超时：对方按实际用掉的收，用量不知道，按估算的记；看不懂的回答按预留记
            const estimated = isModelDown(error);
            const failedOutput = Math.min(outputLimit, FAILED_OUTPUT_TOKENS);
            const failedInput = Math.ceil(requestBytes / FAILED_BYTES_PER_TOKEN);
            await settle(reservation, { ...routeAudit(request.route), ...failureAudit({
              amount: metadata?.strictCostUpperBound === true ? amount : estimated ? failedInput + failedOutput : amount,
              requestBytes,
              provider,
              error,
              search: false,
              reservedCostMicros: metadata?.strictCostUpperBound === true
                ? reservedCostMicros
                : estimated ? modelMicros(options.moneyCostPolicy, provider, metadata?.modelId, metadata?.cacheTtl, failedInput, failedOutput) : reservedCostMicros,
              modelId: metadata?.modelId,
              cacheTtl: metadata?.cacheTtl,
              pricingPolicy: options.moneyCostPolicy?.id,
              estimated,
            }) }, visitorId);
            throw error;
          }
        },
      };
    },
    wrapSearch(first: SearchProvider | string | null, second?: UsageScope, third?: SearchProvider): SearchProvider {
      const { visitorId, scope, search } = searchArgs(first, second, third);
      return budget.wrapSearchAttempt(visitorId, scope, search);
    },
    wrapSearchAttempt(visitorId, scope, search, metadata) {
      return {
        async search(query, opts) {
          const reservedCostMicros = options.moneyCostPolicy?.searchMaxMicros ?? null;
          const reservation = await reserve({
            visitorId, scope, kind: "search", amount: searchEstimate, taskKey: opts.auditTaskId, costMicros: reservedCostMicros, signal: opts.signal,
          });
          try {
            const results = await search.search(query, opts);
            if (results.length === 0 && metadata?.strictCostUpperBound !== true) {
              // 没有结果，对方不收钱
              await release(reservation, "search_no_result", { requestBytes: Buffer.byteLength(query), billing: "no_result", provider: "search", searchRequests: 1 });
              return results;
            }
            await commitMessage(visitorId, opts.auditTaskId);
            await settle(reservation, searchAudit(results, Buffer.byteLength(query), searchEstimate, reservedCostMicros, options.moneyCostPolicy?.id), visitorId);
            return results;
          } catch (error) {
            noteFailure(visitorId, error);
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
