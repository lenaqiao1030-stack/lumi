import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { z } from "zod";
import { InMemoryEvidenceStore } from "../assistant/harness/evidence.js";
import type { ModelClient } from "../agent/index.js";
import type { RecheckOptions } from "../assistant/recheck/index.js";
import { actualModelMicros, ceilingModelMicros, validateMoneyCostPolicy, type ModelMoneyRate, type MoneyCostPolicy } from "../billing/cost.js";
import { createDemoHttpHandler } from "../demo/http.js";
import { readDemoAsset } from "../demo/session.js";
import {
  createProviderClient,
  createTaskModelRouter,
  measureLatency,
  type ModelAttemptAudit,
  type ModelTask,
  type RoutedProvider,
} from "../model/index.js";
import { createKimiSearchProvider } from "../tools/index.js";
import { accessFromEnv } from "./access.js";
import { modelAttemptLog } from "./attempt-log.js";
import { createBriefingSchedule } from "./briefing-schedule.js";
import { DEFAULT_OUTPUT_TOKENS } from "./briefing.js";
import { BudgetError, createBudget } from "./budget.js";
import { parseCloudContextCompaction } from "./context-compaction.js";
import { createClosedHandler } from "./ended.js";
import { MAIN_PAUSE_MAX_MS, MAIN_PAUSE_MS, createFastChat, createFastLane, guardMain, parseChatModel } from "./fast-chat.js";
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

/** 线上服务：没有邀请的人看演示，有邀请的人用真实版。密钥没配齐时只开演示。 */

const KEEP_DAYS = 30;
const HOUR = 60 * 60 * 1000;
/** 收到停止信号后，正在答、正在查的最多再等这么久；Render 默认给 30 秒 */
const DRAIN_MS = 25_000;
/** 退出前再给后台的记账一点时间 */
const LAST_WRITES_MS = 3_000;

/** 留空不能当成 0：早报会变成早上 8 点开 */
const filled = (rule: z.ZodNumber) => z.string().trim().min(1).transform(Number).pipe(rule);

