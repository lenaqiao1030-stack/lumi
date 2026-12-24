import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelClient, ModelResponse } from "../../src/agent/index.js";
import { runResearcher } from "../../src/assistant/harness/researcher.js";
import type { SpendPlan } from "../../src/assistant/quota.js";
import { isCallNotSent } from "../../src/billing/call-boundary.js";
import type { MoneyCostPolicy } from "../../src/billing/cost.js";
import { modelAttemptLog } from "../../src/cloud/attempt-log.js";
import { BudgetError, createBudget } from "../../src/cloud/budget.js";
import { CloudDbError, createMemoryDb, type CloudDb, type UsageReservationRequest, type UsageStatus } from "../../src/cloud/db.js";
import { MAIN_PAUSE_MS, createFastLane, guardMain } from "../../src/cloud/fast-chat.js";
import { createGuardLog } from "../../src/cloud/guard-log.js";
import { cloudBar, quotaPage } from "../../src/cloud/pages.js";
import { CHECK_MIN_COST_MICROS, createQuotaGate } from "../../src/cloud/quota.js";
import { SESSION_OUTPUT_TOKENS } from "../../src/cloud/session.js";
import { createDemoModel } from "../../src/demo/model.js";
import { ModelUnavailableError, isModelBusy, isModelDown } from "../../src/model/busy.js";
import { ModelHttpError } from "../../src/model/index.js";
import type { Job, Run } from "../../src/schemas/index.js";
import { NOW, memoryDb, pendingCard, withCloud } from "../helpers/cloud-harness.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { FIXED_TODAY, baseResearchDeps, fetchTool, testRules, textStep } from "../helpers/harness-test-kit.js";
import { makeActiveWatch, makeRunningCheckJob } from "../helpers/watch-check-harness.js";

const DOWN = "我这边暂时连不上，这句没接住。过一会儿再说一遍就好。";
const CLOSED = "Lumi 暂时停用了，我们在处理。看板上的待办和资料照常能看、能改。";
const RESTARTED = "刚才服务重启了，这句没接住。再说一遍就好。";
const RATE = { modelId: "main", cacheTtl: null, inputMicrosPerMillion: 13_000_000, outputMicrosPerMillion: 68_000_000, cachedInputMicrosPerMillion: 0, cacheWriteMicrosPerMillion: 0 };
const POLICY: MoneyCostPolicy = { id: "test-price", models: { original: RATE }, searchMaxMicros: 30_000 };
const ANSWER: ModelResponse = { text: "好", toolCalls: [], usage: { inputTokens: 100, outputTokens: 20 } };
const request = (signal = new AbortController().signal) => ({ system: "s", messages: [], tools: [], signal });
const items = async <T>(db: CloudDb, name: string): Promise<T[]> => {
  const id = (await db.recentVisitors(""))[0] ?? "";
  const text = (await db.loadFiles(id)).get(`data/${name}.json`);
  return text === undefined ? [] : (JSON.parse(text) as { items: T[] }).items;
};

describe("P-61 输出上限按用途定", () => {
  it("AC-1: 对话、查资料、写结论各按自己的上限发出去", async () => {
    const caps: Record<string, Set<number | undefined>> = {};
    const demo = createDemoModel({ today: () => "2026-12-22" });
    const model: ModelClient = {
      async complete(asked) {
        const kind = asked.system.includes("私人助理") ? "chat" : asked.tools.length > 0 ? "research" : "check";
        (caps[kind] ??= new Set()).add(asked.maxOutputTokens);
        return demo.complete(asked);
      },
    };
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("下周四下午两点去报名 AI 开发者大会");
      await client.post(pendingCard(await client.waitChat(/confirm/)), { csrf: /name="csrf" value="([^"]+)"/.exec((await client.get("/chat")).body)?.[1] ?? "", nonce: "n".repeat(12) });
      await vi.waitFor(() => expect(Object.keys(caps).sort()).toEqual(["chat", "check", "research"]), 5_000);
    }, { model });
    expect(Object.fromEntries(Object.entries(caps).map(([kind, values]) => [kind, [...values]]))).toEqual({ chat: [2_000], research: [2_000], check: [2_000] });
    expect(SESSION_OUTPUT_TOKENS.material).toBe(3_000);
  });

  it("AC-1: 写满被截断时日志看得出来；没截断是 false，出错是 null", () => {
    const line = (extra: object): unknown => (JSON.parse(modelAttemptLog({ task: "complex_reasoning", provider: "original", status: "success", ...extra }, { modelId: "m", cacheTtl: null, pricingPolicy: null })) as { truncated: unknown }).truncated;
    expect([line({ truncated: true }), line({}), line({ status: "error" })]).toEqual([true, false, null]);
  });

  it("AC-1: 「够不够再说一句」按 2,000 估", async () => {
    let left = 8_192 * 13 + 2_000 * 68;
    const db = createMemoryDb([]);
    const budget = createBudget({
      db: { ...db, usageStatus: async (...args) => ({ ...(await db.usageStatus(...args)), costRemainingMicros: left }) },
      dailyTokens: 1_000_000, modelMaxOutputTokens: 4_096, chatOutputTokens: 2_000, moneyCostPolicy: POLICY, now: () => NOW,
    });
    expect((await budget.status(null, "interactive")).state).toBe("available");
    left -= 1;
    expect((await budget.status(null, "interactive")).state).toBe("visitor");
  });
});

