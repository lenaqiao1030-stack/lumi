import { describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { BudgetError, createBudget, validateTrialBudgetPlan } from "../../src/cloud/budget.js";
import { ModelHttpError, createTaskModelRouter } from "../../src/model/index.js";
import { markCallNotSent } from "../../src/billing/call-boundary.js";
import { createMemoryDb, type CloudDb, type UsageReservationRequest } from "../../src/cloud/db.js";
import { createSharedReports } from "../../src/cloud/reports.js";
import { createDemoFetch, createDemoSearch, resolveDemoHost } from "../../src/demo/web.js";
import { MODEL_ENV, NOW } from "../helpers/cloud-harness.js";

const ID = "3f1c2b6a-9d4e-4f7a-8b1c-2d3e4f5a6b7c";

function limits(db: CloudDb) {
  return createBudget({
    db,
    dailyTokens: 1_000,
    visitorDailyTokens: 500,
    backgroundDailyTokens: 400,
    modelMaxOutputTokens: 100,
    searchTokens: 100,
    now: () => NOW,
  });
}

function request() {
  return { system: "短说明", messages: [], tools: [], signal: new AbortController().signal };
}

describe("P-43 原子预算、早报与用量证据", () => {
  it("AC-12: 最后一席并发不超发，确定未出网释放，成功和未知只确认一次", async () => {
    const code = "m".repeat(32);
    const db = createMemoryDb([{ code, maxVisitors: 1, messagesPerVisitor: 1 }]);
    const visitor = await db.joinInvite({ code, tokenHash: "t", recoveryHash: "r", claimHash: "c" });
    expect(visitor).not.toBeNull();
    const id = visitor ?? "";
    const held = await Promise.all(Array.from({ length: 30 }, (_, index) => db.reserveMessage(id, `chat:${String(index).padStart(12, "0")}`, "2027-01-01T00:00:00Z")));
    expect(held.filter((value) => value >= 0)).toHaveLength(1);
    await db.releaseMessage(id, "chat:000000000000");
    expect(await db.reserveMessage(id, "chat:released001", "2027-01-01T00:00:00Z")).toBe(0);
    const budget = createBudget({ db, dailyTokens: 1_000, visitorDailyTokens: 500, backgroundDailyTokens: 200, modelMaxOutputTokens: 50, now: () => NOW });
    const unsent = budget.wrapModel(id, "interactive", { complete: async () => { throw markCallNotSent(new Error("local")); } });
    await expect(unsent.complete({ ...request(), auditTaskId: "chat:released001" })).rejects.toThrow("local");
    expect((await db.findVisitor("t"))?.messagesUsed).toBe(0);
    expect(await db.reserveMessage(id, "chat:success0001", "2027-01-01T00:00:00Z")).toBe(0);
    const success = budget.wrapModel(id, "interactive", { complete: async () => ({ text: "ok", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } }) });
    await success.complete({ ...request(), auditTaskId: "chat:success0001" });
    await success.complete({ ...request(), auditTaskId: "chat:success0001" });
    expect((await db.findVisitor("t"))?.messagesUsed).toBe(1);
  });
  it("AC-2: 全周期硬上限不会在第二天重置，百人保障配置必须有足额前台池", async () => {
    expect(validateTrialBudgetPlan({
      trialTotalTokens: 18_000_000,
      interactiveTrialTokens: 14_450_800,
      visitorTrialTokens: 144_508,
      backgroundTrialTokens: 3_549_200,
      trialUserCapacity: 100,
    })).toMatchObject({ guaranteedUsers: 100 });
    expect(() => validateTrialBudgetPlan({
      trialTotalTokens: 18_000_000,
      interactiveTrialTokens: 14_450_799,
      visitorTrialTokens: 144_508,
      backgroundTrialTokens: 3_549_201,
      trialUserCapacity: 100,
    })).toThrow("前台池不足");

    let now = NOW;
    const db = createMemoryDb([]);
    const budget = createBudget({
      db,
      dailyTokens: 1_000,
      visitorDailyTokens: 500,
      backgroundDailyTokens: 400,
      trialTotalTokens: 450,
      interactiveTrialTokens: 400,
      visitorTrialTokens: 300,
      backgroundTrialTokens: 50,
      modelMaxOutputTokens: 50,
      now: () => now,
    });
    const model = budget.wrapModel(ID, "interactive", {
      complete: async () => ({ text: "好", toolCalls: [], usage: { inputTokens: 80, outputTokens: 20 } }),
    });
    await model.complete(request());
    await model.complete(request());
    await expect(model.complete(request())).rejects.toMatchObject({ reason: "visitor" });
    now = new Date(NOW.getTime() + 86_400_000);
    await expect(model.complete(request())).rejects.toMatchObject({ reason: "visitor" });
  });

  it("AC-1: 调用前原子预留，成功结算，失败释放，重复操作幂等", async () => {
    const db = createMemoryDb([]);
    const input: UsageReservationRequest = {
      day: "2026-12-22",
      idempotencyKey: "model-call-1",
      visitorId: ID,
      scope: "interactive",
      kind: "model",
      reservedTokens: 200,
      globalLimit: 1_000,
      visitorLimit: 500,
      backgroundLimit: 400,
      expiresAt: new Date(NOW.getTime() + 60_000).toISOString(),
    };
    const first = await db.reserveUsage(input);
    const repeated = await db.reserveUsage(input);
    expect(first.state).toBe("reserved");
    expect(repeated).toEqual(first);
    expect(first.reservationId).toBeTruthy();
    await db.settleUsage(first.reservationId ?? "", {
      actualTokens: 120,
      providerInputTokens: 100,
      providerOutputTokens: 20,
      providerCachedInputTokens: 40,
      searchRequests: 0,
      resultCount: 0,
      requestBytes: 80,
      responseBytes: 20,
      basis: "provider_usage",
    });
    await db.settleUsage(first.reservationId ?? "", {
      actualTokens: 120,
      providerInputTokens: 100,
      providerOutputTokens: 20,
      providerCachedInputTokens: 40,
      searchRequests: 0,
      resultCount: 0,
      requestBytes: 80,
      responseBytes: 20,
      basis: "provider_usage",
    });
    expect((await db.usageStatus("2026-12-22", ID, 1_000, 500, 400)).visitorRemaining).toBe(380);

    const failing = await db.reserveUsage({ ...input, idempotencyKey: "model-call-2" });
    await db.releaseUsage(failing.reservationId ?? "", "provider_error");
    await db.releaseUsage(failing.reservationId ?? "", "provider_error");
    await expect(db.reserveUsage({ ...input, idempotencyKey: "model-call-2" })).resolves.toEqual({ state: "idempotency" });
    await expect(db.reserveUsage({ ...input, reservedTokens: 201 })).resolves.toEqual({ state: "idempotency" });
    expect((await db.usageStatus("2026-12-22", ID, 1_000, 500, 400)).visitorRemaining).toBe(380);
  });

  it("AC-1: 超预留按真实用量入账并触发全站付费保护，重放不重复结算", async () => {
    const db = createMemoryDb([]);
    const input: UsageReservationRequest = {
      day: "2026-12-22",
      idempotencyKey: "overrun-1",
      visitorId: ID,
      scope: "interactive",
      kind: "model",
      taskKey: "task-overrun",
      reservedTokens: 10,
      globalLimit: 1_000,
      visitorLimit: 500,
      backgroundLimit: 400,
      expiresAt: new Date(NOW.getTime() + 60_000).toISOString(),
    };
    const reserved = await db.reserveUsage(input);
    expect(reserved.state).toBe("reserved");
    const audit = {
      actualTokens: 100,
      providerInputTokens: 80,
      providerOutputTokens: 20,
      providerCachedInputTokens: null,
      searchRequests: 0,
      resultCount: 0,
      requestBytes: 20,
      responseBytes: 10,
      basis: "provider_usage" as const,
    };
    await db.settleUsage(reserved.reservationId ?? "", audit);
    await db.settleUsage(reserved.reservationId ?? "", audit);
    expect(await db.usageStatus("2026-12-22", ID, 1_000, 500, 400)).toMatchObject({
      state: "global",
      globalRemaining: 0,
    });
    await expect(db.reserveUsage({ ...input, idempotencyKey: "after-overrun" })).resolves.toMatchObject({ state: "guarded", guard: { type: "usage_overrun" } });
  });

  it("AC-2: 后台额度不能吃掉交互池，单访客不能吃掉全站", async () => {
    const db = createMemoryDb([]);
    const budget = limits(db);
    const response = { text: "好", toolCalls: [], usage: { inputTokens: 80, outputTokens: 20, cachedInputTokens: 30 } };
    const outputLimits: Array<number | undefined> = [];
    const complete = vi.fn(async (input: Parameters<ModelClient["complete"]>[0]) => {
      outputLimits.push(input.maxOutputTokens);
      return response;
    });
    await budget.wrapModel(null, "background", { complete }).complete(request());
    await budget.wrapModel(null, "background", { complete }).complete(request());
    await expect(budget.wrapModel(null, "background", { complete }).complete(request())).rejects.toMatchObject<Partial<BudgetError>>({ reason: "background" });
    expect(await budget.status(ID, "interactive")).toMatchObject({ state: "available" });

    const visitor = budget.wrapModel(ID, "interactive", { complete });
    await visitor.complete(request());
    await visitor.complete(request());
    await expect(visitor.complete(request())).rejects.toMatchObject<Partial<BudgetError>>({ reason: "visitor" });
    expect(complete).toHaveBeenCalledTimes(4);
    expect(outputLimits[0]).toBe(100);
  });

  it("AC-1/AC-3: 已发出的失败调用按预留量保守计费，且不保存正文", async () => {
    const db = createMemoryDb([]);
    const budget = limits(db);
    const broken = budget.wrapModel(ID, "interactive", { complete: async () => Promise.reject(new Error("secret response")) });
    await expect(broken.complete(request())).rejects.toThrow("secret response");
    expect((await budget.status(ID, "interactive")).visitorRemaining).toBe(199);

    const search = budget.wrapSearch(ID, "interactive", { search: async () => Promise.reject(new Error("private query")) });
    await expect(search.search("private query", { maxResults: 1, signal: request().signal })).rejects.toThrow("private query");
    expect((await budget.status(ID, "interactive")).visitorRemaining).toBe(99);
  });

  it("AC-14: 只有调用边界明确证明未出网时才释放模型和搜索预留", async () => {
    const db = createMemoryDb([]);
    const released: Array<{ code: string; audit: unknown }> = [];
    const budget = createBudget({
      db: {
        reserveUsage: db.reserveUsage,
        settleUsage: db.settleUsage,
        usageStatus: db.usageStatus,
        releaseUsage: async (id, code, audit) => {
          released.push({ code, audit });
          await db.releaseUsage(id, code, audit);
        },
      },
      dailyTokens: 1_000,
      visitorDailyTokens: 500,
      backgroundDailyTokens: 200,
      modelMaxOutputTokens: 50,
      searchTokens: 100,
      now: () => NOW,
    });
    const before = (await budget.status(ID, "interactive")).visitorRemaining;
    const model = budget.wrapModelAttempt(ID, "interactive", "fake", {
      complete: async () => { throw markCallNotSent(new ModelHttpError("local preflight", 0)); },
    });
    await expect(model.complete(request())).rejects.toThrow("local preflight");
    const search = budget.wrapSearch(ID, "interactive", {
      search: async () => { throw markCallNotSent(new Error("bad local query")); },
    });
    await expect(search.search("q", { maxResults: 1, signal: request().signal })).rejects.toThrow("bad local query");
    expect((await budget.status(ID, "interactive")).visitorRemaining).toBe(before);
    expect(released).toEqual([
      expect.objectContaining({ code: "provider_not_sent", audit: expect.objectContaining({ billing: "not_sent", provider: "fake" }) }),
      expect.objectContaining({ code: "provider_not_sent", audit: expect.objectContaining({ billing: "not_sent", provider: "search" }) }),
    ]);
  });

  it("AC-14: 同名或未知异常不能伪造未出网证据", async () => {
    const db = createMemoryDb([]);
    const budget = createBudget({ db, dailyTokens: 1_000, visitorDailyTokens: 500, backgroundDailyTokens: 200, modelMaxOutputTokens: 50, now: () => NOW });
    const fake = new Error("not really preflight");
    fake.name = "ModelConfigError";
    await expect(budget.wrapModel(ID, "interactive", { complete: async () => { throw fake; } }).complete(request())).rejects.toBe(fake);
    expect((await budget.status(ID, "interactive")).visitorRemaining).toBe(349);
  });

  it("AC-13: 未知价格在外呼前拒绝，已知模型和搜索传入原子微元预留", async () => {
    const fakeResponse = { text: "ok", toolCalls: [], usage: { inputTokens: 80, outputTokens: 20 } };
    const db = createMemoryDb([]);
    const reserved: UsageReservationRequest[] = [];
    const audits: Array<Parameters<CloudDb["settleUsage"]>[1]> = [];
    const guardedDb = {
      reserveUsage: async (input: UsageReservationRequest) => {
        reserved.push(input);
        if (input.reservedCostMicros === null || input.reservedCostMicros === undefined) return { state: "pricing" as const };
        return db.reserveUsage(input);
      },
      releaseUsage: db.releaseUsage,
      usageStatus: db.usageStatus,
      settleUsage: async (id: string, audit: Parameters<CloudDb["settleUsage"]>[1]) => { audits.push(audit); await db.settleUsage(id, audit); },
    };
    const base = { db: guardedDb, dailyTokens: 10_000, visitorDailyTokens: 5_000, backgroundDailyTokens: 1_000, modelMaxOutputTokens: 50, searchTokens: 100, now: () => NOW };
    let calls = 0;
    const noPrice = createBudget(base).wrapModelAttempt(ID, "interactive", "unknown", { complete: async () => { calls += 1; return fakeResponse; } });
    await expect(noPrice.complete(request())).rejects.toMatchObject({ reason: "pricing" });
    expect(calls).toBe(0);

    const priced = createBudget({ ...base, moneyCostPolicy: {
      id: "official-test-v1",
      models: { original: { modelId: "test-model", cacheTtl: "5m", inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 1_000_000, cachedInputMicrosPerMillion: 1_000_000, cacheWriteMicrosPerMillion: 1_000_000 } },
      searchMaxMicros: 77,
    } });
    await priced.wrapModelAttempt(ID, "interactive", "original", { requestBytes: () => 80, complete: async () => { calls += 1; return fakeResponse; } }, { modelId: "test-model", cacheTtl: "5m" }).complete(request());
    await priced.wrapSearch(ID, "interactive", { search: async () => [{ title: "t", url: "https://example.com", snippet: "s" }] }).search("q", { maxResults: 1, signal: request().signal });
    expect(reserved.at(-2)).toMatchObject({ reservedCostMicros: expect.any(Number), pricingPolicy: "official-test-v1" });
    expect(reserved.at(-1)).toMatchObject({ reservedCostMicros: 77, pricingPolicy: "official-test-v1" });
    expect(audits.at(-2)?.actualCostMicros).toBe(100);
    expect(audits.at(-1)?.actualCostMicros).toBe(77);
  });

  it("AC-13: 按真正发出去的请求体预留；剩下的钱不够一句时提前说用完了", async () => {
    const db = createMemoryDb([]);
    const reserved: UsageReservationRequest[] = [];
    let costRemainingMicros = 10_000_000;
    const watched = {
      reserveUsage: async (input: UsageReservationRequest) => {
        reserved.push(input);
        return db.reserveUsage(input);
      },
      releaseUsage: db.releaseUsage,
      settleUsage: db.settleUsage,
      usageStatus: async (...args: Parameters<CloudDb["usageStatus"]>) => ({ ...(await db.usageStatus(...args)), costRemainingMicros }),
    };
    const base = { db: watched, dailyTokens: 1_000_000, modelMaxOutputTokens: 1_000, now: () => NOW };
    const rate = { modelId: "test-model", cacheTtl: null, inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 1_000_000, cachedInputMicrosPerMillion: 0, cacheWriteMicrosPerMillion: 0 };
    const budget = createBudget({ ...base, moneyCostPolicy: { id: "official-test-v1", models: { original: rate }, searchMaxMicros: 77 } });
    const model = { requestBytes: () => 60_000, complete: async () => ({ text: "ok", toolCalls: [], usage: { inputTokens: 10, outputTokens: 1 } }) };
    await budget.wrapModelAttempt(ID, "interactive", "original", model, { modelId: "test-model" }).complete(request());
    expect(reserved.at(-1)).toMatchObject({ reservedTokens: 31_000, reservedCostMicros: 31_000 });
    expect((await budget.status(ID, "interactive")).state).toBe("available");
    costRemainingMicros = 1_000;
    expect((await budget.status(ID, "interactive")).state).toBe("visitor");
    expect((await createBudget(base).status(ID, "interactive")).state).toBe("unknown");
  });

  it("AC-13: 候选失败和原模型回退分别原子预留并只结算一次", async () => {
    const db = createMemoryDb([]);
    const budget = createBudget({
      db,
      dailyTokens: 1_000,
      visitorDailyTokens: 500,
      backgroundDailyTokens: 200,
      modelMaxOutputTokens: 50,
      now: () => NOW,
    });
    const calls: string[] = [];
    const attempts: string[] = [];
    const router = createTaskModelRouter({
      defaultProvider: "original",
      providers: [
        {
          id: "original",
          role: "original",
          client: budget.wrapModelAttempt(ID, "interactive", "original", {
            complete: async () => {
              calls.push("original");
              return { text: "ok", toolCalls: [], usage: { inputTokens: 80, outputTokens: 20 } };
            },
          }),
        },
        {
          id: "candidate",
          role: "candidate",
          enabled: true,
          client: budget.wrapModelAttempt(ID, "interactive", "candidate", {
            complete: async () => {
              calls.push("candidate");
              throw new ModelHttpError("temporary", 503);
            },
          }),
        },
      ],
      routes: { simple_chat: { provider: "candidate", fallback: "original", fallbackOnTransient: true } },
      onAttempt: (attempt) => attempts.push(`${attempt.provider}:${attempt.status}`),
    });
    await expect(router.forTask("simple_chat").complete(request())).resolves.toMatchObject({ text: "ok" });
    expect(calls).toEqual(["candidate", "original"]);
    expect(attempts).toEqual(["candidate:error", "original:success"]);
    expect((await budget.status(ID, "interactive")).visitorRemaining).toBe(249);
  });

  it("AC-3: Kimi 缓存写入、推理 token 和请求 TTL 进入去敏成本审计", async () => {
    const real = createMemoryDb([]);
    const audits: Array<Parameters<CloudDb["settleUsage"]>[1]> = [];
    const budget = createBudget({
      db: {
        reserveUsage: real.reserveUsage,
        usageStatus: real.usageStatus,
        releaseUsage: real.releaseUsage,
        settleUsage: async (id, audit) => {
          audits.push(audit);
          await real.settleUsage(id, audit);
        },
      },
      dailyTokens: 1_000,
      visitorDailyTokens: 500,
      backgroundDailyTokens: 200,
      modelMaxOutputTokens: 50,
      now: () => NOW,
    });
    const model = budget.wrapModelAttempt(ID, "interactive", "kimi", {
      complete: async () => ({
        text: "ok",
        toolCalls: [],
        usage: {
          inputTokens: 80,
          outputTokens: 20,
          cachedInputTokens: 30,
          cacheWriteInputTokens: 40,
          reasoningTokens: 12,
        },
      }),
    }, { cacheTtl: "5m" });
    await model.complete(request());
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      provider: "kimi",
      providerCachedInputTokens: 30,
      providerCacheWriteInputTokens: 40,
      providerReasoningTokens: 12,
      providerCacheTtl: "5m",
      actualTokens: 100,
    });
  });

  it("P-47 AC-14: 缓存数字矛盾时回答照常返回，结算按最贵的输入单价并写进审计", async () => {
    const real = createMemoryDb([]);
    const audits: Array<Parameters<CloudDb["settleUsage"]>[1]> = [];
    const budget = createBudget({
      db: { ...real, settleUsage: async (id, audit) => {
        audits.push(audit);
        await real.settleUsage(id, audit);
      } },
      dailyTokens: 10_000,
      visitorDailyTokens: 5_000,
      modelMaxOutputTokens: 50,
      moneyCostPolicy: { id: "test-prices", searchMaxMicros: 1, models: { original: {
        modelId: "m", cacheTtl: "5m", inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 4_000_000, cachedInputMicrosPerMillion: 500_000, cacheWriteMicrosPerMillion: 2_000_000,
      } } },
      now: () => NOW,
    });
    const answer = { text: "好", toolCalls: [], usage: { inputTokens: 60, outputTokens: 10, cacheConflict: true as const } };
    const model = budget.wrapModelAttempt(ID, "interactive", "original", { complete: async () => answer }, { modelId: "m", cacheTtl: "5m" });
    expect(await model.complete(request())).toEqual(answer);
    expect(audits[0]).toMatchObject({ actualCostMicros: 160, costBasis: "provider_usage_worst_input", providerCachedInputTokens: null, providerCacheWriteInputTokens: null });
  });

  it("AC-4: 两个进程争同一天早报只能一个领取，失败状态可读且不重试", async () => {
    const db = createMemoryDb([]);
    const complete = vi.fn(async () => Promise.reject(new Error("provider down")));
    const make = () => createSharedReports({
      db,
      model: { complete },
      search: createDemoSearch(),
      secrets: [],
      deps: {
        env: MODEL_ENV,
        stdout: () => {},
        stderr: () => {},
        writeTrace: () => {},
        fetchImpl: createDemoFetch(),
        resolveHost: resolveDemoHost,
        signal: new AbortController().signal,
        now: () => NOW,
      },
    });
    const [left, right] = await Promise.all([make().today(), make().today()]);
    expect(left).toBeNull();
    expect(right).toBeNull();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(await make().todayState()).toMatchObject({ day: "2026-12-22", status: "failed", errorCode: "model_error" });
    await make().today();
    expect(complete).toHaveBeenCalledTimes(1);
  });
});
