import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { z } from "zod";
import { InMemoryEvidenceStore } from "../assistant/harness/evidence.js";
import type { RecheckOptions } from "../assistant/recheck/index.js";
import { actualModelMicros, ceilingModelMicros, validateMoneyCostPolicy, type ModelMoneyRate, type MoneyCostPolicy } from "../billing/cost.js";
import { createDemoHttpHandler } from "../demo/http.js";
import { readDemoAsset } from "../demo/session.js";
import { MAIN_PAUSE_MAX_MS, MAIN_PAUSE_MS, createLane, createModelRouter, createProviderClient, measureLatency, type ModelAttemptAudit } from "../model/index.js";
import { createKimiSearchProvider } from "../tools/index.js";
import { accessFromEnv } from "./access.js";
import { modelAttemptLog } from "./attempt-log.js";
import { MORNING_UTC_HOUR, PREPARE_MINUTES, startBriefingTimer } from "./briefing-schedule.js";
import { DEFAULT_OUTPUT_TOKENS } from "./briefing.js";
import { BRIEFING_MONTHLY_LIMIT_MICROS, briefingFirstRoundMicros, briefingFirstRoundTokens, createBriefingMonthlyBudget } from "./briefing-monthly-budget.js";
import { BudgetError, SEARCH_TOKENS, createBudget } from "./budget.js";
import { parseCloudContextCompaction } from "./context-compaction.js";
import { createClosedHandler } from "./ended.js";
import { createChanges, watchDb } from "./facts.js";
import { createPressure } from "./pressure.js";
import { withoutOff } from "./env.js";
import { createFailureCap } from "./failures.js";
import { createPatientFetch } from "./patient-fetch.js";
import { createProviderQueue } from "./provider-queue.js";
import { createSupabaseDb } from "./db.js";
import { createGuardLog } from "./guard-log.js";
import { createSteadyDb } from "./steady-db.js";
import { createCloudHandler, type CloudHandler } from "./http.js";
import { CHECK_MIN_COST_MICROS, createQuotaGate } from "./quota.js";
import { createSharedReports } from "./reports.js";
import { researchLog } from "./research-log.js";
import { createDailyRound, type DailyRound } from "./round.js";
import { SESSION_OUTPUT_TOKENS, openCloudSession } from "./session.js";
import { createSignals } from "./signals.js";

/** 线上服务：没有邀请的人看演示，有邀请的人用真实版。密钥没配齐时只开演示。 */

/** 页面上告诉用户话会发给谁 */
const PROVIDER_NAMES = { kimi: "Kimi", deepseek: "DeepSeek", doubao: "豆包" } as const;
const KEEP_DAYS = 30;
const HOUR = 60 * 60 * 1000;
/** 收到停止信号后，正在答、正在查的最多再等这么久；Render 默认给 30 秒 */
const DRAIN_MS = 25_000;
/** 退出前再给后台的记账一点时间 */
const LAST_WRITES_MS = 3_000;

/** 留空不能当成 0：早报会变成早上 8 点开 */
const filled = (rule: z.ZodNumber) => z.string().trim().min(1).transform(Number).pipe(rule);

/** 启用备用模型就都要填；价格缺一个就管不住钱 */
const CANDIDATE_NEEDS = [
  "LUMI_CANDIDATE_PROVIDER",
  "LUMI_CANDIDATE_API_KEY",
  "LUMI_CANDIDATE_MODEL",
  "LUMI_CANDIDATE_BASE_URL",
  "LUMI_CANDIDATE_INPUT_MICROS_PER_MILLION",
  "LUMI_CANDIDATE_OUTPUT_MICROS_PER_MILLION",
  "LUMI_CANDIDATE_CACHED_INPUT_MICROS_PER_MILLION",
  "LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION",
] as const;

