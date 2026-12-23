import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { z } from "zod";
import { InMemoryEvidenceStore } from "../assistant/harness/evidence.js";
import { validateMoneyCostPolicy, type ModelMoneyRate, type MoneyCostPolicy } from "../billing/cost.js";
import { createDemoHttpHandler } from "../demo/http.js";
import { readDemoAsset } from "../demo/session.js";
import {
  createProviderClient,
  createTaskModelRouter,
  type ModelAttemptAudit,
  type RoutedProvider,
} from "../model/index.js";
import { createKimiSearchProvider } from "../tools/index.js";
import { createBudget } from "./budget.js";
import { parseCloudContextCompaction } from "./context-compaction.js";
import { createSupabaseDb } from "./db.js";
import { createCloudHandler, type CloudHandler } from "./http.js";
import { createSharedReports } from "./reports.js";
import { openCloudSession } from "./session.js";

/** 线上服务：没有邀请的人看演示，有邀请的人用真实版。密钥没配齐时只开演示。 */

const KEEP_DAYS = 30;
const HOUR = 60 * 60 * 1000;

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
  LUMI_MAX_ACTIVE_SESSIONS: z.coerce.number().int().min(1).max(100).optional(),
  LUMI_MAX_QUEUE: z.coerce.number().int().min(1).max(500).optional(),
  LUMI_QUEUE_WAIT_MS: z.coerce.number().int().min(100).max(60_000).optional(),
  LUMI_BRIEFING_UTC_HOUR: z.coerce.number().int().min(0).max(23).optional(),
  LUMI_EVIDENCE_CACHE_ENTRIES: z.coerce.number().int().min(1).max(10_000).optional(),
  LUMI_COST_POLICY_ID: z.string().regex(/^[a-zA-Z0-9._:-]{3,100}$/).optional(),
  LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION: z.coerce.number().int().nonnegative().optional(),
  LUMI_ORIGINAL_OUTPUT_MICROS_PER_MILLION: z.coerce.number().int().positive().optional(),
  LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION: z.coerce.number().int().nonnegative().optional(),
  LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION: z.coerce.number().int().nonnegative().optional(),
  LUMI_CANDIDATE_INPUT_MICROS_PER_MILLION: z.coerce.number().int().nonnegative().optional(),
  LUMI_CANDIDATE_OUTPUT_MICROS_PER_MILLION: z.coerce.number().int().positive().optional(),
  LUMI_CANDIDATE_CACHED_INPUT_MICROS_PER_MILLION: z.coerce.number().int().nonnegative().optional(),
  LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION: z.coerce.number().int().nonnegative().optional(),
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