/** 钱的数字由测试给：left 是还剩的，held 是占着的 */
function moneyBudget(money: { left: number; held: number }, options: { holdWaitMs?: number; reserve?: () => void } = {}) {
  const db = createMemoryDb([]);
  const settled = vi.fn(db.settleUsage);
  const guards: unknown[] = [];
  const asked: UsageReservationRequest[] = [];
  const budget = createBudget({
    db: {
      ...db,
      settleUsage: settled,
      async reserveUsage(input) {
        options.reserve?.();
        asked.push(input);
        return (input.reservedCostMicros ?? 0) > money.left ? { state: "cost" } : db.reserveUsage(input);
      },
      usageStatus: async (...args): Promise<UsageStatus> => ({ ...(await db.usageStatus(...args)), costRemainingMicros: money.left, costHeldMicros: money.held }),
    },
    dailyTokens: 1_000_000, modelMaxOutputTokens: 2_000, moneyCostPolicy: POLICY, now: () => NOW, holdWaitMs: options.holdWaitMs, onGuard: (guard) => guards.push(guard),
  });
  const ask = (model: ModelClient = { complete: async () => ANSWER }) => budget.wrapModelAttempt("v", "interactive", "original", model, { modelId: "main" }).complete(request());
  return { budget, settled, guards, asked, ask };
}

describe("P-61 钱怎么记", () => {
  it.each([["断线", () => new ModelHttpError("x", 0)], ["超时", () => new DOMException("x", "TimeoutError")]])("AC-3: %s：输入按字节 ÷ 3、输出按 600 记，不按预留记", async (_name, make) => {
    const world = moneyBudget({ left: 3_000_000, held: 0 });
    await expect(world.ask({ requestBytes: () => 9_000, complete: async () => { throw make(); } })).rejects.toBeDefined();
    expect(world.settled.mock.calls[0]?.[1]).toMatchObject({ actualTokens: 3_600, actualCostMicros: 3_000 * 13 + 600 * 68, basis: "estimated_failure_usage" });
  });

  it("AC-9: 钱只是被占着就等它结算，占到再问；看板照常能说", async () => {
    const money = { left: 10_000, held: 1_000_000 };
    const world = moneyBudget(money);
    expect((await world.budget.status("v", "interactive")).state).toBe("available");
    setTimeout(() => Object.assign(money, { left: 1_000_000, held: 0 }), 100);
    expect(await world.ask()).toBe(ANSWER);
    expect(new Set(world.asked.map((input) => input.idempotencyKey)).size).toBe(1);
  });

  it("AC-9: 等满了还占着，说没排上，不说用完；加上占着的也不够才是用完，不等", async () => {
    const waited = await moneyBudget({ left: 10_000, held: 1_000_000 }, { holdWaitMs: 0 }).ask().catch((error: unknown) => error);
    expect([isModelBusy(waited), isCallNotSent(waited)]).toEqual([true, true]);
    await expect(moneyBudget({ left: 10_000, held: 20_000 }).ask()).rejects.toMatchObject({ reason: "cost" });
  });

  it("AC-5: 占钱时数据库连不上，算暂时连不上，一次也没问", async () => {
    const complete = vi.fn(async () => ANSWER);
    const error = await moneyBudget({ left: 3_000_000, held: 0 }, { reserve: () => { throw new CloudDbError("预留用量", 0); } }).ask({ complete }).catch((found: unknown) => found);
    expect([isModelDown(error), isCallNotSent(error)]).toEqual([true, true]);
    expect(complete).not.toHaveBeenCalled();
  });

  it("AC-10: 一次用量超过天花板，当场就说全站停了", async () => {
    const world = moneyBudget({ left: 3_000_000, held: 0 });
    await world.ask({ requestBytes: () => 90, complete: async () => ({ ...ANSWER, usage: { inputTokens: 100, outputTokens: 20 } }) });
    expect(world.guards).toEqual([]);
    await world.ask({ requestBytes: () => 90, complete: async () => ({ ...ANSWER, usage: { inputTokens: 100, outputTokens: 2_000 } }) });
    expect(world.guards).toEqual([{ type: "cost_overrun", at: NOW.toISOString() }]);
  });
});