const envSchema = z.object({
  SUPABASE_URL: z.string().startsWith("https://"),
  SUPABASE_SECRET_KEY: z.string().min(20),
  LUMI_LLM_API_KEY: z.string().min(1),
  LUMI_LLM_MODEL: z.string().min(1),
  LUMI_LLM_BASE_URL: z.string().startsWith("https://"),
  LUMI_LLM_REASONING_EFFORT: z.enum(["low", "high", "max"]).optional(),
  LUMI_LLM_PROVIDER: z.enum(["kimi", "deepseek", "doubao"]).default("kimi"),
  LUMI_CANDIDATE_ENABLED: z.enum(["true", "false"]).default("false"),
  /** 每一类先问谁：original 主模型，candidate 先问备用的、不行换主模型重答 */
  LUMI_ROUTE_CHAT: z.enum(["original", "candidate"]).default("original"),
  LUMI_ROUTE_RESEARCH: z.enum(["original", "candidate"]).default("original"),
  LUMI_ROUTE_RECHECK: z.enum(["original", "candidate"]).default("original"),
  LUMI_CANDIDATE_PROVIDER: z.enum(["kimi", "deepseek", "doubao"]).optional(),
  LUMI_CANDIDATE_API_KEY: z.string().min(1).optional(),
  LUMI_CANDIDATE_MODEL: z.string().min(1).optional(),
  LUMI_CANDIDATE_BASE_URL: z.string().startsWith("https://").optional(),
  LUMI_CANDIDATE_REASONING: z.enum(["off", "low", "high", "max"]).optional(),
  LUMI_SEARCH_API_KEY: z.string().min(1),
  LUMI_SEARCH_BASE_URL: z.string().startsWith("https://"),
  LUMI_DAILY_TOKENS: z.coerce.number().int().positive(),
  LUMI_VISITOR_DAILY_TOKENS: z.coerce.number().int().positive().optional(),
  LUMI_BACKGROUND_DAILY_TOKENS: z.coerce.number().int().positive().optional(),
  LUMI_TRIAL_TOTAL_TOKENS: z.coerce.number().int().positive().optional(),
  LUMI_TRIAL_INTERACTIVE_TOKENS: z.coerce.number().int().positive().optional(),
  LUMI_VISITOR_TRIAL_TOKENS: z.coerce.number().int().positive().optional(),
  LUMI_BACKGROUND_TRIAL_TOKENS: z.coerce.number().int().positive().optional(),
  LUMI_TRIAL_USER_CAPACITY: z.coerce.number().int().min(1).max(1000).optional(),
  LUMI_MODEL_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().optional(),
  LUMI_SEARCH_TOKENS: z.coerce.number().int().positive().optional(),
  /** 发给供应商的请求最多同时几个、每分钟几次，搜索每秒几次；按账号的限速留一点余量 */
  LUMI_PROVIDER_CONCURRENCY: z.coerce.number().int().min(1).max(1_000).default(14),
  LUMI_PROVIDER_RPM: z.coerce.number().int().min(1).max(10_000).default(95),
  LUMI_SEARCH_QPS: z.coerce.number().int().min(1).max(100).default(3),
  LUMI_MAX_ACTIVE_SESSIONS: z.coerce.number().int().min(1).max(100).optional(),
  LUMI_MAX_QUEUE: z.coerce.number().int().min(1).max(500).optional(),
  LUMI_QUEUE_WAIT_MS: z.coerce.number().int().min(100).max(60_000).optional(),
  LUMI_BRIEFING_UTC_HOUR: filled(z.number().int().min(0).max(23)).optional(),
  LUMI_BRIEFING_REASONING_EFFORT: z.enum(["low", "high", "max"]).default("low"),
  // 只能调低：调高就超出一天 1.7 元的上限（P-50）
  LUMI_BRIEFING_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(1_000).max(DEFAULT_OUTPUT_TOKENS).default(DEFAULT_OUTPUT_TOKENS),
  LUMI_EVIDENCE_CACHE_ENTRIES: z.coerce.number().int().min(1).max(10_000).optional(),
  LUMI_COST_POLICY_ID: z.string().regex(/^[a-zA-Z0-9._:-]{3,100}$/).optional(),
  LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION: filled(z.number().int().nonnegative()).optional(),
  LUMI_ORIGINAL_OUTPUT_MICROS_PER_MILLION: z.coerce.number().int().positive().optional(),
  LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION: filled(z.number().int().nonnegative()).optional(),
  LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION: filled(z.number().int().nonnegative()).optional(),
  LUMI_CANDIDATE_INPUT_MICROS_PER_MILLION: filled(z.number().int().nonnegative()).optional(),
  LUMI_CANDIDATE_OUTPUT_MICROS_PER_MILLION: z.coerce.number().int().positive().optional(),
  LUMI_CANDIDATE_CACHED_INPUT_MICROS_PER_MILLION: filled(z.number().int().nonnegative()).optional(),
  LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION: filled(z.number().int().nonnegative()).optional(),
  /** 先比对再问模型；出问题时填 false 退回每次完整研究 */
  LUMI_RECHECK_ENABLED: z.enum(["true", "false"]).default("true"),
  LUMI_RECHECK_SEARCH_DAYS: z.coerce.number().int().min(1).max(30).default(3),
  LUMI_RECHECK_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(200).max(8_192).default(2_000),
  /** 查资料时代码先搜先读、模型一次写出结论；出问题时填 false，退回让模型一步步查 */
  LUMI_LEAN_RESEARCH_ENABLED: z.enum(["true", "false"]).default("true"),
  /** 盯数字的（金价、票价），记到数以后隔几天再花钱查；没查到数的第二天照样查。0 是不做，和以前一样查；会多花钱，默认不做 */
  LUMI_NUMBER_EVERY_DAYS: filled(z.number().int().min(0).max(7)).default(0),
  /** 每天 09:00 后替没打开页面的访客看一遍；出问题时填 false，只在打开页面时补 */
  LUMI_DAILY_ROUND_ENABLED: z.enum(["true", "false"]).default("true"),
  /** 剩下的钱少于这么多，就不开始检查、备资料和目标研究 */
  LUMI_CHECK_MIN_COST_MICROS: filled(z.number().int().nonnegative()).default(CHECK_MIN_COST_MICROS),
  LUMI_SEARCH_MAX_COST_MICROS: z.coerce.number().int().positive().optional(),
}).superRefine((value, ctx) => {
  const routed = (["LUMI_ROUTE_CHAT", "LUMI_ROUTE_RESEARCH", "LUMI_ROUTE_RECHECK"] as const).some((name) => value[name] === "candidate");
  if (routed && value.LUMI_CANDIDATE_ENABLED !== "true") {
    ctx.addIssue({ code: "custom", path: ["LUMI_CANDIDATE_ENABLED"], message: "有一类先问备用模型，就要先启用它" });
  }
  if (!routed && value.LUMI_CANDIDATE_ENABLED !== "true") return;
  for (const name of CANDIDATE_NEEDS) {
    if (value[name] === undefined) ctx.addIssue({ code: "custom", path: [name], message: "启用备用模型时必填" });
  }
});