function buildCloud(): CloudHandler | null {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    log(`真实版没有开启，这些环境变量缺少或不合法：${names.join("、")}`);
    return null;
  }
  const env = parsed.data;
  const contextCompaction = parseCloudContextCompaction(process.env);
  if (!contextCompaction.ok) {
    log(`真实版没有开启，研究上下文配置不合法：${contextCompaction.invalidKeys.join("、")}`);
    return null;
  }
  const resolveHost = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((item) => item.address);
  const db = createSupabaseDb({ url: env.SUPABASE_URL, secretKey: env.SUPABASE_SECRET_KEY, fetchImpl: fetch, now });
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
    moneyCostPolicy = validateMoneyCostPolicy({ id: env.LUMI_COST_POLICY_ID, models, searchMaxMicros: env.LUMI_SEARCH_MAX_COST_MICROS });
  } else {
    log("金额价格表未完整配置；普通既有邀请仍可用，带金额上限的本人邀请会在外呼前拒绝");
  }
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
      modelMaxOutputTokens: env.LUMI_MODEL_MAX_OUTPUT_TOKENS ?? 8_192,
      searchTokens: env.LUMI_SEARCH_TOKENS,
      ...(moneyCostPolicy === undefined ? {} : { moneyCostPolicy }),
      now,
    });
  } catch {
    log("真实版没有开启：试用全周期预算配置不能保证声明的用户数");
    return null;
  }
  const rawOriginal = createProviderClient({
    provider: env.LUMI_LLM_PROVIDER,
    baseUrl: env.LUMI_LLM_BASE_URL,
    apiKey: env.LUMI_LLM_API_KEY,
    model: env.LUMI_LLM_MODEL,
    fetchImpl: fetch,
    ...(env.LUMI_LLM_REASONING_EFFORT === undefined ? {} : { reasoning: env.LUMI_LLM_REASONING_EFFORT }),
    ...(env.LUMI_LLM_PROVIDER === "kimi" ? { cache: { ttl: "5m" as const } } : {}),
  });
  const rawCandidate = env.LUMI_CANDIDATE_ENABLED !== "true"
    ? null
    : createProviderClient({
        provider: env.LUMI_CANDIDATE_PROVIDER ?? "kimi",
        baseUrl: env.LUMI_CANDIDATE_BASE_URL ?? env.LUMI_LLM_BASE_URL,
        apiKey: env.LUMI_CANDIDATE_API_KEY ?? "",
        model: env.LUMI_CANDIDATE_MODEL ?? "",
        fetchImpl: fetch,
        ...(env.LUMI_CANDIDATE_REASONING === undefined ? {} : { reasoning: env.LUMI_CANDIDATE_REASONING }),
        ...(env.LUMI_CANDIDATE_PROVIDER === "kimi" ? { cache: { ttl: "5m" as const } } : {}),
      });
  const rawSearch = createKimiSearchProvider({ baseUrl: env.LUMI_SEARCH_BASE_URL, apiKey: env.LUMI_SEARCH_API_KEY, fetchImpl: fetch });
  const evidenceStore = new InMemoryEvidenceStore(env.LUMI_EVIDENCE_CACHE_ENTRIES ?? 1_000);
  const attemptAudit = (attempt: ModelAttemptAudit): void => {
    log(JSON.stringify({
      event: "model_attempt",
      task: attempt.task,
      provider: attempt.provider,
      model_id: attempt.provider === "candidate" ? (env.LUMI_CANDIDATE_MODEL ?? null) : env.LUMI_LLM_MODEL,
      cache_ttl: (attempt.provider === "candidate" ? env.LUMI_CANDIDATE_PROVIDER : env.LUMI_LLM_PROVIDER) === "kimi" ? "5m" : null,
      pricing_policy: moneyCostPolicy?.id ?? null,
      status: attempt.status,
      error_kind: attempt.errorKind ?? null,
      input_tokens: attempt.usage?.inputTokens ?? null,
      output_tokens: attempt.usage?.outputTokens ?? null,
      cached_input_tokens: attempt.usage?.cachedInputTokens ?? null,
      cache_write_input_tokens: attempt.usage?.cacheWriteInputTokens ?? null,
      reasoning_tokens: attempt.usage?.reasoningTokens ?? null,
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
    return createTaskModelRouter({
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
  const backgroundModels = modelsFor(null, "background");
  const reports = createSharedReports({
    db,
    deps: { env: modelEnv, stdout: quiet, stderr: quiet, writeTrace: quiet, fetchImpl: fetch, resolveHost, signal: new AbortController().signal, now },
    model: backgroundModels.forTask("research"),
    search: budget.wrapSearch(null, "background", rawSearch),
    secrets: [env.LUMI_LLM_API_KEY, env.LUMI_SEARCH_API_KEY, env.SUPABASE_SECRET_KEY],
    log,
  });
  if (env.LUMI_BRIEFING_UTC_HOUR !== undefined) {
    let checkedHour = "";
    const scheduleReport = (): void => {
      const at = now();
      const key = `${at.toISOString().slice(0, 13)}:${String(env.LUMI_BRIEFING_UTC_HOUR)}`;
      if (at.getUTCHours() !== env.LUMI_BRIEFING_UTC_HOUR || checkedHour === key) return;
      checkedHour = key;
      void reports.today().catch(() => {});
    };
    scheduleReport();
    setInterval(scheduleReport, 10 * 60 * 1000).unref();
  } else {
    log("真实版早报调度未开启；打开邀请或看板不会触发早报费用");
  }
  const handler = createCloudHandler({
    db,
    budget,
    demo,
    now,
    readAsset: readDemoAsset,
    maxSessions: env.LUMI_MAX_ACTIVE_SESSIONS ?? 30,
    maxQueue: env.LUMI_MAX_QUEUE ?? 100,
    queueWaitMs: env.LUMI_QUEUE_WAIT_MS ?? 10_000,
    log,
    openSession: (visitorId) => {
      const models = modelsFor(visitorId, "interactive");
      return openCloudSession({
        visitorId,
        db,
        csrfToken: createHmac("sha256", env.SUPABASE_SECRET_KEY).update(`lumi-csrf:${visitorId}`).digest("hex").slice(0, 32),
        env: modelEnv,
        model: models.forTask("complex_reasoning"),
        modelForTask: (task) => models.forTask(task),
        search: budget.wrapSearch(visitorId, "interactive", rawSearch),
        evidenceStore,
        researchContextCompaction: contextCompaction.policy,
        onResearchContextStats: contextAudit,
        reports,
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
  log("真实版已开启");
  // 上线后靠这一行核对模型和价格表。只写域名，不写密钥和完整地址
  log(JSON.stringify({
    event: "cloud_config",
    model: {
      provider: env.LUMI_LLM_PROVIDER,
      model_id: env.LUMI_LLM_MODEL,
      host: new URL(env.LUMI_LLM_BASE_URL).host,
      reasoning: env.LUMI_LLM_REASONING_EFFORT ?? null,
    },
    candidate: rawCandidate === null ? null : {
      provider: env.LUMI_CANDIDATE_PROVIDER ?? "kimi",
      model_id: env.LUMI_CANDIDATE_MODEL ?? null,
      host: new URL(env.LUMI_CANDIDATE_BASE_URL ?? env.LUMI_LLM_BASE_URL).host,
      reasoning: env.LUMI_CANDIDATE_REASONING ?? null,
    },
    search_host: new URL(env.LUMI_SEARCH_BASE_URL).host,
    pricing_policy: moneyCostPolicy?.id ?? null,
    briefing: env.LUMI_BRIEFING_UTC_HOUR !== undefined,
  }));
  return handler;
}

const cloud = buildCloud();
const port = Number(process.env.PORT ?? "3000");
const server = createServer((req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("ok");
    return;
  }
  (cloud ?? demo)(req, res).catch(() => {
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
    server.close();
    void (cloud?.close() ?? Promise.resolve()).finally(() => process.exit(0));
  });
}