describe("P-61 两个模型都坏时先停一下", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const state: { fail: Error | null } = { fail: null };
    const complete = vi.fn(async (): Promise<ModelResponse> => {
      if (state.fail !== null) throw state.fail;
      return ANSWER;
    });
    const lines: string[] = [];
    const lane = createFastLane({ now: () => new Date(), log: (text) => lines.push(text), pauseMs: MAIN_PAUSE_MS, event: "main_model_paused" });
    const model = guardMain({ complete }, lane);
    const ask = (): Promise<unknown> => model.complete(request()).catch((error: unknown) => error);
    return { state, complete, lines, lane, ask };
  }

  it.each([["500", new ModelHttpError("x", 500)], ["503", new ModelHttpError("x", 503)], ["断线", new ModelHttpError("x", 0)], ["超时", new DOMException("x", "TimeoutError")]])("AC-4: 主模型连续 2 次 %s，60 秒内不再发；到点只放一个，好了就恢复", async (_name, error) => {
    const world = setup();
    world.state.fail = error;
    for (let count = 0; count < 5; count += 1) await world.ask();
    expect(world.complete).toHaveBeenCalledTimes(2);
    expect(world.lines).toHaveLength(1);
    expect(JSON.parse(world.lines[0] ?? "")).toMatchObject({ event: "main_model_paused", minutes: 1 });
    const refused = await world.ask();
    expect([refused instanceof ModelUnavailableError, isModelDown(refused), isCallNotSent(refused)]).toEqual([true, true, true]);
    vi.setSystemTime(Date.now() + MAIN_PAUSE_MS);
    expect(world.lane.paused()).toBe(false);
    await Promise.all([world.ask(), world.ask()]);
    expect(world.complete).toHaveBeenCalledTimes(3);
    vi.setSystemTime(Date.now() + MAIN_PAUSE_MS);
    world.state.fail = null;
    expect([await world.ask(), await world.ask()]).toEqual([ANSWER, ANSWER]);
  });

  it.each([["400", new ModelHttpError("x", 400)], ["密钥不对", new ModelHttpError("x", 401)], ["太忙", new ModelHttpError("x", 429)], ["用户停下", new DOMException("x", "AbortError")], ["额度不够", new BudgetError("cost")]])("AC-4: %s 不算主模型坏了", async (_name, error) => {
    const world = setup();
    world.state.fail = error;
    for (let count = 0; count < 4; count += 1) await world.ask();
    expect(world.complete).toHaveBeenCalledTimes(4);
  });

  it("AC-4: 停着的时候后台的检查等它恢复再开始，也不算额度用完", async () => {
    let paused = true;
    const status = vi.fn(async (): Promise<UsageStatus> => ({ state: "available", globalRemaining: 1, visitorRemaining: 1, backgroundRemaining: 1 }));
    const started = createQuotaGate({ status, paused: () => paused }).before();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(status).not.toHaveBeenCalled();
    paused = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await started).toBeNull();
  });
});

