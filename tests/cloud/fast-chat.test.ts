import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MoneyCostPolicy } from "../../src/billing/cost.js";
import { BudgetError, createBudget } from "../../src/cloud/budget.js";
import { createMemoryDb, type UsageAudit, type UsageReservationRequest } from "../../src/cloud/db.js";
import { createFastChat, createFastLane, parseChatModel } from "../../src/cloud/fast-chat.js";
import { createProviderClient, createTaskModelRouter, measureLatency, type ModelAttemptAudit } from "../../src/model/index.js";
import { NOW } from "../helpers/cloud-harness.js";

const CODE = "f".repeat(32);
const MIN = 60_000;
const rate = (modelId: string, times: number) => ({ modelId, cacheTtl: "5m" as const, inputMicrosPerMillion: 13_000_000 * times, outputMicrosPerMillion: 68_000_000 * times, cachedInputMicrosPerMillion: 1_300_000, cacheWriteMicrosPerMillion: 13_000_000 * times });
const POLICY: MoneyCostPolicy = { id: "test-price", models: { original: rate("main", 1), chat: rate("quick", 2) }, searchMaxMicros: 30_000 };
type Reply = { status: number; type?: string } | "offline" | "hang" | "slow";

const answer = (text: string): Response => Response.json({ choices: [{ finish_reason: "stop", message: { content: text } }], usage: { prompt_tokens: 100, completion_tokens: 20 } });

/** 真的预算、真的供应商客户端，只有网络是假的。moneyLeft 是这份邀请还剩的钱 */
async function setup(replies: Partial<Record<"quick" | "main", Reply>> = {}, moneyLeft = 100_000_000) {
  const state = { ...replies };
  const asked: string[] = [];
  const attempts: ModelAttemptAudit[] = [];
  const lines: string[] = [];
  const held: UsageReservationRequest[] = [];
  const settled: UsageAudit[] = [];
  const db = createMemoryDb([{ code: CODE, maxVisitors: 1, messagesPerVisitor: 50 }]);
  const id = (await db.joinInvite({ code: CODE, tokenHash: "t", recoveryHash: "r", claimHash: "c" })) ?? "";
  const releaseUsage = vi.fn(db.releaseUsage);
  const budget = createBudget({
    db: {
      ...db,
      releaseUsage,
      async reserveUsage(input) {
        if ((input.reservedCostMicros ?? 0) > moneyLeft) return { state: "cost" };
        held.push(input);
        return db.reserveUsage(input);
      },
      async settleUsage(reservation, audit) {
        settled.push(audit);
        await db.settleUsage(reservation, audit);
      },
    },
    dailyTokens: 10_000_000, modelMaxOutputTokens: 4_096, moneyCostPolicy: POLICY, now: () => new Date(),
  });
  const fetchImpl: typeof fetch = async (_url, init) => {
    const { model } = JSON.parse(String(init?.body)) as { model: "quick" | "main" };
    asked.push(model);
    const reply = state[model];
    if (reply === undefined) return answer(model);
    if (reply === "offline") throw new Error("reset");
    if (reply === "hang") return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error)));
    if (reply === "slow") return new Promise((resolve) => setTimeout(() => resolve(answer(model)), 2_700));
    return Response.json({ error: { type: reply.type ?? "x", message: "secret-body" } }, { status: reply.status });
  };
  const client = (model: string) => measureLatency(createProviderClient({ provider: "kimi", baseUrl: "https://model.example.com/v1", apiKey: "k", model, fetchImpl, cache: { ttl: "5m" } }), () => Date.now());
  const onAttempt = (attempt: ModelAttemptAudit): void => void attempts.push(attempt);
  const router = createTaskModelRouter({
    defaultProvider: "original",
    providers: [{ id: "original", role: "original", client: budget.wrapModelAttempt(id, "interactive", "original", client("main"), { modelId: "main", cacheTtl: "5m" }) }],
    onAttempt,
  });
  const chat = createFastChat({
    fast: budget.wrapModelAttempt(id, "interactive", "chat", client("quick"), { modelId: "quick", cacheTtl: "5m", hasFallback: true }),
    main: router.forTask("complex_reasoning"),
    lane: createFastLane({ now: () => new Date(), log: (text) => lines.push(text) }),
    onAttempt,
  });
  let count = 0;
  const controller = new AbortController();
  return {
    state, asked, attempts, lines, held, settled, releaseUsage, controller,
    async say(): Promise<string | Error> {
      count += 1;
      const key = `chat:${String(count)}`;
      await db.reserveMessage(id, key, "2027-01-01T00:00:00Z");
      const done = chat.complete({ system: "", messages: [], tools: [], signal: controller.signal, auditTaskId: key }).then((response) => response.text, (error: unknown) => error as Error);
      await vi.runAllTimersAsync();
      return done;
    },
    used: async () => (await db.findVisitor("t"))?.messagesUsed,
  };
}