const envSchema = z.object({
  SUPABASE_URL: z.string().startsWith("https://"),
  SUPABASE_SECRET_KEY: z.string().min(20),
  LUMI_LLM_API_KEY: z.string().min(1),
  LUMI_LLM_MODEL: z.string().min(1),
  LUMI_LLM_BASE_URL: z.string().startsWith("https://"),
  LUMI_LLM_REASONING_EFFORT: z.enum(["low", "high", "max"]).optional(),
  LUMI_LLM_PROVIDER: z.enum(["kimi", "deepseek", "doubao"]).default("kimi"),
  LUMI_CANDIDATE_ENABLED: z.enum(["true", "false"]).default("false"),
  LUMI_SIMPLE_TASK_ROUTING_ENABLED: z.enum(["true", "false"]).default("false"),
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
  /** 每天 09:00 后替没打开页面的访客看一遍；出问题时填 false，只在打开页面时补 */
  LUMI_DAILY_ROUND_ENABLED: z.enum(["true", "false"]).default("true"),
  /** 剩下的钱少于这么多，就不开始检查、备资料和目标研究 */
  LUMI_CHECK_MIN_COST_MICROS: filled(z.number().int().nonnegative()).default(CHECK_MIN_COST_MICROS),
  LUMI_SEARCH_MAX_COST_MICROS: z.coerce.number().int().positive().optional(),
}).superRefine((value, ctx) => {
  if (value.LUMI_SIMPLE_TASK_ROUTING_ENABLED === "true" && value.LUMI_CANDIDATE_ENABLED !== "true") {
    ctx.addIssue({
      code: "custom",
      path: ["LUMI_CANDIDATE_ENABLED"],
      message: "启用简单任务分流时必须显式启用候选模型",
    });
  }
  if (value.LUMI_CANDIDATE_ENABLED !== "true") return;
  for (const name of ["LUMI_CANDIDATE_PROVIDER", "LUMI_CANDIDATE_API_KEY", "LUMI_CANDIDATE_MODEL", "LUMI_CANDIDATE_BASE_URL"] as const) {
    if (value[name] === undefined) ctx.addIssue({ code: "custom", path: [name], message: "启用候选模型时必填" });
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
  const chat = parseChatModel(given, env.LUMI_LLM_PROVIDER === "kimi" ? "5m" : null);
  if (chat.invalid.length > 0) log(`对话的快模型没有开，改用主模型；这些环境变量缺少或不合法：${chat.invalid.join("、")}`);
  let chatRate = chat.rate;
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
    const candidateValues = [env.LUMI_CANDIDATE_INPUT_MICROS_PER_MILLION, env.LUMI_CANDIDATE_OUTPUT_MICROS_PER_MILLION,
      env.LUMI_CANDIDATE_CACHED_INPUT_MICROS_PER_MILLION, env.LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION] as const;
    if (candidateValues.every((value) => value !== undefined)) {
      models.candidate = {
        modelId: env.LUMI_CANDIDATE_MODEL ?? "",
        cacheTtl: env.LUMI_CANDIDATE_PROVIDER === "kimi" ? "5m" : null,
        inputMicrosPerMillion: env.LUMI_CANDIDATE_INPUT_MICROS_PER_MILLION ?? 0,
        outputMicrosPerMillion: env.LUMI_CANDIDATE_OUTPUT_MICROS_PER_MILLION ?? 0,
        cachedInputMicrosPerMillion: env.LUMI_CANDIDATE_CACHED_INPUT_MICROS_PER_MILLION ?? 0,
        cacheWriteMicrosPerMillion: env.LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION ?? 0,
      };
    }
    if (chatRate !== null) models.chat = chatRate;
    moneyCostPolicy = validateMoneyCostPolicy({ id: env.LUMI_COST_POLICY_ID, models, searchMaxMicros: env.LUMI_SEARCH_MAX_COST_MICROS });
  } else {
    log("金额价格表未完整配置；普通既有邀请仍可用，带金额上限的本人邀请会在外呼前拒绝");
    if (chatRate !== null) log("对话的快模型没有开，改用主模型：主模型的价格表没配全");
    chatRate = null;
  }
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
  // 快的用不了就马上换主模型，所以不走等一下再试的那层
  const rawChat = chatRate === null ? null : measureLatency(createProviderClient({
    provider: env.LUMI_LLM_PROVIDER,
    baseUrl: env.LUMI_LLM_BASE_URL,
    apiKey: env.LUMI_LLM_API_KEY,
    model: chatRate.modelId,
    fetchImpl: modelFetch,
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(chatRate.cacheTtl === "5m" ? { cache: { ttl: "5m" as const } } : {}),
  }));
  const chatLane = createFastLane({ now, log });
  // 主模型也坏了：对话、查资料、写结论一起停一分钟，到点只放一个去试；一直试不成就停得更久
  const mainLane = createFastLane({ now, log, pauseMs: MAIN_PAUSE_MS, maxPauseMs: MAIN_PAUSE_MAX_MS, event: "main_model_paused" });
  const rawCandidate = env.LUMI_CANDIDATE_ENABLED !== "true"
    ? null
    : measureLatency(createProviderClient({
        provider: env.LUMI_CANDIDATE_PROVIDER ?? "kimi",
        baseUrl: env.LUMI_CANDIDATE_BASE_URL ?? env.LUMI_LLM_BASE_URL,
        apiKey: env.LUMI_CANDIDATE_API_KEY ?? "",
        model: env.LUMI_CANDIDATE_MODEL ?? "",
        // 换了一家的，不占这一家的名额
        fetchImpl: env.LUMI_CANDIDATE_BASE_URL === undefined || new URL(env.LUMI_CANDIDATE_BASE_URL).host === new URL(env.LUMI_LLM_BASE_URL).host ? patientFetch : createPatientFetch({ fetchImpl: fetch, log }),
        ...(env.LUMI_CANDIDATE_REASONING === undefined ? {} : { reasoning: env.LUMI_CANDIDATE_REASONING }),
        ...(env.LUMI_CANDIDATE_PROVIDER === "kimi" ? { cache: { ttl: "5m" as const } } : {}),
      }));
  const rawSearch = createKimiSearchProvider({ baseUrl: env.LUMI_SEARCH_BASE_URL, apiKey: env.LUMI_SEARCH_API_KEY, fetchImpl: createPatientFetch({ fetchImpl: providers.fetch("search", fetch), log }) });
  const evidenceStore = new InMemoryEvidenceStore(env.LUMI_EVIDENCE_CACHE_ENTRIES ?? 1_000);
  const attemptAudit = (attempt: ModelAttemptAudit): void => {
    const candidate = attempt.provider === "candidate";
    log(modelAttemptLog(attempt, {
      modelId: candidate ? (env.LUMI_CANDIDATE_MODEL ?? null) : attempt.provider === "chat" ? (chatRate?.modelId ?? null) : env.LUMI_LLM_MODEL,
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
  const lean = env.LUMI_LEAN_RESEARCH_ENABLED === "true";
  const researchAudit: NonNullable<Parameters<typeof openCloudSession>[0]["onResearchDone"]> = (stats) => {
    log(researchLog(stats, { policy: moneyCostPolicy, modelId: env.LUMI_LLM_MODEL, cacheTtl: env.LUMI_LLM_PROVIDER === "kimi" ? "5m" : null }));
  };
  const modelsFor = (visitorId: string | null, scope: "interactive" | "background") => {
    const providers: RoutedProvider[] = [{
      id: "original",
      role: "original" as const,
      client: budget.wrapModelAttempt(
        visitorId,
        scope,
        "original",
        rawOriginal,
        { modelId: env.LUMI_LLM_MODEL, ...(env.LUMI_LLM_PROVIDER === "kimi" ? { cacheTtl: "5m" as const } : {}) },
      ),
    }];
    if (rawCandidate !== null) {
      providers.push({
        id: "candidate",
        role: "candidate" as const,
        enabled: true,
        client: budget.wrapModelAttempt(
          visitorId,
          scope,
          "candidate",
          rawCandidate,
          { modelId: env.LUMI_CANDIDATE_MODEL ?? "", ...(env.LUMI_CANDIDATE_PROVIDER === "kimi" ? { cacheTtl: "5m" as const } : {}) },
        ),
      });
    }
    const router = createTaskModelRouter({
      defaultProvider: "original",
      providers,
      routes: {
        simple_chat: { provider: "candidate", fallback: "original", fallbackOnTransient: true },
        structured_parse: { provider: "candidate", fallback: "original", fallbackOnTransient: true },
        complex_reasoning: { provider: "original" },
        research: { provider: "original" },
        final_writing: { provider: "original" },
      },
      onAttempt: attemptAudit,
    });
    const onMain = (task: ModelTask): ModelClient =>
      task === "simple_chat" || task === "structured_parse" ? router.forTask(task) : guardMain(router.forTask(task), mainLane);
    if (rawChat === null || chatRate === null) return { ...router, forTask: onMain };
    const chatModel = createFastChat({
      fast: budget.wrapModelAttempt(visitorId, scope, "chat", rawChat, {
        modelId: chatRate.modelId, hasFallback: true, ...(chatRate.cacheTtl === null ? {} : { cacheTtl: chatRate.cacheTtl }),
      }),
      main: onMain("complex_reasoning"),
      lane: chatLane,
      onAttempt: attemptAudit,
    });
    return { ...router, forTask: (task: ModelTask) => (task === "complex_reasoning" ? chatModel : onMain(task)) };
  };
  const modelEnv = {
    LUMI_LLM_API_KEY: env.LUMI_LLM_API_KEY,
    LUMI_LLM_MODEL: env.LUMI_LLM_MODEL,
    LUMI_LLM_BASE_URL: env.LUMI_LLM_BASE_URL,
    LUMI_SEARCH_API_KEY: env.LUMI_SEARCH_API_KEY,
    LUMI_SEARCH_BASE_URL: env.LUMI_SEARCH_BASE_URL,
    LUMI_SIMPLE_TASK_ROUTING_ENABLED: env.LUMI_SIMPLE_TASK_ROUTING_ENABLED,
  };
  const quiet = (): void => {};
  // 早报单独一个客户端：思考档位只影响它自己；不换备用模型，一天最多问两次
  const briefingCacheTtl = env.LUMI_LLM_PROVIDER === "kimi" ? ("5m" as const) : undefined;
  const briefingMetadata = { modelId: env.LUMI_LLM_MODEL, ...(briefingCacheTtl === undefined ? {} : { cacheTtl: briefingCacheTtl }) };
  const rawBriefing = measureLatency(createProviderClient({
    provider: env.LUMI_LLM_PROVIDER,
    baseUrl: env.LUMI_LLM_BASE_URL,
    apiKey: env.LUMI_LLM_API_KEY,
    model: env.LUMI_LLM_MODEL,
    fetchImpl: patientFetch,
    reasoning: env.LUMI_BRIEFING_REASONING_EFFORT,
    ...(briefingCacheTtl === undefined ? {} : { cache: { ttl: briefingCacheTtl } }),
  }));
  const briefingModels = createTaskModelRouter({
    defaultProvider: "original",
    providers: [{ id: "original", role: "original", client: budget.wrapModelAttempt(null, "background", "original", rawBriefing, { ...briefingMetadata, maxOutputTokens: env.LUMI_BRIEFING_MAX_OUTPUT_TOKENS }) }],
    onAttempt: attemptAudit,
  });
  const briefingPolicy = moneyCostPolicy;
  const reports = createSharedReports({
    db,
    deps: { env: modelEnv, stdout: quiet, stderr: quiet, writeTrace: quiet, fetchImpl: fetch, resolveHost, signal: new AbortController().signal, now },
    model: briefingModels.forTask("final_writing"),
    search: budget.wrapSearch(null, "background", rawSearch),
    secrets: [env.LUMI_LLM_API_KEY, env.LUMI_SEARCH_API_KEY, env.SUPABASE_SECRET_KEY],
    maxOutputTokens: env.LUMI_BRIEFING_MAX_OUTPUT_TOKENS,
    ...(briefingPolicy === undefined ? {} : {
      price: {
        actual: (response) => actualModelMicros(briefingPolicy, "original", briefingMetadata.modelId, briefingCacheTtl, response),
        upperBound: (requestBytes, maxOutputTokens) => ceilingModelMicros(briefingPolicy, "original", briefingMetadata.modelId, briefingCacheTtl, requestBytes, maxOutputTokens),
        searchMicros: briefingPolicy.searchMaxMicros,
      },
    }),
    log,
  });
  if (env.LUMI_BRIEFING_UTC_HOUR !== undefined) {
    const schedule = createBriefingSchedule({ utcHour: env.LUMI_BRIEFING_UTC_HOUR, now, reports });
    void schedule.tick();
    setInterval(() => void schedule.tick(), 5 * 60 * 1000).unref();
  } else {
    log("真实版早报调度未开启；打开邀请或看板不会触发早报费用");
  }
  const recheck: RecheckOptions = {
    searchEveryDays: env.LUMI_RECHECK_SEARCH_DAYS,
    maxOutputTokens: env.LUMI_RECHECK_MAX_OUTPUT_TOKENS,
    outOfBudget: (error) => error instanceof BudgetError && error.reason !== "unknown" && error.reason !== "idempotency" && error.reason !== "closed",
  };
  const handler = createCloudHandler({
    db,
    budget,
    demo,
    ...(access === null ? {} : { access }),
    now,
    changes,
    pressure,
    readAsset: readDemoAsset,
    maxSessions: env.LUMI_MAX_ACTIVE_SESSIONS ?? 30,
    maxQueue: env.LUMI_MAX_QUEUE ?? 100,
    queueWaitMs: env.LUMI_QUEUE_WAIT_MS ?? 10_000,
    log,
    openSession: (visitorId, how) => {
      const models = modelsFor(visitorId, "interactive");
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
        onResearchDone: researchAudit,
        ...(env.LUMI_RECHECK_ENABLED === "false" ? {} : { recheck }),
        quota: createQuotaGate({
          status: () => budget.status(visitorId, "interactive"),
          minCostMicros: env.LUMI_CHECK_MIN_COST_MICROS,
          planMicros: (plan) => budget.planMicros(plan),
          paused: () => mainLane.paused(),
        }),
        graceMs: () => drainUntil - Date.now(),
        tooManyFailures: () => failures.known(visitorId),
        paused: () => mainLane.paused(),
        turns: providers.visitor(),
        reports,
        newsOff: env.LUMI_BRIEFING_UTC_HOUR === undefined,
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
    const daily = createDailyRound({ db, lookAfter: (id, work) => handler.lookAfter(id, work), now, log, paused: () => mainLane.paused(), shaky: () => mainLane.shaky(), crowded: () => pressure.high() });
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
      provider: env.LUMI_CANDIDATE_PROVIDER ?? "kimi",
      model_id: env.LUMI_CANDIDATE_MODEL ?? null,
      host: new URL(env.LUMI_CANDIDATE_BASE_URL ?? env.LUMI_LLM_BASE_URL).host,
      reasoning: env.LUMI_CANDIDATE_REASONING ?? null,
    },
    chat_model: chatRate?.modelId ?? null,
    limits: { concurrency: env.LUMI_PROVIDER_CONCURRENCY, rpm: env.LUMI_PROVIDER_RPM, search_qps: env.LUMI_SEARCH_QPS },
    search_host: new URL(env.LUMI_SEARCH_BASE_URL).host,
    pricing_policy: moneyCostPolicy?.id ?? null,
    research: lean ? "lean" : "steps",
    briefing: env.LUMI_BRIEFING_UTC_HOUR !== undefined,
    // 填了 off、当成没填的变量
    off,
  }));
  const close = handler.close;
  return Object.assign(handler, {
    async close() {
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