describe("P-61 主模型停着时的 09:00", () => {
  it("AC-4: 这一轮和打开的页面都先不查；恢复以后照常查", async () => {
    let paused = true;
    const db = memoryDb(5, 5, () => NOW);
    const complete = vi.fn(createDemoModel({ today: () => "2026-12-22" }).complete);
    await withCloud(async ({ visitor, round }) => {
      const client = visitor();
      await client.join();
      const id = (await db.recentVisitors(""))[0] ?? "";
      await db.saveFiles(id, new Map([["data/watches.json", JSON.stringify({ version: 1, items: [makeActiveWatch({ query: "开发者大会 报名时间", createdAt: new Date(2026, 11, 20, 10).toISOString() })] })]]));
      await round.tick();
      await client.get("/");
      expect([complete.mock.calls.length, await items(db, "jobs")]).toEqual([0, []]);
      paused = false;
    }, { db, paused: () => paused, model: { complete } });
    await withCloud(async ({ round }) => {
      await round.tick();
      expect((await items<Run>(db, "runs")).map((run) => run.status)).toEqual(["ok"]);
    }, { db, paused: () => paused, model: { complete } });
  });
});

describe("P-61 查资料不半途而废", () => {
  const rules = testRules({ researcher: { maxTurns: 10, maxToolCalls: 10, maxDurationSec: 180, maxTokens: 200_000 } });
  const page = (n: number) => fetchTool(`f${String(n)}`, `https://news.example/${String(n)}`);
  function run(spare: (plan: SpendPlan) => boolean, steps = [page(1), page(2), textStep("完成")], blocked = false) {
    const model = new FakeModelClient(steps);
    const deps = baseResearchDeps({ model, rules, hits: [], fetchImpl: async (url) => new Response(`${String(url)} 正文`.repeat(20), { headers: { "content-type": "text/plain" } }) });
    return runResearcher({ query: "查一件事", today: FIXED_TODAY }, { ...deps, maxOutputTokens: 2_000, researchOutputTokens: 1_500, quota: { spare: async (plan) => spare(plan), blocked: () => blocked } }).then((result) => ({ result, asked: model.requests }));
  }

  it("AC-8: 再查一步就不够写结论时停下，用已经读到的写；还没读到网页时不拦", async () => {
    const plans: SpendPlan[] = [];
    const { result, asked } = await run((plan) => {
      plans.push(plan);
      return false;
    });
    expect(asked).toHaveLength(1);
    expect(result).toMatchObject({ ok: true, status: "budget_exhausted" });
    expect(result.pages).toHaveLength(1);
    expect(plans[0]?.calls.map((call) => call.outputTokens)).toEqual([1_500, 2_000]);
  });

  it("AC-8: 问得起、但再读一个网页就写不起时，不读，告诉模型用已经读到的", async () => {
    const { result, asked } = await run((plan) => plan.calls.length === 2);
    expect(result).toMatchObject({ ok: true, status: "completed" });
    expect(result.pages).toHaveLength(1);
    expect(JSON.stringify(asked.at(-1)?.messages)).toContain("用已经读到的回答");
  });

  it("AC-8: 看的时候够、占的时候被拦下，也用已经读到的写", async () => {
    const { result } = await run(() => true, [page(1)], true);
    expect(result).toMatchObject({ ok: true, status: "budget_exhausted" });
  });

  it("AC-8: 开始前至少要剩 0.5 元；只是被占着就先等，不写用完", async () => {
    const status = (costRemainingMicros: number, costHeldMicros = 0): UsageStatus => ({ state: "available", globalRemaining: 1, visitorRemaining: 1, backgroundRemaining: 1, costRemainingMicros, costHeldMicros });
    const before = (found: UsageStatus) => createQuotaGate({ status: async () => found, waitMs: 0 }).before();
    expect(CHECK_MIN_COST_MICROS).toBe(500_000);
    expect(await Promise.all([before(status(500_000)), before(status(499_999)), before(status(200_000, 400_000))])).toEqual([null, "trial", null]);
    const gate = createQuotaGate({ status: async () => status(100), planMicros: (plan) => plan.searches * 60 });
    expect([await gate.spare?.({ calls: [], searches: 1 }), await gate.spare?.({ calls: [], searches: 2 })]).toEqual([true, false]);
  });
});

