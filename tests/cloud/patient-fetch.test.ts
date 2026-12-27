import { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isCallNotSent } from "../../src/billing/call-boundary.js";
import { createBudget } from "../../src/cloud/budget.js";
import { briefingFirstRoundMicros, briefingFirstRoundTokens, createBriefingMonthlyBudget } from "../../src/cloud/briefing-monthly-budget.js";
import { createMemoryDb } from "../../src/cloud/db.js";
import { createPatientFetch } from "../../src/cloud/patient-fetch.js";
import { createProviderClient } from "../../src/model/index.js";
import { createKimiSearchProvider } from "../../src/tools/index.js";
import { NOW } from "../helpers/cloud-harness.js";
import { validateMoneyCostPolicy } from "../../src/billing/cost.js";

const CODE = "p".repeat(32);
const OK = { choices: [{ finish_reason: "stop", message: { content: "好" } }], usage: { prompt_tokens: 100, completion_tokens: 20 }, search_results: [] };
type Step = { status: number; type?: string; headers?: Record<string, string> } | Error;

/** 依次返回 steps，最后一个一直重复；times 记下每次请求的时刻 */
function provider(steps: readonly Step[]) {
  const times: number[] = [];
  const started = Date.now();
  const fetchImpl: typeof fetch = async () => {
    const step = steps[Math.min(times.length, steps.length - 1)] ?? { status: 200 };
    times.push(Date.now() - started);
    if (step instanceof Error) throw step;
    const body = step.status === 200 ? OK : { error: { type: step.type ?? "server_error", message: "secret-body" } };
    return Response.json(body, { status: step.status, headers: step.headers });
  };
  return { times, fetchImpl };
}

async function setup(steps: readonly Step[], patient = true) {
  const { times, fetchImpl } = provider(steps);
  const lines: string[] = [];
  const db = createMemoryDb([{ code: CODE, maxVisitors: 1, messagesPerVisitor: 5 }]);
  const id = (await db.joinInvite({ code: CODE, tokenHash: "t", recoveryHash: "r", claimHash: "c" })) ?? "";
  const reserveUsage = vi.fn(db.reserveUsage);
  const releaseUsage = vi.fn(db.releaseUsage);
  const budget = createBudget({ db: { ...db, reserveUsage, releaseUsage }, dailyTokens: 100_000, modelMaxOutputTokens: 1_000, now: () => NOW });
  const used = patient ? createPatientFetch({ fetchImpl, log: (text) => lines.push(text), random: () => 0 }) : fetchImpl;
  const config = { baseUrl: "https://model.example.com/v1", apiKey: "test-key", fetchImpl: used };
  const model = budget.wrapModel(id, "interactive", createProviderClient({ ...config, provider: "kimi", model: "m" }));
  const search = budget.wrapSearch(id, "interactive", createKimiSearchProvider(config));
  const controller = new AbortController();
  await db.reserveMessage(id, "chat:1", "2027-01-01T00:00:00Z");
  const settle = async <T>(work: Promise<T>): Promise<T | Error> => {
    const done = work.catch((error: unknown) => error as Error);
    await vi.runAllTimersAsync();
    return done;
  };
  return {
    times, lines, controller, reserveUsage, releaseUsage,
    ask: () => settle(model.complete({ system: "", messages: [], tools: [], signal: controller.signal, auditTaskId: "chat:1" })),
    find: () => settle(search.search("q", { maxResults: 3, signal: controller.signal, auditTaskId: "chat:1" })),
    charged: async () => 100_000 - (await budget.status(id, "interactive")).visitorRemaining,
    messages: async () => (await db.findVisitor("t"))?.messagesUsed,
  };
}

const busy = (headers?: Record<string, string>): Step => ({ status: 429, type: "engine_overloaded_error", headers });

