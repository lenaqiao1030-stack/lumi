import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { z } from "zod";
import { createModel } from "../cli/run.js";
import { createDemoHttpHandler } from "../demo/http.js";
import { readDemoAsset } from "../demo/session.js";
import { createKimiSearchProvider } from "../tools/index.js";
import { createBudget } from "./budget.js";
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
  LUMI_SEARCH_API_KEY: z.string().min(1),
  LUMI_SEARCH_BASE_URL: z.string().startsWith("https://"),
  LUMI_DAILY_TOKENS: z.coerce.number().int().positive(),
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
  const resolveHost = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((item) => item.address);
  const db = createSupabaseDb({ url: env.SUPABASE_URL, secretKey: env.SUPABASE_SECRET_KEY, fetchImpl: fetch, now });
  const budget = createBudget({ db, dailyTokens: env.LUMI_DAILY_TOKENS, now });
  const model = budget.wrapModel(createModel(env, fetch));
  const search = budget.wrapSearch(
    createKimiSearchProvider({ baseUrl: env.LUMI_SEARCH_BASE_URL, apiKey: env.LUMI_SEARCH_API_KEY, fetchImpl: fetch }),
  );
  const modelEnv = {
    LUMI_LLM_API_KEY: env.LUMI_LLM_API_KEY,
    LUMI_LLM_MODEL: env.LUMI_LLM_MODEL,
    LUMI_LLM_BASE_URL: env.LUMI_LLM_BASE_URL,
    LUMI_SEARCH_API_KEY: env.LUMI_SEARCH_API_KEY,
    LUMI_SEARCH_BASE_URL: env.LUMI_SEARCH_BASE_URL,
  };
  const quiet = (): void => {};
  const reports = createSharedReports({
    db,
    deps: { env: modelEnv, stdout: quiet, stderr: quiet, writeTrace: quiet, fetchImpl: fetch, resolveHost, signal: new AbortController().signal, now },
    model,
    search,
    secrets: [env.LUMI_LLM_API_KEY, env.LUMI_SEARCH_API_KEY, env.SUPABASE_SECRET_KEY],
    log,
  });
  const handler = createCloudHandler({
    db,
    budget,
    demo,
    now,
    readAsset: readDemoAsset,
    openSession: (visitorId) =>
      openCloudSession({ visitorId, db, env: modelEnv, model, search, reports, fetchImpl: fetch, resolveHost, readAsset: readDemoAsset, now }),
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