describe("P-61 重启和发布不丢话", () => {
  const slowly = (ms: number): ModelClient => {
    const demo = createDemoModel({ today: () => "2026-12-22" });
    return {
      complete: (asked) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(demo.complete(asked)), ms);
        asked.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(asked.signal.reason as Error);
        });
      }),
    };
  };
  const said = async (db: CloudDb): Promise<string[]> => (await items<{ role: string; text: string }>(db, "messages")).filter((item) => item.role === "lumi").map((item) => item.text);

  it("AC-6: 要停时先等正在答的答完再收起；等不到就写明是重启", async () => {
    for (const [graceMs, waits] of [[5_000, true], [0, false]] as const) {
      const db = memoryDb();
      await withCloud(async ({ visitor }) => {
        const client = visitor();
        await client.join();
        await client.say("帮我盯着大会报名");
      }, { db, model: slowly(300), graceMs: () => graceMs });
      const texts = await said(db);
      expect(texts).toHaveLength(1);
      expect(texts[0] === RESTARTED).toBe(!waits);
    }
  });

  it("AC-6: 旧的还在答时新的打开：等它答完，两边看到的都是那句回答", async () => {
    const db = memoryDb();
    await withCloud(async (old) => {
      const client = old.visitor();
      await client.join();
      await client.say("帮我盯着大会报名");
      await vi.waitFor(async () => expect((await items<Job>(db, "jobs"))[0]?.status).toBe("running"), 3_000);
      await withCloud(async (next) => {
        const body = (await client.at(next.port).get("/chat")).body;
        expect(body).not.toContain(RESTARTED);
        expect(body).toMatch(/action="\/cards\//);
      }, { db, handover: { waitMs: 5_000, pollMs: 20 } });
    }, { db, model: slowly(900) });
    expect(await said(db)).toHaveLength(1);
  });

  it("AC-6: 第一次查到一半断了，下次打开就接着查，不等 09:00；查完只有一条记录", async () => {
    const early = new Date(2026, 11, 22, 7, 0);
    const db = memoryDb(5, 5, () => early);
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const id = (await db.recentVisitors(""))[0] ?? "";
      const watch = makeActiveWatch({ id: "w_guest0000000", query: "开发者大会 报名时间", createdAt: new Date(2026, 11, 22, 6, 50).toISOString() });
      const job = makeRunningCheckJob(watch.id, { startedAt: new Date(2026, 11, 22, 6, 51).toISOString() });
      await db.saveFiles(id, new Map(Object.entries({ watches: [watch], jobs: [job] }).map(([name, list]) => [`data/${name}.json`, JSON.stringify({ version: 1, items: list })])));
      await client.get("/");
      await vi.waitFor(async () => expect((await items<Run>(db, "runs")).map((run) => run.status)).toEqual(["ok"]), 5_000);
    }, { db, now: () => early });
  });
});

describe("P-61 全站停用时说清楚", () => {
  it("AC-10: 日志只有类型和时间，10 分钟最多一行", () => {
    let ms = NOW.getTime();
    const lines: string[] = [];
    const note = createGuardLog({ now: () => new Date(ms), log: (text) => lines.push(text) });
    const guard = { type: "cost_overrun", at: "2026-12-24T00:00:00Z" };
    note(guard);
    ms += 599_999;
    note(guard);
    ms += 1;
    note(guard);
    expect(lines).toEqual(Array(2).fill('{"event":"usage_guard_open","type":"cost_overrun","since":"2026-12-24T00:00:00Z"}'));
  });

  it("AC-10: 说话被拦、答到一半被拦、看板那一行都说暂时停用，不说试用聊完了", async () => {
    const guard = { type: "cost_overrun", at: null };
    expect(quotaPage({ state: "global", guard })).toContain(CLOSED);
    for (const html of [quotaPage({ state: "global", guard }), cloudBar(3, { state: "global", guard }, "saved")]) {
      expect(html).toContain("暂时停用了，我们在处理");
      expect(html).not.toContain("试用聊到这里");
    }
    const db = memoryDb();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("帮我盯着大会报名");
      expect(await client.waitChat(/暂时停用了/)).toContain(CLOSED);
    }, { db: { ...db, reserveUsage: async () => ({ state: "guarded", guard }) }, quota: (found) => found });
  });

  it("AC-4、AC-5: 占钱连不上时对话里说暂时连不上，句数不扣", async () => {
    const db = memoryDb();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("帮我盯着大会报名");
      await client.waitChat(new RegExp(DOWN));
      await client.waitChat(/还能说 5 句/);
    }, { db: { ...db, reserveUsage: async () => { throw new CloudDbError("预留用量", 0); } } });
  });
});