describe("P-57 对方拒绝时不记账，先等一下再试", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock("../../src/cloud/patient-fetch.js");
    vi.doUnmock("../../src/model/index.js");
    vi.doUnmock("../../src/tools/index.js");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("AC-10: 忙的时候等 1.5 秒、4 秒再试，三次请求只占一次预留，成功后按实际记账", async () => {
    const world = await setup([busy(), { status: 503 }, { status: 200 }]);
    expect(await world.ask()).toMatchObject({ text: "好" });
    expect(world.times).toEqual([0, 1_500, 5_500]);
    expect(world.reserveUsage).toHaveBeenCalledTimes(1);
    expect(await world.charged()).toBe(120);
    expect(world.lines).toEqual([]);
  });

  it.each([
    ["Retry-After 秒数", { "retry-after": "3" }, 3_000],
    ["Retry-After 太久", { "retry-after": "60" }, 8_000],
    ["Retry-After 日期", { "retry-after": new Date(NOW.getTime() + 2_000).toUTCString() }, 2_000],
    ["X-RateLimit-Reset 秒数", { "x-ratelimit-reset": "1" }, 1_000],
    ["X-RateLimit-Reset 时间戳", { "x-ratelimit-reset": String(NOW.getTime() / 1_000 + 2) }, 2_000],
    ["看不懂的写法", { "retry-after": "soon" }, 1_500],
  ])("AC-10: %s：按它等，最多 8 秒", async (_name, headers, waited) => {
    const world = await setup([busy(headers), { status: 200 }]);
    await world.ask();
    expect(world.times).toEqual([0, waited]);
  });

  it("AC-9: 重试两次还是忙：不记账，不算一句话，写一行不带正文的日志", async () => {
    const world = await setup([{ status: 429, type: "rate_limit_reached_error" }]);
    expect(await world.ask()).toMatchObject({ status: 429 });
    expect(world.times).toHaveLength(3);
    expect([await world.charged(), await world.messages()]).toEqual([0, 0]);
    expect(world.releaseUsage).toHaveBeenCalledWith(expect.any(String), "provider_rejected", expect.objectContaining({ billing: "rejected" }));
    expect(world.lines).toEqual(['{"event":"provider_rejected","status":429,"type":"rate_limit_reached_error"}']);
  });

  it("AC-11: 欠费不重试，写一行日志，不记账", async () => {
    const world = await setup([{ status: 429, type: "exceeded_current_quota_error" }]);
    await world.ask();
    expect(world.times).toHaveLength(1);
    expect(await world.charged()).toBe(0);
    expect(world.lines).toEqual(['{"event":"provider_rejected","status":429,"type":"exceeded_current_quota_error"}']);
  });

  it.each([400, 401, 403, 404, 500, 504])("AC-9、P-61: %d 不重试，也不记账，不扣句数", async (status) => {
    const world = await setup([{ status }]);
    await world.ask();
    expect(world.times).toHaveLength(1);
    expect([await world.charged(), await world.messages()]).toEqual([0, 0]);
  });

  it("AC-9、P-61: 断线不重试，按估算的用量记，不扣句数", async () => {
    const world = await setup([new Error("reset")]);
    await world.ask();
    expect(world.times).toHaveLength(1);
    expect(await world.charged()).toBeGreaterThan(600);
    expect(await world.charged()).toBeLessThan(700);
    expect(await world.messages()).toBe(0);
  });

  it("AC-10: 等的时候取消或到时限就马上停，不再发，也不记账；共用同一个信号的别的调用不受影响", async () => {
    const world = await setup([busy()]);
    const reason = new DOMException("到时限了", "TimeoutError");
    setTimeout(() => world.controller.abort(reason), 1_000);
    const error = await world.ask();
    expect(error).toMatchObject({ name: "TimeoutError" });
    expect(isCallNotSent(error)).toBe(true);
    expect(isCallNotSent(reason)).toBe(false);
    expect(world.times).toEqual([0]);
    expect(await world.charged()).toBe(0);
  });

  it("AC-12: 搜索一样：忙就等一下再试，一直忙、出错、没有结果都不记账；断线照旧记", async () => {
    const recovered = await setup([busy({ "x-ratelimit-reset": "1" }), { status: 200 }]);
    expect(await recovered.find()).toEqual([]);
    expect(recovered.times).toEqual([0, 1_000]);
    expect(await recovered.charged()).toBe(0);
    const refused = await setup([busy()]);
    await refused.find();
    expect(await refused.charged()).toBe(0);
    const broken = await setup([{ status: 500 }]);
    await broken.find();
    expect(await broken.charged()).toBe(0);
    const offline = await setup([new Error("reset")]);
    await offline.find();
    expect(await offline.charged()).toBe(5_000);
  });

  it("AC-13: 不包这一层就不重试，演示和本地版不变；线上入口的模型和搜索都包了", async () => {
    const plain = await setup([busy()], false);
    await plain.ask();
    expect(plain.times).toHaveLength(1);

    for (const name of Object.keys(process.env)) if (name.startsWith("LUMI_")) vi.stubEnv(name, undefined);
    for (const [name, text] of Object.entries({
      SUPABASE_URL: "https://db.example.com", SUPABASE_SECRET_KEY: "test-database-secret-000000", LUMI_LLM_API_KEY: "k", LUMI_LLM_MODEL: "m",
      LUMI_LLM_BASE_URL: "https://model.example.com/v1", LUMI_SEARCH_API_KEY: "k", LUMI_SEARCH_BASE_URL: "https://search.example.com/v1", LUMI_DAILY_TOKENS: "1200000",
    })) vi.stubEnv(name, text);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process, "on").mockReturnValue(process);
    vi.spyOn(Server.prototype, "listen").mockReturnThis();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(0)));
    vi.resetModules();
    const patient: typeof fetch = async () => Response.json(0);
    const used: unknown[] = [];
    vi.doMock("../../src/cloud/patient-fetch.js", () => ({ createPatientFetch: () => patient }));
    vi.doMock("../../src/model/index.js", async (original) => {
      const real = await original<typeof import("../../src/model/index.js")>();
      return { ...real, createProviderClient: (config: Parameters<typeof createProviderClient>[0]) => { used.push(config.fetchImpl); return real.createProviderClient(config); } };
    });
    vi.doMock("../../src/tools/index.js", async (original) => {
      const real = await original<typeof import("../../src/tools/index.js")>();
      return { ...real, createKimiSearchProvider: (config: Parameters<typeof createKimiSearchProvider>[0]) => { used.push(config.fetchImpl); return real.createKimiSearchProvider(config); } };
    });
    await import("../../src/cloud/main.js");
    expect(used).toHaveLength(4);
    expect(used.slice(0, 2)).toEqual([patient, patient]);
    expect(used.slice(2)).not.toContain(patient);
  });

  it("共享早报的 503 不隐式重试且不能当成免单，模型和搜索各按上界结算", async () => {
    const policy = validateMoneyCostPolicy({
      id: "briefing-503-test",
      models: { original: { modelId: "m", cacheTtl: "5m", inputMicrosPerMillion: 13_000_000, outputMicrosPerMillion: 68_000_000, cachedInputMicrosPerMillion: 1_300_000, cacheWriteMicrosPerMillion: 13_000_000 } },
      searchMaxMicros: 30_000,
    });
    const day = "2026-12-26";
    const now = () => new Date(`${day}T07:00:00+08:00`);
    const db = createMemoryDb([], now);
    const monthly = createBriefingMonthlyBudget({
      db,
      firstRoundMicros: briefingFirstRoundMicros(policy, "original", "m", "5m", 1_800),
      firstRoundTokens: briefingFirstRoundTokens(1_800, 5_000),
      pricingPolicy: policy.id,
      dailyTokens: 1_000_000,
      backgroundDailyTokens: 200_000,
      now,
    });
    const budget = createBudget({ db, briefingBudget: monthly, dailyTokens: 1_000_000, backgroundDailyTokens: 200_000, modelMaxOutputTokens: 6_000, moneyCostPolicy: policy, now });
    expect(await monthly.beforeRun(day)).toMatchObject({ allowed: true });
    const modelProvider = provider([{ status: 503 }]);
    const searchProvider = provider([{ status: 503 }]);
    const model = budget.wrapModelAttempt(null, "background", "original", createProviderClient({
      provider: "kimi", baseUrl: "https://model.example/v1", apiKey: "k", model: "m", fetchImpl: modelProvider.fetchImpl, conservativeBilling: true,
    }), { modelId: "m", cacheTtl: "5m", maxOutputTokens: 1_800, strictCostUpperBound: true });
    const search = budget.wrapSearchAttempt(null, "background", createKimiSearchProvider({
      baseUrl: "https://search.example/v1", apiKey: "k", fetchImpl: searchProvider.fetchImpl, conservativeBilling: true,
    }), { strictCostUpperBound: true });
    await expect(model.complete({ system: "写早报", messages: [], tools: [], signal: new AbortController().signal, maxOutputTokens: 1_800, auditTaskId: `briefing:${day}:first` })).rejects.toMatchObject({ status: 503 });
    await expect(search.search("新闻", { maxResults: 20, signal: new AbortController().signal, auditTaskId: `briefing:${day}:search` })).rejects.toMatchObject({ status: 503 });
    expect(modelProvider.times).toHaveLength(1);
    expect(searchProvider.times).toHaveLength(1);
    await monthly.finishRun(day);
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun(day)).toMatchObject({ spentMicros: expect.any(Number), heldMicros: 0 });
    expect((await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun(day)).spentMicros).toBeGreaterThan(30_000);
  });
});
