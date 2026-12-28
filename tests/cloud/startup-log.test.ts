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

const CANDIDATE_PRICES = {
  LUMI_CANDIDATE_INPUT_MICROS_PER_MILLION: "2000000", LUMI_CANDIDATE_OUTPUT_MICROS_PER_MILLION: "8000000",
  LUMI_CANDIDATE_CACHED_INPUT_MICROS_PER_MILLION: "40000", LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION: "2000000",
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
      routes: { chat: "original", research: "original", recheck: "original" },
      limits: { concurrency: 14, rpm: 95, search_qps: 3 },
      search_host: "search.example.com",
      pricing_policy: "price-table-1",
      research: "lean",
      number_every_days: 0,
      briefing: false,
      briefing_monthly_limit_micros: 10_000_000,
      briefing_first_round_micros: 797_000,
      off: [],
    });
    const all = lines.join("");
    for (const secret of [...Object.values(SECRETS), "/private", "trace=hidden"]) expect(all).not.toContain(secret);
  });

  it("P-62 AC-1: 限速的三个变量可以改；填错了说出是哪个", async () => {
    const lines = await start({ LUMI_PROVIDER_CONCURRENCY: "38", LUMI_PROVIDER_RPM: "90", LUMI_SEARCH_QPS: "5" });
    expect(config(lines)).toMatchObject({ limits: { concurrency: 38, rpm: 90, search_qps: 5 } });
    expect((await start({ LUMI_PROVIDER_RPM: "0" })).join("")).toContain("LUMI_PROVIDER_RPM");
  });

  it("P-72 AC-6: 查资料的新查法默认开；填 false 回到一步步查，日志写明", async () => {
    expect(config(await start({ LUMI_LEAN_RESEARCH_ENABLED: "true" }))).toMatchObject({ research: "lean" });
    vi.restoreAllMocks();
    expect(config(await start({ LUMI_LEAN_RESEARCH_ENABLED: "false" }))).toMatchObject({ research: "steps" });
  });

  it("P-70 AC-13: 盯数字的几天查一次：不填、填 0 或 off 是不做，能填到 7，日志写明；填错了说出是哪个", async () => {
    expect(config(await start({ LUMI_NUMBER_EVERY_DAYS: "3" }))).toMatchObject({ number_every_days: 3 });
    for (const off of ["0", "off"]) {
      vi.restoreAllMocks();
      expect(config(await start({ LUMI_NUMBER_EVERY_DAYS: off }))).toMatchObject({ number_every_days: 0 });
    }
    for (const bad of ["-1", "8", "1.5", "三", ""]) {
      vi.restoreAllMocks();
      expect((await start({ LUMI_NUMBER_EVERY_DAYS: bad })).join("")).toContain("不合法：LUMI_NUMBER_EVERY_DAYS");
    }
  });

  it("AC-16: 开了备用模型和早报时一起写明；价格没配齐时编号是空的", async () => {
    const lines = await start({
      ...CANDIDATE_PRICES,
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

describe("P-65 可以不填的变量填 off 等于没填", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  /** 去掉时间、用时和这次运行的编号，只比说了什么 */
  const said = (lines: string[]): string[] => lines.map((line) => String(JSON.parse(line).message).replace(/"duration_ms":\d+/, '"duration_ms":0'));
  const asked = (): string[] => vi.mocked(fetch).mock.calls.map(([url]) => String(url).split("?")[0] ?? "").sort();

  it.each(["off", " OFF "])("AC-1: 早报钟点填「%s」，启动日志、发出的请求都和没有这个变量一样", async (value) => {
    const absent = said(await start());
    const absentCalls = asked();
    vi.restoreAllMocks();
    const lines = await start({ LUMI_BRIEFING_UTC_HOUR: value });
    expect(config(lines)).toMatchObject({ briefing: false, off: ["LUMI_BRIEFING_UTC_HOUR"] });
    expect(said(lines).map((line) => line.replace('"off":["LUMI_BRIEFING_UTC_HOUR"]', '"off":[]'))).toEqual(absent);
    expect(asked()).toEqual(absentCalls);
    expect(asked().filter((url) => url.includes("shared_report"))).toEqual([]);
  });

  it.each([["22:44:59", false], ["22:45:00", true]] as const)("AC-1: UTC %s 真实入口按北京时刻备稿并保留月上限", async (at, due) => {
    vi.useFakeTimers({ now: new Date(`2026-12-31T${at}Z`), toFake: ["Date"] });
    try {
      const lines = await start({ LUMI_BRIEFING_UTC_HOUR: "23", LUMI_BRIEFING_MAX_OUTPUT_TOKENS: "1800", TZ: "UTC" });
      expect(config(lines)).toMatchObject({ briefing: true, briefing_publish_utc_hour: 23, briefing_prepare_minutes: 15,
        briefing_monthly_limit_micros: 10_000_000, briefing_first_round_micros: 511_400 });
      expect(asked().some((url) => url.includes("shared_report"))).toBe(due);
    } finally {
      vi.useRealTimers();
    }
  });

  it("AC-1: 没关的时候会去领早报，证明上一条不是空的", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-24T05:00:00Z"), toFake: ["Date"] });
    try {
      await start({ LUMI_BRIEFING_UTC_HOUR: "3", TZ: "Asia/Shanghai" });
      await vi.waitFor(() => expect(asked().some((url) => url.includes("shared_report"))).toBe(true));
    } finally {
      vi.useRealTimers();
    }
  });

  it("AC-2: 别的可选变量也一样：限速回到默认，分流不开，人数用默认", async () => {
    const names = ["LUMI_PROVIDER_CONCURRENCY", "LUMI_PROVIDER_RPM", "LUMI_SEARCH_QPS", "LUMI_MAX_ACTIVE_SESSIONS", "LUMI_MAX_QUEUE", "LUMI_QUEUE_WAIT_MS",
      "LUMI_ROUTE_CHAT", "LUMI_ROUTE_RESEARCH", "LUMI_ROUTE_RECHECK", "LUMI_CANDIDATE_ENABLED", "LUMI_CANDIDATE_MODEL",
      "LUMI_VISITOR_DAILY_TOKENS", "LUMI_CHECK_MIN_COST_MICROS", "LUMI_RESEARCH_CONTEXT_COMPACTION_ENABLED"];
    const lines = await start(Object.fromEntries(names.map((name) => [name, "off"])));
    expect(config(lines)).toMatchObject({ candidate: null, routes: { chat: "original", research: "original", recheck: "original" }, limits: { concurrency: 14, rpm: 95, search_qps: 3 }, off: [...names].sort() });
    expect(said(lines)).toContain("真实版已开启");
  });

  it("AC-3: 必填的填 off 照旧关掉真实版；备用模型的 off 档照旧是一个档位", async () => {
    const closed = said(await start({ LUMI_DAILY_TOKENS: "off" })).join("");
    expect(closed).toContain("不合法：LUMI_DAILY_TOKENS");
    expect(closed).not.toContain("真实版已开启");
    vi.restoreAllMocks();
    const lines = await start({ ...CANDIDATE_PRICES, LUMI_CANDIDATE_ENABLED: "true", LUMI_CANDIDATE_PROVIDER: "deepseek", LUMI_CANDIDATE_MODEL: "small", LUMI_CANDIDATE_BASE_URL: "https://candidate.example.com/v1", LUMI_CANDIDATE_REASONING: "off" });
    expect(config(lines)).toMatchObject({ candidate: { reasoning: "off" }, off: [] });
  });

  it.each(["LUMI_RECHECK_ENABLED", "LUMI_DAILY_ROUND_ENABLED", "LUMI_LEAN_RESEARCH_ENABLED"])("AC-3: %s 不填是开着，填 off 报填错，不悄悄打开", async (name) => {
    expect(said(await start({ [name]: "off" })).join("")).toContain(`不合法：${name}`);
  });

  it.each(["LUMI_BRIEFING_UTC_HOUR", "LUMI_CHECK_MIN_COST_MICROS", "LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION", "LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION",
    "LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION", "LUMI_CANDIDATE_INPUT_MICROS_PER_MILLION", "LUMI_CANDIDATE_CACHED_INPUT_MICROS_PER_MILLION", "LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION",
    "LUMI_PROVIDER_RPM", "LUMI_MAX_QUEUE"])("AC-4: %s 留空不当成 0：说出是哪个，真实版不开", async (name) => {
    for (const blank of ["", "  "]) {
      const lines = said(await start({ [name]: blank }));
      expect(lines.join("")).toContain(`不合法：${name}`);
      expect(lines).not.toContain("真实版已开启");
      vi.restoreAllMocks();
    }
  });
});
