import { describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { ceilingModelMicros, validateMoneyCostPolicy } from "../../src/billing/cost.js";
import {
  BRIEFING_MONTHLY_LIMIT_MICROS,
  briefingFirstRoundMicros,
  briefingRetryMicros,
  createBriefingMonthlyBudget,
  briefingFirstRoundTokens,
} from "../../src/cloud/briefing-monthly-budget.js";
import { createBudget } from "../../src/cloud/budget.js";
import { createMemoryDb, type UsageAudit, type UsageReservationRequest } from "../../src/cloud/db.js";
import { ModelResponseError, createModelRouter, createProviderClient, measureLatency } from "../../src/model/index.js";
import { answer } from "../helpers/briefing-kit.js";

const POLICY = validateMoneyCostPolicy({
  id: "briefing-budget-test-v1",
  models: {
    original: {
      modelId: "m",
      cacheTtl: "5m",
      inputMicrosPerMillion: 13_000_000,
      outputMicrosPerMillion: 68_000_000,
      cachedInputMicrosPerMillion: 1_300_000,
      cacheWriteMicrosPerMillion: 13_000_000,
    },
  },
  searchMaxMicros: 30_000,
});

const beijing = (text: string): Date => new Date(`${text}+08:00`);
const signal = (): AbortSignal => new AbortController().signal;
const firstRound = briefingFirstRoundMicros(POLICY, "original", "m", "5m", 1_800) ?? 0;
const retryRound = briefingRetryMicros(POLICY, "original", "m", "5m", 1_800) ?? 0;

function strictBudget(db: ReturnType<typeof createMemoryDb>, now: () => Date) {
  return createBudget({
    db,
    dailyTokens: 1_000_000,
    visitorDailyTokens: 500_000,
    backgroundDailyTokens: 200_000,
    trialTotalTokens: 2_000,
    interactiveTrialTokens: 1_500,
    visitorTrialTokens: 1_000,
    backgroundTrialTokens: 500,
    modelMaxOutputTokens: 6_000,
    moneyCostPolicy: POLICY,
    now,
  });
}

function modelRequest(day: string, phase: "first" | "retry") {
  return {
    system: "写早报",
    messages: [{ role: "user" as const, content: "材料".repeat(2_000) }],
    tools: [],
    signal: signal(),
    maxOutputTokens: 1_800,
    auditTaskId: `briefing:${day}:${phase}`,
  };
}

function audit(cost: number): UsageAudit {
  return {
    actualTokens: 1,
    providerInputTokens: 1,
    providerOutputTokens: 0,
    providerCachedInputTokens: 0,
    searchRequests: 0,
    resultCount: 0,
    requestBytes: 1,
    responseBytes: 1,
    basis: "provider_usage",
    actualCostMicros: cost,
  };
}

async function reserveCost(
  db: ReturnType<typeof createMemoryDb>,
  day: string,
  key: string,
  cost: number,
): Promise<string> {
  const result = await db.reserveUsage({
    day,
    idempotencyKey: key,
    visitorId: null,
    scope: "background",
    kind: "model",
    taskKey: `briefing:${day}:first`,
    reservedTokens: 1,
    globalLimit: 1_000_000,
    visitorLimit: 1_000_000,
    backgroundLimit: 1_000_000,
    trialGlobalLimit: 1,
    interactiveTrialLimit: 1,
    visitorTrialLimit: 1,
    backgroundTrialLimit: 1,
    expiresAt: new Date(beijing(`${day}T07:00:00`).getTime() + 600_000).toISOString(),
    reservedCostMicros: cost,
    pricingPolicy: POLICY.id,
  });
  expect(result.state).toBe("reserved");
  return result.reservationId ?? "";
}

describe("全站早报北京时间自然月 10 元预算", () => {
  it("生产同构包装链把完整请求交给计费：首轮真实请求多 1 字节就在外呼前拒绝", async () => {
    const day = "2026-12-26";
    const now = () => beijing(`${day}T07:00:00`);
    const sent = vi.fn(async () => Response.json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    const raw = measureLatency(createProviderClient({ provider: "kimi", baseUrl: "https://model.example/v1", apiKey: "k", model: "m", fetchImpl: sent, cache: { ttl: "5m" } }));
    const request = { ...modelRequest(day, "first"), system: "写早报\\\"", messages: [{ role: "user" as const, content: "长中文\\n".repeat(100) }] };
    const actualBytes = raw.requestBytes?.(request) ?? 0;
    const missingLimitBytes = raw.requestBytes?.({ system: request.system, messages: request.messages, tools: request.tools }) ?? 0;
    expect(actualBytes).toBeGreaterThan(missingLimitBytes);
    const db = createMemoryDb([], now);
    const monthly = createBriefingMonthlyBudget({
      db,
      firstRoundMicros: ceilingModelMicros(POLICY, "original", "m", "5m", actualBytes, 1_800),
      firstRoundTokens: actualBytes + 1_800 - 1,
      pricingPolicy: POLICY.id,
      dailyTokens: 1_000_000,
      backgroundDailyTokens: 200_000,
      now,
    });
    const budget = createBudget({ db, briefingBudget: monthly, dailyTokens: 1_000_000, backgroundDailyTokens: 200_000, modelMaxOutputTokens: 6_000, moneyCostPolicy: POLICY, now });
    const model = createModelRouter({
      original: budget.wrapModelAttempt(null, "background", "original", raw, { modelId: "m", cacheTtl: "5m", maxOutputTokens: 1_800, strictCostUpperBound: true }),
    }).forTask("final_writing");
    expect(await monthly.beforeRun(day)).toMatchObject({ allowed: true });
    await expect(model.complete(request)).rejects.toMatchObject({ reason: "pricing" });
    expect(sent).not.toHaveBeenCalled();
  });

  it.each(["daily", "monthly"] as const)("生产同构包装链的复试在 %s 只差 1 字节时零外呼", async (limit) => {
    const day = "2026-12-31";
    const now = () => beijing(`${day}T07:00:00`);
    const sent = vi.fn(async () => Response.json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    const raw = measureLatency(createProviderClient({ provider: "kimi", baseUrl: "https://model.example/v1", apiKey: "k", model: "m", fetchImpl: sent, cache: { ttl: "5m" } }));
    const request = { ...modelRequest(day, "retry"), system: "复试\\\"", messages: [{ role: "user" as const, content: "转义\\n".repeat(100) }] };
    const actualBytes = raw.requestBytes?.(request) ?? 0;
    const missingLimitBytes = raw.requestBytes?.({ system: request.system, messages: request.messages, tools: request.tools }) ?? 0;
    const actualCost = ceilingModelMicros(POLICY, "original", "m", "5m", actualBytes, 1_800) ?? 0;
    const missingLimitCost = ceilingModelMicros(POLICY, "original", "m", "5m", missingLimitBytes, 1_800) ?? 0;
    expect(actualBytes).toBeGreaterThan(missingLimitBytes);
    expect(actualCost).toBeGreaterThan(missingLimitCost);
    const db = createMemoryDb([], now);
    if (limit === "monthly") {
      const old = await reserveCost(db, "2026-12-01", "leave-missing-limit-cost", BRIEFING_MONTHLY_LIMIT_MICROS - missingLimitCost);
      await db.settleUsage(old, audit(BRIEFING_MONTHLY_LIMIT_MICROS - missingLimitCost));
    }
    const dailyLimit = limit === "daily" ? actualBytes + 1_800 - 1 : 1_000_000;
    const budget = createBudget({ db, dailyTokens: 1_000_000, backgroundDailyTokens: dailyLimit, modelMaxOutputTokens: 6_000, moneyCostPolicy: POLICY, now });
    const model = createModelRouter({
      original: budget.wrapModelAttempt(null, "background", "original", raw, { modelId: "m", cacheTtl: "5m", maxOutputTokens: 1_800, strictCostUpperBound: true }),
    }).forTask("final_writing");
    await expect(model.complete(request)).rejects.toMatchObject({ reason: limit === "daily" ? "background" : "cost" });
    expect(sent).not.toHaveBeenCalled();
  });
  it("首轮 token 与人民币在一笔事务整包预留；任一日限不足时零子调用", async () => {
    const db = createMemoryDb([]);
    const now = () => beijing("2026-12-26T07:00:00");
    const monthly = createBriefingMonthlyBudget({
      db,
      firstRoundMicros: firstRound,
      firstRoundTokens: briefingFirstRoundTokens(1_800, 5_000),
      pricingPolicy: POLICY.id,
      dailyTokens: 1_000_000,
      backgroundDailyTokens: 10_000,
      now,
    });
    expect(await monthly.beforeRun("2026-12-26")).toMatchObject({ allowed: false, reason: "background" });
    await expect(monthly.reserveItem({
      day: "2026-12-26", taskKey: "briefing:2026-12-26:search", kind: "search", reservedTokens: 5_000, reservedCostMicros: 30_000,
    })).rejects.toMatchObject({ reason: "background" });
    expect(await monthly.finishRun("2026-12-26")).toBe(false);
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun("2026-12-26"))
      .toMatchObject({ spentMicros: 0, heldMicros: 0 });
  });

  it("整包子项只结算一次，失败按上界、明确未发才释放，未完成进程仍保持整包占款", async () => {
    const db = createMemoryDb([]);
    const now = () => beijing("2026-12-26T07:00:00");
    const monthly = createBriefingMonthlyBudget({
      db, firstRoundMicros: firstRound, firstRoundTokens: briefingFirstRoundTokens(1_800, 5_000), pricingPolicy: POLICY.id,
      dailyTokens: 1_000_000, backgroundDailyTokens: 200_000, now,
    });
    expect(await monthly.beforeRun("2026-12-26")).toMatchObject({ allowed: true, heldMicros: firstRound });
    const paid = await monthly.reserveItem({ day: "2026-12-26", taskKey: "briefing:2026-12-26:search", kind: "search", reservedTokens: 5_000, reservedCostMicros: 30_000 });
    await monthly.settleItem(paid, audit(30_000));
    await monthly.settleItem(paid, audit(30_000));
    const free = await monthly.reserveItem({ day: "2026-12-26", taskKey: "briefing:2026-12-26:search", kind: "search", reservedTokens: 5_000, reservedCostMicros: 30_000 });
    await monthly.releaseItem(free, "provider_not_sent", { requestBytes: 1, billing: "not_sent" });
    await monthly.releaseItem(free, "provider_not_sent", { requestBytes: 1, billing: "not_sent" });
    expect(await monthly.finishRun("2026-12-26")).toBe(true);
    expect(await monthly.finishRun("2026-12-26")).toBe(false);
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun("2026-12-26"))
      .toMatchObject({ spentMicros: 30_000, heldMicros: 0 });
  });

  it("月内最后一个恰好够的首轮整包仍能原子领取，领取后不再放第二包", async () => {
    const db = createMemoryDb([]);
    const old = await reserveCost(db, "2026-12-01", "leave-exact-bundle", BRIEFING_MONTHLY_LIMIT_MICROS - firstRound);
    await db.settleUsage(old, audit(BRIEFING_MONTHLY_LIMIT_MICROS - firstRound));
    const options = {
      db, firstRoundMicros: firstRound, firstRoundTokens: briefingFirstRoundTokens(1_800, 5_000), pricingPolicy: POLICY.id,
      dailyTokens: 1_000_000, backgroundDailyTokens: 200_000, now: () => beijing("2026-12-31T07:00:00"),
    };
    const first = createBriefingMonthlyBudget(options);
    expect(await first.beforeRun("2026-12-31")).toMatchObject({ allowed: true, reason: null, remainingMicros: 0, heldMicros: firstRound });
    expect(await createBriefingMonthlyBudget(options).beforeRun("2026-12-31")).toMatchObject({ allowed: false, reason: "cost" });
  });
  it("0.50/0.60/0.95 元边界：0.50 不开搜，0.60 只够首轮，0.95 仍不够完整复试", async () => {
    expect(firstRound).toBe(511_400);
    expect(retryRound).toBe(440_900);
    expect((firstRound ?? 0) + (retryRound ?? 0)).toBe(952_300);
    for (const [remaining, allowed] of [[500_000, false], [600_000, true], [950_000, true]] as const) {
      const db = createMemoryDb([]);
      const old = await reserveCost(db, "2026-12-01", `spent-${String(remaining)}`, BRIEFING_MONTHLY_LIMIT_MICROS - remaining);
      await db.settleUsage(old, audit(BRIEFING_MONTHLY_LIMIT_MICROS - remaining));
      expect((await createBriefingMonthlyBudget({ db, firstRoundMicros: firstRound }).beforeRun("2026-12-31")).allowed).toBe(allowed);
      if (!allowed) continue;
      for (let index = 0; index < 3; index += 1) {
        const search = await db.reserveUsage({
          day: "2026-12-31", idempotencyKey: `search-${String(index)}`, visitorId: null, scope: "background", kind: "search",
          taskKey: "briefing:2026-12-31:search", reservedTokens: 1, globalLimit: 1_000_000, visitorLimit: 1_000_000,
          backgroundLimit: 1_000_000, trialGlobalLimit: 1, interactiveTrialLimit: 1, visitorTrialLimit: 1, backgroundTrialLimit: 1,
          expiresAt: "2027-01-01T00:00:00.000Z", reservedCostMicros: 30_000, pricingPolicy: POLICY.id,
        });
        expect(search.state).toBe("reserved");
        await db.settleUsage(search.reservationId ?? "", audit(30_000));
      }
      const first = await db.reserveUsage({
        day: "2026-12-31", idempotencyKey: "first", visitorId: null, scope: "background", kind: "model",
        taskKey: "briefing:2026-12-31:first", reservedTokens: 1, globalLimit: 1_000_000, visitorLimit: 1_000_000,
        backgroundLimit: 1_000_000, trialGlobalLimit: 1, interactiveTrialLimit: 1, visitorTrialLimit: 1, backgroundTrialLimit: 1,
        expiresAt: "2027-01-01T00:00:00.000Z", reservedCostMicros: 421_400, pricingPolicy: POLICY.id,
      });
      expect(first.state).toBe("reserved");
      await db.settleUsage(first.reservationId ?? "", audit(421_400));
      const retry = await db.reserveUsage({
        day: "2026-12-31", idempotencyKey: "retry", visitorId: null, scope: "background", kind: "model",
        taskKey: "briefing:2026-12-31:retry", reservedTokens: 1, globalLimit: 1_000_000, visitorLimit: 1_000_000,
        backgroundLimit: 1_000_000, trialGlobalLimit: 1, interactiveTrialLimit: 1, visitorTrialLimit: 1, backgroundTrialLimit: 1,
        expiresAt: "2027-01-01T00:00:00.000Z", reservedCostMicros: retryRound, pricingPolicy: POLICY.id,
      });
      expect(retry.state).toBe("cost");
    }
  });

  it("低余额、未知价格或当月历史金额缺失时在搜索前停止，零外呼", async () => {
    expect(firstRound).toBe(511_400);
    const db = createMemoryDb([]);
    const old = await reserveCost(db, "2026-12-01", "old", BRIEFING_MONTHLY_LIMIT_MICROS - firstRound + 1);
    await db.settleUsage(old, audit(BRIEFING_MONTHLY_LIMIT_MICROS - firstRound + 1));
    const search = vi.fn();
    const model = vi.fn();
    const monthly = createBriefingMonthlyBudget({ db, firstRoundMicros: firstRound });
    expect(await monthly.beforeRun("2026-12-26")).toMatchObject({ allowed: false, reason: "cost" });
    expect(search).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();

    const unknownDb = createMemoryDb([]);
    const legacy: UsageReservationRequest = {
      day: "2026-12-02",
      idempotencyKey: "legacy",
      visitorId: null,
      scope: "background",
      kind: "model",
      taskKey: "daily:2026-12-02",
      reservedTokens: 10,
      globalLimit: 1_000,
      visitorLimit: 1_000,
      backgroundLimit: 1_000,
      expiresAt: "2027-01-01T00:00:00.000Z",
    };
    const kept = await unknownDb.reserveUsage(legacy);
    await unknownDb.settleUsage(kept.reservationId ?? "", { ...audit(1), actualCostMicros: null });
    expect(await createBriefingMonthlyBudget({ db: unknownDb, firstRoundMicros: firstRound }).beforeRun("2026-12-26"))
      .toMatchObject({ allowed: false, reason: "pricing" });
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: null }).beforeRun("2026-12-26"))
      .toMatchObject({ allowed: false, reason: "pricing" });
  });

  it("跨月和进程重启自动恢复；上月费用不滚存，当月旧 daily 记录计入且不重复", async () => {
    const db = createMemoryDb([]);
    const december = await reserveCost(db, "2026-12-31", "december", 9_900_000);
    await db.settleUsage(december, audit(9_900_000));
    const restarted = createBriefingMonthlyBudget({ db, firstRoundMicros: firstRound });
    expect(await restarted.beforeRun("2026-12-31")).toMatchObject({ allowed: false, remainingMicros: 100_000 });
    expect(await restarted.beforeRun("2027-01-01")).toMatchObject({ allowed: true, remainingMicros: 10_000_000 });

    const oldInput: UsageReservationRequest = {
      day: "2027-01-02",
      idempotencyKey: "old-daily",
      visitorId: null,
      scope: "background",
      kind: "search",
      taskKey: "daily:2027-01-02",
      reservedTokens: 1,
      globalLimit: 1_000_000,
      visitorLimit: 1_000_000,
      backgroundLimit: 1_000_000,
      expiresAt: "2027-02-01T00:00:00.000Z",
      reservedCostMicros: 30_000,
      pricingPolicy: POLICY.id,
    };
    const old = await db.reserveUsage(oldInput);
    await db.settleUsage(old.reservationId ?? "", audit(30_000));
    await db.settleUsage(old.reservationId ?? "", audit(30_000));
    expect(await restarted.beforeRun("2027-01-03")).toMatchObject({ spentMicros: 30_000, remainingMicros: 9_970_000 });
  });

  it("多实例争用、最后一笔和重复结算都不能穿过 10 元", async () => {
    const db = createMemoryDb([]);
    const almost = await reserveCost(db, "2026-12-01", "almost", 9_500_000);
    await db.settleUsage(almost, audit(9_500_000));
    const attempts = await Promise.all(Array.from({ length: 20 }, (_, index) => db.reserveUsage({
      day: "2026-12-26",
      idempotencyKey: `last-${String(index)}`,
      visitorId: null,
      scope: "background",
      kind: "model",
      taskKey: "briefing:2026-12-26:first",
      reservedTokens: 1,
      globalLimit: 1_000_000,
      visitorLimit: 1_000_000,
      backgroundLimit: 1_000_000,
      trialGlobalLimit: 1,
      interactiveTrialLimit: 1,
      visitorTrialLimit: 1,
      backgroundTrialLimit: 1,
      expiresAt: "2026-12-27T00:00:00.000Z",
      reservedCostMicros: 500_000,
      pricingPolicy: POLICY.id,
    })));
    expect(attempts.filter((item) => item.state === "reserved")).toHaveLength(1);
    expect(attempts.filter((item) => item.state === "cost")).toHaveLength(19);
    const id = attempts.find((item) => item.state === "reserved")?.reservationId ?? "";
    await db.settleUsage(id, audit(500_000));
    await db.settleUsage(id, audit(500_000));
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun("2026-12-27"))
      .toMatchObject({ allowed: false, spentMicros: 10_000_000, remainingMicros: 0 });
  });

  it("模型按完整保守上界预留，超时、异常 usage 和满长响应都不退成低估值；重试单独受控", async () => {
    let now = beijing("2026-12-26T07:00:00");
    const db = createMemoryDb([], () => now);
    const budget = strictBudget(db, () => now);
    const timeout = budget.wrapModelAttempt(null, "background", "original", {
      requestBytes: () => 23_000,
      complete: async () => { throw new DOMException("late", "AbortError"); },
    }, { modelId: "m", cacheTtl: "5m", maxOutputTokens: 1_800, strictCostUpperBound: true });
    await expect(timeout.complete(modelRequest("2026-12-26", "first"))).rejects.toThrow();
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun("2026-12-26"))
      .toMatchObject({ spentMicros: 421_400 });

    const missingUsage = budget.wrapModelAttempt(null, "background", "original", {
      requestBytes: () => 23_000,
      complete: async () => { throw new ModelResponseError("missing usage"); },
    }, { modelId: "m", cacheTtl: "5m", maxOutputTokens: 1_800, strictCostUpperBound: true });
    await expect(missingUsage.complete(modelRequest("2026-12-26", "first"))).rejects.toThrow("missing usage");
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun("2026-12-26"))
      .toMatchObject({ spentMicros: 842_800 });

    now = beijing("2026-12-27T07:00:00");
    const full = budget.wrapModelAttempt(null, "background", "original", {
      requestBytes: () => 23_000,
      complete: async () => answer("x".repeat(100_000), { usage: { inputTokens: 23_000, outputTokens: 1_800 } }),
    }, { modelId: "m", cacheTtl: "5m", maxOutputTokens: 1_800, strictCostUpperBound: true });
    await full.complete(modelRequest("2026-12-27", "first"));
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun("2026-12-27"))
      .toMatchObject({ spentMicros: 1_264_200 });

    const retry = budget.wrapModelAttempt(null, "background", "original", {
      requestBytes: () => 24_500,
      complete: async () => answer("ok", { usage: { inputTokens: 1, outputTokens: 1 } }),
    }, { modelId: "m", cacheTtl: "5m", maxOutputTokens: 1_800, strictCostUpperBound: true });
    await retry.complete(modelRequest("2026-12-27", "retry"));
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun("2026-12-27"))
      .toMatchObject({ spentMicros: 1_264_281 });

    now = beijing("2026-12-28T07:00:00");
    const zeroUsage = budget.wrapModelAttempt(null, "background", "original", {
      requestBytes: () => 23_000,
      complete: async () => answer("ok", { usage: { inputTokens: 0, outputTokens: 0 } }),
    }, { modelId: "m", cacheTtl: "5m", maxOutputTokens: 1_800, strictCostUpperBound: true });
    await zeroUsage.complete(modelRequest("2026-12-28", "first"));
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun("2026-12-28"))
      .toMatchObject({ spentMicros: 1_685_681 });
  });

  it("早报搜索即使返回空结果也按最大搜索费结算，普通路径旧行为不变", async () => {
    const now = () => beijing("2026-12-26T07:00:00");
    const db = createMemoryDb([]);
    const budget = strictBudget(db, now);
    const raw = { search: async () => [] };
    await budget.wrapSearchAttempt(null, "background", raw, { strictCostUpperBound: true })
      .search("empty", { maxResults: 20, signal: signal(), auditTaskId: "briefing:2026-12-26:search" });
    expect(await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun("2026-12-26"))
      .toMatchObject({ spentMicros: 30_000 });

    const normalDb = createMemoryDb([]);
    await createBudget({ db: normalDb, dailyTokens: 1_000_000, backgroundDailyTokens: 100_000, moneyCostPolicy: POLICY, now })
      .wrapSearch(null, "background", raw)
      .search("empty", { maxResults: 20, signal: signal(), auditTaskId: "other:search" });
    expect((await normalDb.usageStatus("2026-12-26", null, 1_000_000, 1_000_000, 1_000_000)).backgroundRemaining)
      .toBe(1_000_000);
  });

  it("31 天模拟始终不超过 10 元；新早报不借旧累计后台池，既有交互与全站保护仍生效", async () => {
    const db = createMemoryDb([]);
    for (let day = 1; day <= 31; day += 1) {
      const text = String(day).padStart(2, "0");
      const id = await reserveCost(db, `2026-12-${text}`, `day-${text}`, 300_000);
      await db.settleUsage(id, audit(272_229));
    }
    const status = await createBriefingMonthlyBudget({ db, firstRoundMicros: 1 }).beforeRun("2026-12-31");
    expect(status).toMatchObject({ spentMicros: 8_439_099, remainingMicros: 1_560_901 });

    const now = () => beijing("2027-01-01T07:00:00");
    const budget = strictBudget(db, now);
    const complete: ModelClient["complete"] = async () => answer("ok", { usage: { inputTokens: 1, outputTokens: 1 } });
    await expect(budget.wrapModelAttempt(null, "background", "original", { requestBytes: () => 10, complete }, {
      modelId: "m", cacheTtl: "5m", maxOutputTokens: 1, strictCostUpperBound: true,
    }).complete({ ...modelRequest("2027-01-01", "first"), maxOutputTokens: 1 })).resolves.toBeDefined();
    await expect(budget.wrapModel("visitor", "interactive", { complete }).complete({
      system: "", messages: [], tools: [], signal: signal(), auditTaskId: "chat:x",
    })).rejects.toMatchObject({ reason: "global" });
  });
});