describe("P-60 对话先用快的模型", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("AC-1: 快的能用就只问快的，按它的单价记账，日志写 chat 和用时", async () => {
    const world = await setup({ quick: "slow" });
    expect(await world.say()).toBe("quick");
    expect(world.asked).toEqual(["quick"]);
    expect(world.settled).toHaveLength(1);
    expect(world.settled[0]).toMatchObject({ provider: "chat", providerModel: "quick", actualCostMicros: 100 * 26 + 20 * 136 });
    expect(world.attempts).toEqual([expect.objectContaining({ task: "complex_reasoning", provider: "chat", status: "success", latencyMs: 2_700 })]);
    expect(await world.used()).toBe(1);
  });

  it.each([
    [{ status: 429, type: "engine_overloaded_error" }], [{ status: 429, type: "rate_limit_reached_error" }], [{ status: 429, type: "exceeded_current_quota_error" }],
    [{ status: 503 }], [{ status: 401 }], [{ status: 403 }], [{ status: 404 }],
  ])("AC-2: 快的回 %j：马上换主模型，退还那次预留，只记主模型一笔，只算一句话", async (reply) => {
    const world = await setup({ quick: reply });
    const started = Date.now();
    expect(await world.say()).toBe("main");
    expect(Date.now() - started).toBeLessThan(100);
    expect(world.asked).toEqual(["quick", "main"]);
    expect(world.releaseUsage).toHaveBeenCalledTimes(1);
    expect(world.settled.map((audit) => [audit.provider, audit.actualCostMicros])).toEqual([["original", 100 * 13 + 20 * 68]]);
    expect(world.attempts.map((attempt) => `${attempt.provider}:${attempt.status}`)).toEqual(["chat:error", "original:success"]);
    expect(await world.used()).toBe(1);
  });

  it.each([[{ status: 500 }], [{ status: 502 }], [{ status: 504 }], ["offline"], ["hang"]] as [Reply][])("AC-2: 快的 %j：换主模型；那次可能花了钱，照旧按预留记，仍只算一句话", async (reply) => {
    const world = await setup({ quick: reply });
    expect(await world.say()).toBe("main");
    expect(world.asked).toEqual(["quick", "main"]);
    expect(world.settled.map((audit) => [audit.provider, audit.basis])).toEqual([["chat", "conservative_failure_reservation"], ["original", "provider_usage"]]);
    expect(world.attempts[0]).toMatchObject({ provider: "chat", status: "error", errorKind: "transient", latencyMs: reply === "hang" ? 30_000 : 0 });
    expect(await world.used()).toBe(1);
  });

  it("AC-2: 400 是这句话的问题，不换；用户取消就停，也不算快的坏了", async () => {
    const refused = await setup({ quick: { status: 400, type: "content_filter" } });
    expect(await refused.say()).toMatchObject({ status: 400 });
    expect(refused.asked).toEqual(["quick"]);
    const stopped = await setup({ quick: "hang" });
    setTimeout(() => stopped.controller.abort(), 1_000);
    expect(await stopped.say()).toMatchObject({ name: "AbortError" });
    expect(stopped.asked).toEqual(["quick"]);
  });

  it("AC-3: 连着 2 次用不了，10 分钟内直接用主模型；到点只试一次，还不行再停 10 分钟，好了就恢复", async () => {
    const world = await setup({ quick: { status: 429, type: "exceeded_current_quota_error" } });
    for (let count = 0; count < 4; count += 1) expect(await world.say()).toBe("main");
    expect(world.asked).toEqual(["quick", "main", "quick", "main", "main", "main"]);
    expect(world.lines).toEqual(['{"event":"chat_model_paused","minutes":10,"reason":"429 exceeded_current_quota_error"}']);
    vi.setSystemTime(Date.now() + 10 * MIN);
    world.asked.length = 0;
    await world.say();
    await world.say();
    expect(world.asked).toEqual(["quick", "main", "main"]);
    vi.setSystemTime(Date.now() + 10 * MIN);
    world.state.quick = undefined;
    world.asked.length = 0;
    expect([await world.say(), await world.say()]).toEqual(["quick", "quick"]);
  });

  it.each([["offline", "offline"], ["hang", "timeout"], [{ status: 502 }, "502 x"]] as [Reply, string][])("AC-3: %j 也算用不了，日志写明原因 %s", async (reply, reason) => {
    const world = await setup({ quick: reply });
    await world.say();
    await world.say();
    expect(world.lines).toEqual([JSON.stringify({ event: "chat_model_paused", minutes: 10, reason })]);
  });

  it("AC-3: 中间成功过就重新数；到点时同时来几句，只放一句去试", async () => {
    const world = await setup({ quick: { status: 503 } });
    await world.say();
    world.state.quick = undefined;
    await world.say();
    world.state.quick = { status: 503 };
    await world.say();
    expect(world.lines).toEqual([]);

    const now = { ms: 0 };
    const lane = createFastLane({ now: () => new Date(now.ms), log: () => {} });
    for (let count = 0; count < 2; count += 1) lane.leave(lane.enter() ?? "normal", "bad");
    now.ms = 10 * MIN;
    expect([lane.enter(), lane.enter()]).toEqual(["probe", null]);
    lane.leave("probe", "unknown");
    expect(lane.enter()).toBe("probe");
  });

  it("AC-4: 剩的钱占不下快的、占得下主模型就用主模型，不算快的坏了；两个都占不下才算用完", async () => {
    const world = await setup({}, 400_000);
    for (let count = 0; count < 3; count += 1) expect(await world.say()).toBe("main");
    expect(world.asked).toEqual(["main", "main", "main"]);
    expect(world.lines).toEqual([]);
    expect(await world.used()).toBe(3);
    const empty = await setup({}, 100_000);
    const error = await empty.say();
    expect(error).toBeInstanceOf(BudgetError);
    expect(error).toMatchObject({ reason: "cost" });
    expect(empty.asked).toEqual([]);
  });

  it("AC-5: 「够不够再说一句」按 16 KB 的请求和主模型的单价估：0.385 元", async () => {
    const need = 8_192 * 13 + 4_096 * 68;
    const db = createMemoryDb([]);
    const state = async (left: number) => (await createBudget({
      db: { ...db, usageStatus: async (...args) => ({ ...(await db.usageStatus(...args)), costRemainingMicros: left }) },
      dailyTokens: 1_000_000, modelMaxOutputTokens: 4_096, moneyCostPolicy: POLICY, now: () => NOW,
    }).status("6b5bd1b4-0000-4000-8000-000000000001", "interactive")).state;
    expect(need).toBe(385_024);
    expect([await state(need), await state(need - 1)]).toEqual(["available", "visitor"]);
  });
});

