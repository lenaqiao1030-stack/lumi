import { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";

const SECRETS = {
  SUPABASE_SECRET_KEY: "test-database-secret-000000",
  LUMI_LLM_API_KEY: "test-model-secret",
  LUMI_CANDIDATE_API_KEY: "test-candidate-secret",
  LUMI_SEARCH_API_KEY: "test-search-secret",
};

const BASE = {
  ...SECRETS,
  SUPABASE_URL: "https://db.example.com",
  LUMI_LLM_MODEL: "kimi-main",
  LUMI_LLM_BASE_URL: "https://model.example.com/private/v1?trace=hidden",
  LUMI_LLM_REASONING_EFFORT: "low",
  LUMI_SEARCH_BASE_URL: "https://search.example.com/private/v1?trace=hidden",
  LUMI_DAILY_TOKENS: "1200000",
  LUMI_COST_POLICY_ID: "price-table-1",
  LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION: "13000000",
  LUMI_ORIGINAL_OUTPUT_MICROS_PER_MILLION: "68000000",
  LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION: "1300000",
  LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION: "13000000",
  LUMI_SEARCH_MAX_COST_MICROS: "30000",
};

/** 执行真正的线上入口；只拦住监听端口和出网 */
async function start(extra: Record<string, string | undefined> = {}): Promise<string[]> {
  for (const name of Object.keys(process.env)) if (name.startsWith("LUMI_")) vi.stubEnv(name, undefined);
  for (const [name, value] of Object.entries({ TZ: process.env.TZ ?? "UTC", ...BASE, ...extra })) vi.stubEnv(name, value);
  const lines: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  vi.spyOn(process, "on").mockReturnValue(process);
  vi.spyOn(Server.prototype, "listen").mockReturnThis();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(0)));
  vi.resetModules();
  await import("../../src/cloud/main.js");
  return lines;
}

function config(lines: string[]): unknown {
  const found = lines.map((line) => String(JSON.parse(line).message)).filter((message) => message.includes('"cloud_config"'));
  expect(found).toHaveLength(1);
  return JSON.parse(found[0] ?? "");
}

describe("P-43 启动日志", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("AC-16: 真实入口启动后写明模型、域名、价格表和早报，不含密钥和完整地址", async () => {
    const lines = await start();
    expect(config(lines)).toEqual({
      event: "cloud_config",
      model: { provider: "kimi", model_id: "kimi-main", host: "model.example.com", reasoning: "low" },
      candidate: null,
      chat_model: null,
      limits: { concurrency: 14, rpm: 95, search_qps: 3 },
      search_host: "search.example.com",
      pricing_policy: "price-table-1",
      briefing: false,
    });
    const all = lines.join("");
    for (const secret of [...Object.values(SECRETS), "/private", "trace=hidden"]) expect(all).not.toContain(secret);
  });

  it("P-62 AC-1: 限速的三个变量可以改；填错了说出是哪个", async () => {
    const lines = await start({ LUMI_PROVIDER_CONCURRENCY: "38", LUMI_PROVIDER_RPM: "90", LUMI_SEARCH_QPS: "5" });
    expect(config(lines)).toMatchObject({ limits: { concurrency: 38, rpm: 90, search_qps: 5 } });
    expect((await start({ LUMI_PROVIDER_RPM: "0" })).join("")).toContain("LUMI_PROVIDER_RPM");
  });

  it("AC-16: 开了备用模型和早报时一起写明；价格没配齐时编号是空的", async () => {
    const lines = await start({
      LUMI_CANDIDATE_ENABLED: "true",
      LUMI_CANDIDATE_PROVIDER: "deepseek",
      LUMI_CANDIDATE_MODEL: "deepseek-small",
      LUMI_CANDIDATE_BASE_URL: "https://candidate.example.com/private/v1",
      LUMI_CANDIDATE_REASONING: "off",
      LUMI_BRIEFING_UTC_HOUR: String((new Date().getUTCHours() + 12) % 24),
      LUMI_SEARCH_MAX_COST_MICROS: undefined,
    });
    expect(config(lines)).toMatchObject({
      candidate: { provider: "deepseek", model_id: "deepseek-small", host: "candidate.example.com", reasoning: "off" },
      briefing: true,
    });
    for (const secret of Object.values(SECRETS)) expect(lines.join("")).not.toContain(secret);
  });
});

describe("P-56 思考深度默认低档", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    ["kimi", undefined, "low"],
    ["kimi", "max", "max"],
    ["deepseek", undefined, null],
    ["deepseek", "high", "high"],
  ])("AC-4: %s 填 %s 时用 %s", async (provider, effort, used) => {
    const lines = await start({ LUMI_LLM_PROVIDER: provider, LUMI_LLM_REASONING_EFFORT: effort });
    expect(config(lines)).toMatchObject({ model: { provider, reasoning: used } });
  });
});