/** 每次启动一个编号，方便在日志里分清是哪一次运行 */
const runId = randomBytes(6).toString("hex");
const log = (text: string): void => {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), run_id: runId, message: text })}\n`);
};

const demo = createDemoHttpHandler();
const now = (): Date => new Date();
const access = accessFromEnv(process.env, now);
/** 收到停止信号才有：这个时间以前，收起会话会先等正在做的事 */
let drainUntil = 0;

function buildCloud(): CloudHandler | null {
  const { env: given, off } = withoutOff(process.env);
  const parsed = envSchema.safeParse(given);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    log(`真实版没有开启，这些环境变量缺少或不合法：${names.join("、")}`);
    return null;
  }
  const env = parsed.data;
  // Kimi 不说档位就按最高档想，又慢又贵；别家没填就不传
  const reasoning = env.LUMI_LLM_REASONING_EFFORT ?? (env.LUMI_LLM_PROVIDER === "kimi" ? "low" : undefined);
  const contextCompaction = parseCloudContextCompaction(given);
  if (!contextCompaction.ok) {
    log(`真实版没有开启，研究上下文配置不合法：${contextCompaction.invalidKeys.join("、")}`);
    return null;
  }
  const resolveHost = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((item) => item.address);
  const changes = createChanges();
  const pressure = createPressure();
  const db = createSteadyDb(watchDb(createSupabaseDb({ url: env.SUPABASE_URL, secretKey: env.SUPABASE_SECRET_KEY, fetchImpl: fetch, now }), changes), { log });
  const backgroundDaily = env.LUMI_BACKGROUND_DAILY_TOKENS ?? Math.max(1, Math.min(280_000, Math.floor(env.LUMI_DAILY_TOKENS * 0.2)));
  const trialTotal = env.LUMI_TRIAL_TOTAL_TOKENS ?? env.LUMI_DAILY_TOKENS;
  const backgroundTrial = env.LUMI_BACKGROUND_TRIAL_TOKENS ?? Math.max(1, Math.min(backgroundDaily, trialTotal - 1));
  const interactiveTrial = env.LUMI_TRIAL_INTERACTIVE_TOKENS ?? Math.max(1, trialTotal - backgroundTrial);
  const originalRateValues = [
    env.LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION,
    env.LUMI_ORIGINAL_OUTPUT_MICROS_PER_MILLION,
    env.LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION,
    env.LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION,
  ] as const;
  let moneyCostPolicy: MoneyCostPolicy | undefined;
  if (env.LUMI_COST_POLICY_ID !== undefined && env.LUMI_SEARCH_MAX_COST_MICROS !== undefined && originalRateValues.every((value) => value !== undefined)) {
    const original: ModelMoneyRate = {
      modelId: env.LUMI_LLM_MODEL,
      cacheTtl: env.LUMI_LLM_PROVIDER === "kimi" ? "5m" : null,
      inputMicrosPerMillion: env.LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION ?? 0,
      outputMicrosPerMillion: env.LUMI_ORIGINAL_OUTPUT_MICROS_PER_MILLION ?? 0,
      cachedInputMicrosPerMillion: env.LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION ?? 0,
      cacheWriteMicrosPerMillion: env.LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION ?? 0,
    };
    const models: Record<string, ModelMoneyRate> = { original };
    if (env.LUMI_CANDIDATE_ENABLED === "true") {
      models.candidate = {
        modelId: env.LUMI_CANDIDATE_MODEL ?? "",
        cacheTtl: env.LUMI_CANDIDATE_PROVIDER === "kimi" ? "5m" : null,
        inputMicrosPerMillion: env.LUMI_CANDIDATE_INPUT_MICROS_PER_MILLION ?? 0,
        outputMicrosPerMillion: env.LUMI_CANDIDATE_OUTPUT_MICROS_PER_MILLION ?? 0,
        cachedInputMicrosPerMillion: env.LUMI_CANDIDATE_CACHED_INPUT_MICROS_PER_MILLION ?? 0,
        cacheWriteMicrosPerMillion: env.LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION ?? 0,
      };
    }
    moneyCostPolicy = validateMoneyCostPolicy({ id: env.LUMI_COST_POLICY_ID, models, searchMaxMicros: env.LUMI_SEARCH_MAX_COST_MICROS });
  } else {
    log("金额价格表未完整配置；普通既有邀请仍可用，带金额上限的本人邀请会在外呼前拒绝");
  }
  const briefingCacheTtl = env.LUMI_LLM_PROVIDER === "kimi" ? ("5m" as const) : undefined;
  const briefingMetadata = { modelId: env.LUMI_LLM_MODEL, ...(briefingCacheTtl === undefined ? {} : { cacheTtl: briefingCacheTtl }) };
  const briefingPolicy = moneyCostPolicy;
  const briefingFirstRound = briefingPolicy === undefined ? null : briefingFirstRoundMicros(
    briefingPolicy,
    "original",
    briefingMetadata.modelId,
    briefingCacheTtl,
    env.LUMI_BRIEFING_MAX_OUTPUT_TOKENS,
  );
  const briefingMonthlyBudget = createBriefingMonthlyBudget({
    db,
    firstRoundMicros: briefingFirstRound,
    firstRoundTokens: briefingFirstRoundTokens(env.LUMI_BRIEFING_MAX_OUTPUT_TOKENS, env.LUMI_SEARCH_TOKENS ?? SEARCH_TOKENS),
    ...(briefingPolicy === undefined ? {} : { pricingPolicy: briefingPolicy.id }),
    dailyTokens: env.LUMI_DAILY_TOKENS,
    backgroundDailyTokens: backgroundDaily,
    now,
  });
  let round: DailyRound | null = null;
  const failures = createFailureCap({ db, now });
  let budget: ReturnType<typeof createBudget>;
  try {
    budget = createBudget({
      db,
      dailyTokens: env.LUMI_DAILY_TOKENS,
      visitorDailyTokens: env.LUMI_VISITOR_DAILY_TOKENS ?? Math.min(env.LUMI_DAILY_TOKENS, 144_508),
      backgroundDailyTokens: backgroundDaily,
      trialTotalTokens: trialTotal,
      interactiveTrialTokens: interactiveTrial,
      visitorTrialTokens: env.LUMI_VISITOR_TRIAL_TOKENS ?? Math.min(144_508, interactiveTrial),
      backgroundTrialTokens: backgroundTrial,
      trialUserCapacity: env.LUMI_TRIAL_USER_CAPACITY ?? 1,
      modelMaxOutputTokens: env.LUMI_MODEL_MAX_OUTPUT_TOKENS ?? 4_096,
      chatOutputTokens: SESSION_OUTPUT_TOKENS.chat,
      searchTokens: env.LUMI_SEARCH_TOKENS,
      ...(moneyCostPolicy === undefined ? {} : { moneyCostPolicy }),
      briefingBudget: briefingMonthlyBudget,
      onSpend: (spend) => round?.spent(spend),
      onGuard: createGuardLog({ now, log }),
      failures,
      now,
    });
  } catch {
    log("真实版没有开启：试用全周期预算配置不能保证声明的用户数");
    return null;
  }
  // 对方忙的时候等一下再试；只有真实版的模型和搜索走它
  const providers = createProviderQueue({ crowded: () => pressure.high(), concurrency: env.LUMI_PROVIDER_CONCURRENCY, rpm: env.LUMI_PROVIDER_RPM, searchQps: env.LUMI_SEARCH_QPS, log });
  const modelFetch = providers.fetch("model", fetch);
  const briefingModelFetch = providers.fetch("model", fetch, { retryRateLimited: false });
  const patientFetch = createPatientFetch({ fetchImpl: modelFetch, log });
  const rawOriginal = measureLatency(createProviderClient({
    provider: env.LUMI_LLM_PROVIDER,
    baseUrl: env.LUMI_LLM_BASE_URL,
    apiKey: env.LUMI_LLM_API_KEY,
    model: env.LUMI_LLM_MODEL,
    fetchImpl: patientFetch,
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(env.LUMI_LLM_PROVIDER === "kimi" ? { cache: { ttl: "5m" as const } } : {}),
  }));
  // 主模型连着坏：对话、查资料、写结论一起停一分钟，到点只放一个去试；一直试不成就停得更久
  const mainLane = createLane({ now, log, pauseMs: MAIN_PAUSE_MS, maxPauseMs: MAIN_PAUSE_MAX_MS, event: "main_model_paused" });
  const candidateLane = createLane({ now, log, event: "candidate_model_paused" });
  const candidateProvider = env.LUMI_CANDIDATE_PROVIDER ?? "kimi";
  const candidateCacheTtl = candidateProvider === "kimi" ? ("5m" as const) : undefined;
  const candidateBaseUrl = env.LUMI_CANDIDATE_BASE_URL ?? env.LUMI_LLM_BASE_URL;
  // DeepSeek 不说就按高档想，又慢又贵；要它想就填 low 或 high
  const candidateReasoning = env.LUMI_CANDIDATE_REASONING ?? (candidateProvider === "deepseek" ? "off" : undefined);
  const rawCandidate = env.LUMI_CANDIDATE_ENABLED !== "true"
    ? null
    : measureLatency(createProviderClient({
        provider: candidateProvider,
        baseUrl: candidateBaseUrl,
        apiKey: env.LUMI_CANDIDATE_API_KEY ?? "",
        model: env.LUMI_CANDIDATE_MODEL ?? "",
        // 换了一家的，不占这一家的名额。限流时不等，马上换主模型，所以不走等一下再试的那层
        fetchImpl: new URL(candidateBaseUrl).host === new URL(env.LUMI_LLM_BASE_URL).host ? modelFetch : fetch,
        ...(candidateReasoning === undefined ? {} : { reasoning: candidateReasoning }),
        ...(candidateCacheTtl === undefined ? {} : { cache: { ttl: candidateCacheTtl } }),
        ...(candidateProvider === "deepseek" ? { json: true } : {}),
      }));
  const routes = { chat: env.LUMI_ROUTE_CHAT, research: env.LUMI_ROUTE_RESEARCH, recheck: env.LUMI_ROUTE_RECHECK };
  const lean = env.LUMI_LEAN_RESEARCH_ENABLED === "true";
  // 查资料一步步问的旧路不能换模型：走它时，主模型停着就是停着
  const canSwap = rawCandidate !== null && lean;
  const stuck = (): boolean => mainLane.paused() && !(canSwap && !candidateLane.paused());
  const shaky = (): boolean => mainLane.shaky() && !(canSwap && !candidateLane.shaky());
  const searchFetch = providers.fetch("search", fetch);
  const briefingSearchFetch = providers.fetch("search", fetch, { retryRateLimited: false });
  const rawSearch = createKimiSearchProvider({ baseUrl: env.LUMI_SEARCH_BASE_URL, apiKey: env.LUMI_SEARCH_API_KEY, fetchImpl: createPatientFetch({ fetchImpl: searchFetch, log }) });
  const rawBriefingSearch = createKimiSearchProvider({
    baseUrl: env.LUMI_SEARCH_BASE_URL,
    apiKey: env.LUMI_SEARCH_API_KEY,
    fetchImpl: briefingSearchFetch,
    conservativeBilling: true,
  });
  const evidenceStore = new InMemoryEvidenceStore(env.LUMI_EVIDENCE_CACHE_ENTRIES ?? 1_000);
  const attemptAudit = (attempt: ModelAttemptAudit): void => {
    const candidate = attempt.provider === "candidate";
    log(modelAttemptLog(attempt, {
      modelId: candidate ? (env.LUMI_CANDIDATE_MODEL ?? null) : env.LUMI_LLM_MODEL,
      cacheTtl: (candidate ? env.LUMI_CANDIDATE_PROVIDER : env.LUMI_LLM_PROVIDER) === "kimi" ? "5m" : null,
      pricingPolicy: moneyCostPolicy?.id ?? null,
    }));
  };
  const contextAudit: NonNullable<Parameters<typeof openCloudSession>[0]["onResearchContextStats"]> = (stats) => {
    log(JSON.stringify({
      event: "research_context_aggregate",
      task: stats.task,
      reused: stats.reused,
      requests: stats.requests,
      original_bytes: stats.originalBytes,
      prepared_bytes: stats.preparedBytes,
      saved_bytes: stats.savedBytes,
      compacted_messages: stats.compactedMessages,
      unsafe_fallbacks: stats.unsafeFallbacks,
    }));
  };
  const researchAudit: NonNullable<Parameters<typeof openCloudSession>[0]["onResearchDone"]> = (stats) => {
    log(researchLog(stats, moneyCostPolicy));
  };
  const modelsFor = (visitorId: string) => createModelRouter({
    original: budget.wrapModelAttempt(visitorId, "interactive", "original", rawOriginal, {
      modelId: env.LUMI_LLM_MODEL,
      ...(env.LUMI_LLM_PROVIDER === "kimi" ? { cacheTtl: "5m" as const } : {}),
      hasFallback: rawCandidate !== null,
    }),
    originalLane: mainLane,
    ...(rawCandidate === null ? {} : { candidate: {
      client: budget.wrapModelAttempt(visitorId, "interactive", "candidate", rawCandidate, {
        modelId: env.LUMI_CANDIDATE_MODEL ?? "",
        ...(candidateCacheTtl === undefined ? {} : { cacheTtl: candidateCacheTtl }),
        hasFallback: true,
        draft: true,
      }),
      lane: candidateLane,
    } }),
    routes,
    onAttempt: attemptAudit,
  });
  const modelEnv = {
    LUMI_LLM_API_KEY: env.LUMI_LLM_API_KEY,
    LUMI_LLM_MODEL: env.LUMI_LLM_MODEL,
    LUMI_LLM_BASE_URL: env.LUMI_LLM_BASE_URL,
    LUMI_SEARCH_API_KEY: env.LUMI_SEARCH_API_KEY,
    LUMI_SEARCH_BASE_URL: env.LUMI_SEARCH_BASE_URL,
  };
  const quiet = (): void => {};
  // 早报单独一个客户端：思考档位只影响它自己；不换备用模型，一天最多问两次
  const rawBriefing = measureLatency(createProviderClient({
    provider: env.LUMI_LLM_PROVIDER,
    baseUrl: env.LUMI_LLM_BASE_URL,
    apiKey: env.LUMI_LLM_API_KEY,
    model: env.LUMI_LLM_MODEL,
    fetchImpl: briefingModelFetch,
    conservativeBilling: true,
    reasoning: env.LUMI_BRIEFING_REASONING_EFFORT,
    ...(briefingCacheTtl === undefined ? {} : { cache: { ttl: briefingCacheTtl } }),
  }));
  const briefingModels = createModelRouter({
    original: budget.wrapModelAttempt(null, "background", "original", rawBriefing, {
      ...briefingMetadata,
      maxOutputTokens: env.LUMI_BRIEFING_MAX_OUTPUT_TOKENS,
      strictCostUpperBound: true,
    }),
    onAttempt: attemptAudit,
  });
  const morningBriefing = env.LUMI_BRIEFING_UTC_HOUR === MORNING_UTC_HOUR;
  const reports = createSharedReports({
    // 备稿后紧急关闭调度并重启，也不能把当天的稿件或失败状态提前公开。
    publishUtcHour: morningBriefing || env.LUMI_BRIEFING_UTC_HOUR === undefined ? MORNING_UTC_HOUR : undefined,
    db,
    deps: { env: modelEnv, stdout: quiet, stderr: quiet, writeTrace: quiet, fetchImpl: fetch, resolveHost, signal: new AbortController().signal, now },
    model: briefingModels.forTask("final_writing"),
    search: budget.wrapSearchAttempt(null, "background", rawBriefingSearch, { strictCostUpperBound: true }),
    secrets: [env.LUMI_LLM_API_KEY, env.LUMI_SEARCH_API_KEY, env.SUPABASE_SECRET_KEY],
    maxOutputTokens: env.LUMI_BRIEFING_MAX_OUTPUT_TOKENS,
    monthlyBudget: briefingMonthlyBudget,
    ...(briefingPolicy === undefined ? {} : {
      price: {
        actual: (response) => actualModelMicros(briefingPolicy, "original", briefingMetadata.modelId, briefingCacheTtl, response),
        upperBound: (requestBytes, maxOutputTokens) => ceilingModelMicros(briefingPolicy, "original", briefingMetadata.modelId, briefingCacheTtl, requestBytes, maxOutputTokens),
        searchMicros: briefingPolicy.searchMaxMicros,
      },
    }),
    log,
  });
  let stopBriefing: (() => void) | undefined;
  if (env.LUMI_BRIEFING_UTC_HOUR !== undefined) {
    stopBriefing = startBriefingTimer({ utcHour: env.LUMI_BRIEFING_UTC_HOUR, now, reports });
  } else {
    log("真实版早报调度未开启；打开邀请或看板不会触发早报费用");
  }
  const recheck: RecheckOptions = {
    searchEveryDays: env.LUMI_RECHECK_SEARCH_DAYS,
    maxOutputTokens: env.LUMI_RECHECK_MAX_OUTPUT_TOKENS,
    outOfBudget: (error) => error instanceof BudgetError && error.reason !== "unknown" && error.reason !== "idempotency" && error.reason !== "closed",
  };
  // 备用模型启用了就写上：三个开关都没开时，主模型没回应也会换它答
  const modelNames = [...new Set([env.LUMI_LLM_PROVIDER, ...(rawCandidate === null ? [] : [candidateProvider])])].map((name) => PROVIDER_NAMES[name]);
  const signals = createSignals({ db, now, log });
  const handler = createCloudHandler({
    morningReports: morningBriefing ? reports : undefined,
    db,
    signals,
    budget,
    demo,
    ...(access === null ? {} : { access }),
    now,
    changes,
    pressure,
    readAsset: readDemoAsset,
    modelNames,
    maxSessions: env.LUMI_MAX_ACTIVE_SESSIONS ?? 30,
    maxQueue: env.LUMI_MAX_QUEUE ?? 100,
    queueWaitMs: env.LUMI_QUEUE_WAIT_MS ?? 10_000,
    log,
    openSession: (visitorId, how) => {
      const models = modelsFor(visitorId);
      return openCloudSession({
        visitorId,
        quiet: how?.quiet,
        db,
        csrfToken: createHmac("sha256", env.SUPABASE_SECRET_KEY).update(`lumi-csrf:${visitorId}`).digest("hex").slice(0, 32),
        env: modelEnv,
        model: models.forTask("complex_reasoning"),
        modelForTask: (task) => models.forTask(task),
        search: budget.wrapSearch(visitorId, "interactive", rawSearch),
        evidenceStore,
        researchContextCompaction: contextCompaction.policy,
        onResearchContextStats: contextAudit,
        leanResearch: lean,
        numberEveryDays: env.LUMI_NUMBER_EVERY_DAYS,
        onResearchDone: researchAudit,
        ...(env.LUMI_RECHECK_ENABLED === "false" ? {} : { recheck }),
        quota: createQuotaGate({
          status: () => budget.status(visitorId, "interactive"),
          minCostMicros: env.LUMI_CHECK_MIN_COST_MICROS,
          planMicros: (plan) => budget.planMicros(plan),
          paused: stuck,
        }),
        graceMs: () => drainUntil - Date.now(),
        tooManyFailures: () => failures.known(visitorId),
        paused: stuck,
        turns: providers.visitor(),
        reports,
        newsOff: env.LUMI_BRIEFING_UTC_HOUR === undefined,
        modelNames,
        fetchImpl: fetch,
        resolveHost,
        readAsset: readDemoAsset,
        now,
      });
    },
  });
  const purge = (): void => {
    db.purgeVisitors(KEEP_DAYS).then(
      (count) => {
        if (count > 0) log(`清理了 ${String(count)} 位 ${String(KEEP_DAYS)} 天没来的访客`);
      },
      () => log("清理过期访客失败，下次再试"),
    );
  };
  purge();
  setInterval(purge, 12 * HOUR).unref();
  setInterval(() => void handler.sweep(), 60_000).unref();
  if (env.LUMI_DAILY_ROUND_ENABLED === "true") {
    const daily = createDailyRound({ db, lookAfter: (id, work) => handler.lookAfter(id, work), count: (id) => signals.tally(id), now, log, paused: stuck, shaky, crowded: () => pressure.high() || providers.talking(), numberEveryDays: env.LUMI_NUMBER_EVERY_DAYS });
    round = daily;
    void daily.tick();
    setInterval(() => void daily.tick(), 60_000).unref();
  }
  log("真实版已开启");
  // 上线后靠这一行核对模型和价格表。只写域名，不写密钥和完整地址
  log(JSON.stringify({
    event: "cloud_config",
    model: {
      provider: env.LUMI_LLM_PROVIDER,
      model_id: env.LUMI_LLM_MODEL,
      host: new URL(env.LUMI_LLM_BASE_URL).host,
      reasoning: reasoning ?? null,
    },
    candidate: rawCandidate === null ? null : {
      provider: candidateProvider,
      model_id: env.LUMI_CANDIDATE_MODEL ?? null,
      host: new URL(candidateBaseUrl).host,
      reasoning: candidateReasoning ?? null,
    },
    // 每一类先问谁；备用模型没启用时一定都是 original
    routes,
    limits: { concurrency: env.LUMI_PROVIDER_CONCURRENCY, rpm: env.LUMI_PROVIDER_RPM, search_qps: env.LUMI_SEARCH_QPS },
    search_host: new URL(env.LUMI_SEARCH_BASE_URL).host,
    pricing_policy: moneyCostPolicy?.id ?? null,
    research: lean ? "lean" : "steps",
    number_every_days: env.LUMI_NUMBER_EVERY_DAYS,
    briefing: env.LUMI_BRIEFING_UTC_HOUR !== undefined,
    ...(morningBriefing ? { briefing_publish_utc_hour: MORNING_UTC_HOUR, briefing_prepare_minutes: PREPARE_MINUTES } : {}),
    briefing_monthly_limit_micros: BRIEFING_MONTHLY_LIMIT_MICROS,
    briefing_first_round_micros: briefingFirstRound,
    // 填了 off、当成没填的变量
    off,
  }));
  const close = handler.close;
  return Object.assign(handler, {
    async close() {
      stopBriefing?.();
      round?.stop();
      await close();
      // 断开的那几笔可能这时才开始记账
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (!(await db.settled(Math.max(LAST_WRITES_MS, drainUntil - Date.now())))) log("退出时还有记账没写完，过期后按预留记");
    },
  });
}

const cloud = buildCloud();
const closed = access === null ? demo : createClosedHandler({ access, demo, log });
const port = Number(process.env.PORT ?? "3000");
const server = createServer((req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("ok");
    return;
  }
  (cloud ?? closed)(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});
server.listen(port, "0.0.0.0", () => log(`Lumi 线上服务已启动，端口 ${String(port)}`));

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    drainUntil = Date.now() + DRAIN_MS;
    server.close();
    void (cloud?.close() ?? Promise.resolve()).finally(() => process.exit(0));
  });
}