describe("P-60 对话模型的变量", () => {
  const full = {
    LUMI_CHAT_MODEL: "quick", LUMI_CHAT_INPUT_MICROS_PER_MILLION: "26000000", LUMI_CHAT_OUTPUT_MICROS_PER_MILLION: "136000000",
    LUMI_CHAT_CACHED_INPUT_MICROS_PER_MILLION: "1300000", LUMI_CHAT_CACHE_WRITE_MICROS_PER_MILLION: "26000000",
  };

  it("AC-6: 填全才开；都不填或留空就当没有；缺一个、不是正整数就说出是哪个", () => {
    expect(parseChatModel(full, "5m")).toEqual({ rate: rate("quick", 2), invalid: [] });
    expect(parseChatModel({}, "5m")).toEqual({ rate: null, invalid: [] });
    expect(parseChatModel({ LUMI_CHAT_MODEL: " ", LUMI_CHAT_INPUT_MICROS_PER_MILLION: "" }, "5m")).toEqual({ rate: null, invalid: [] });
    for (const bad of [undefined, "", "0", "-1", "1.5", "abc", "1e30", "99999999999999999999"]) {
      expect(parseChatModel({ ...full, LUMI_CHAT_OUTPUT_MICROS_PER_MILLION: bad }, "5m")).toEqual({ rate: null, invalid: ["LUMI_CHAT_OUTPUT_MICROS_PER_MILLION"] });
    }
    expect(parseChatModel({ ...full, LUMI_CHAT_MODEL: undefined }, "5m")).toEqual({ rate: null, invalid: ["LUMI_CHAT_MODEL"] });
  });
});
