import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { runChat, type ChatResult } from "../../src/assistant/chat.js";
import { runCheck, type CheckRun } from "../../src/assistant/check.js";
import type { MoneyCostPolicy } from "../../src/billing/cost.js";
import { modelAttemptLog } from "../../src/cloud/attempt-log.js";
import { createBudget } from "../../src/cloud/budget.js";
import { createMemoryDb, type UsageAudit, type UsageFailureAudit } from "../../src/cloud/db.js";
import { createQuotaGate } from "../../src/cloud/quota.js";
import { createLane, createModelRouter, createProviderClient, measureLatency, type ModelAttemptAudit, type Routes } from "../../src/model/index.js";
import type { ChatJobInput } from "../../src/pa/chat.js";
import { parseRules } from "../../src/pa/rules.js";
import { NOW } from "../helpers/cloud-harness.js";

const CODE = "f".repeat(32);
const MIN = 60_000;
const POLICY: MoneyCostPolicy = { id: "test-price", searchMaxMicros: 30_000, models: {
  original: { modelId: "main", cacheTtl: "5m", inputMicrosPerMillion: 13_000_000, outputMicrosPerMillion: 68_000_000, cachedInputMicrosPerMillion: 1_300_000, cacheWriteMicrosPerMillion: 13_000_000 },
  candidate: { modelId: "cheap", cacheTtl: null, inputMicrosPerMillion: 2_000_000, outputMicrosPerMillion: 8_000_000, cachedInputMicrosPerMillion: 40_000, cacheWriteMicrosPerMillion: 2_000_000 },
} };
/** 假网络里每份回答都报 1,000 输入、100 输出 */
const PAID = { cheap: 1_000 * 2 + 100 * 8, main: 1_000 * 13 + 100 * 68 };
const ROUTES: Record<"cheap" | "main", Routes> = {
  cheap: { chat: "candidate", research: "candidate", recheck: "candidate" },
  main: { chat: "original", research: "original", recheck: "original" },
};
type Reply = string | { status: number; type?: string } | "offline" | "hang";

const say = (reply: string, extra: object = {}): string => JSON.stringify({ reply, intent: "answer", card: null, ...extra });
const GOOD = say("我在。");
const FROM_MAIN = say("主模型答的。");
const WATCH = (goalId: string | null): string => say("我帮你盯着。", { autoWatch: { query: "春季花展", reason: "和待办有关", todoId: null, goalId, category: "other" } });
const INPUT: ChatJobInput = {
  jobId: "j_aaaaaaaaaaaa", today: "2026-12-24", weekday: "周四", text: "蛋糕取好了", aboutYou: "", memory: [{ line: 2, text: "周末不排事" }], history: [],
  goals: [{ id: "g_real", title: "办好生日会", deadline: null, context: [{ id: "x_real", label: "人数", text: "十个人" }] }],
  todos: [{ id: "t_real", title: "取蛋糕", date: null, time: null, goalId: null }], watches: [{ id: "w_real", query: "春季花展", todoId: null, goalId: null }], entry: null,
};

/** 真的预算、真的供应商客户端、真的对话流程，只有网络是假的 */
async function setup(first: "cheap" | "main", replies: Partial<Record<"cheap" | "main", Reply>>, moneyLeft = 100_000_000) {
  const state: Record<"cheap" | "main", Reply> = { cheap: GOOD, main: FROM_MAIN, ...replies };
  const asked: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const attempts: ModelAttemptAudit[] = [];
  const pauses: string[] = [];
  const settled: UsageAudit[] = [];
  const released: (UsageFailureAudit | undefined)[] = [];
  const db = createMemoryDb([{ code: CODE, maxVisitors: 1, messagesPerVisitor: 50 }]);
  const id = (await db.joinInvite({ code: CODE, tokenHash: "t", recoveryHash: "r", claimHash: "c" })) ?? "";
  const budget = createBudget({
    db: {
      ...db,
      async reserveUsage(input) {
        return (input.reservedCostMicros ?? 0) > moneyLeft ? { state: "cost" } : db.reserveUsage(input);
      },
      async settleUsage(reservation, audit) {
        settled.push(audit);
        await db.settleUsage(reservation, audit);
      },
      async releaseUsage(reservation, code, audit) {
        released.push(audit);
        await db.releaseUsage(reservation, code, audit);
      },
    },
    dailyTokens: 10_000_000, modelMaxOutputTokens: 4_096, moneyCostPolicy: POLICY, now: () => new Date(),
  });
  const fetchImpl: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { model: "cheap" | "main" };
    asked.push(body.model);
    bodies.push(body);
    const reply = state[body.model];
    if (reply === "offline") throw new Error("reset");
    if (reply === "hang") return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error)));
    if (typeof reply !== "string") return Response.json({ error: { type: reply.type ?? "x", message: "secret-body" } }, { status: reply.status });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: reply } }], usage: { prompt_tokens: 1_000, completion_tokens: 100 } });
  };
  const now = (): Date => new Date();
  const log = (text: string): void => void pauses.push(text);
  const client = (provider: "kimi" | "deepseek", model: string): ModelClient => measureLatency(createProviderClient({
    provider, baseUrl: "https://model.example.com/v1", apiKey: "k", model, fetchImpl, ...(provider === "kimi" ? { cache: { ttl: "5m" as const } } : { reasoning: "off" as const, json: true }),
  }), () => Date.now());
  const router = createModelRouter({
    original: budget.wrapModelAttempt(id, "interactive", "original", client("kimi", "main"), { modelId: "main", cacheTtl: "5m", hasFallback: true }),
    originalLane: createLane({ now, log, pauseMs: MIN, event: "main_model_paused" }),
    candidate: { client: budget.wrapModelAttempt(id, "interactive", "candidate", client("deepseek", "cheap"), { modelId: "cheap", hasFallback: true, draft: true }), lane: createLane({ now, log, event: "candidate_model_paused" }) },
    routes: ROUTES[first],
    onAttempt: (attempt) => attempts.push(attempt),
  });
  const rules = parseRules(null).rules;
  let count = 0;
  return {
    state, asked, bodies, attempts, pauses, settled, released, router,
    /** 每笔：谁、多少钱、怎么算的 */
    bills: () => settled.map((audit) => [audit.provider, audit.actualCostMicros, audit.basis]),
    switches: () => attempts.map((attempt) => attempt.route?.switched ?? null),
    async chat(input: Partial<ChatJobInput> = {}, signal?: AbortSignal): Promise<ChatResult> {
      count += 1;
      const key = `chat:${String(count)}`;
      await db.reserveMessage(id, key, "2027-01-01T00:00:00Z");
      const done = runChat({ ...INPUT, ...input, auditTaskId: key }, {
        model: router.forTask("complex_reasoning"), rules, trace: () => {}, now, maxOutputTokens: 2_000, signal,
        quota: createQuotaGate({ status: () => budget.status(id, "interactive") }),
      }).finally(() => db.releaseMessage(id, key));
      await vi.runAllTimersAsync();
      return done;
    },
    async check(): Promise<CheckRun> {
      const done = runCheck({ jobId: "j_bbbbbbbbbbbb", query: "春季花展开幕日期", today: "2026-12-24", target: null }, {
        model: router.forTask("research"), writerModel: router.forTask("final_writing"), rules, trace: () => {}, now, lean: true, maxOutputTokens: 2_000,
        search: { search: async () => [{ title: "春季花展官网", url: "https://flowers.example.com/a", snippet: "花展 2027-03-01" }] },
        fetchImpl: async () => new Response("<html><body><p>春季花展官方公告：花展开幕日期是 2027-03-01，地点在植物园。</p><p>门票在官网预约，每天限一千人，请提前安排时间。</p></body></html>", { headers: { "content-type": "text/html" } }),
        resolveHost: async () => ["93.184.216.34"],
      });
      await vi.runAllTimersAsync();
      return done;
    },
    used: async () => (await db.findVisitor("t"))?.messagesUsed,
  };
}

const replyOf = (result: ChatResult): string => (result.ok ? result.output.reply : `没答成 ${result.down === true ? "down" : result.blocked ?? result.error}`);

describe("P-76 先问便宜的，不行就换主模型", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("AC-3: 便宜的答好了就只问一次，按它的价钱记，算一句话", async () => {
    const world = await setup("cheap", {});
    expect(replyOf(await world.chat())).toBe("我在。");
    expect(world.asked).toEqual(["cheap"]);
    expect(world.bills()).toEqual([["candidate", PAID.cheap, "provider_usage"]]);
    expect(await world.used()).toBe(1);
  });

  it.each([
    ["不是 JSON", "好的", "format"],
    ["JSON 模式写不成时的一串空格", "   ", "format"],
    ["字段不对", JSON.stringify({ reply: "好" }), "format"],
    ["目标编号不存在", WATCH("g_fake"), "unknown_id"],
    ["待办编号不存在", say("好。", { intent: "done", acts: [{ do: "done", name: "取蛋糕", ids: ["t_fake"] }] }), "unknown_id"],
    ["停追踪却填了待办的编号", say("好。", { intent: "stop", acts: [{ do: "stop", name: "花展", ids: ["t_real"] }] }), "unknown_id"],
    ["要忘的那一行不存在", say("好。", { intent: "forget", forget: { lines: [9], contextIds: [] } }), "unknown_id"],
    ["说做了却没有要求任何动作", say("已完成：取蛋糕。"), "claim_without_action"],
    ["用户说的是蛋糕，停的却是花展（P-77）", say("好。", { intent: "stop", acts: [{ do: "stop", name: "花展", ids: ["w_real"] }] }), "name_mismatch"],
  ])("AC-3: %s：同一句里换主模型重答，两笔各按各的价钱，只算一句话", async (_name, bad, reason) => {
    const world = await setup("cheap", { cheap: bad });
    expect(replyOf(await world.chat())).toBe("主模型答的。");
    expect(world.asked).toEqual(["cheap", "main"]);
    expect(world.bills()).toEqual([["candidate", PAID.cheap, "provider_usage"], ["original", PAID.main, "provider_usage"]]);
    expect(world.switches()).toEqual([null, { from: "candidate", reason }]);
    expect(await world.used()).toBe(1);
    // 原来的问题完整发过去，不带写坏的那份
    expect(world.bodies[1]?.messages).toEqual(world.bodies[0]?.messages);
  });

  it.each([
    ["编号都在", WATCH("g_real"), {}],
    ["从那一条点进来、不在列表里", say("好。", { intent: "done", acts: [{ do: "done", name: "买花", ids: ["t_entry"] }] }), { entry: { label: "待办", text: "编号 t_entry「买花」所属目标「无」", untrusted: false } }],
    ["前面刚记下，又说一遍", say("已记下。"), { history: [{ role: "lumi" as const, text: "确认后我就记下。(卡片:待办「取蛋糕」已确认)" }] }],
    ["没说自己做了什么", say("提醒只出现在页面上。"), {}],
  ])("AC-3: 不冤枉：%s，不升级", async (_name, text, input) => {
    const world = await setup("cheap", { cheap: text });
    expect((await world.chat(input)).ok).toBe(true);
    expect(world.asked).toEqual(["cheap"]);
  });

  it.each([
    ["限流", { status: 429 }, "rate_limited", 0], ["太忙", { status: 503 }, "rate_limited", 0], ["欠费", { status: 402 }, "error", 0], ["密钥不对", { status: 401 }, "error", 0],
    ["参数不对", { status: 400 }, "error", 0], ["出错", { status: 500 }, "error", 0], ["断线", "offline", "offline", 0], ["20 秒没答完", "hang", "timeout", 20_000],
  ] as [string, Reply, string, number][])("AC-3: 便宜的%s：马上换主模型，不等着重试", async (_name, reply, reason, waited) => {
    const world = await setup("cheap", { cheap: reply });
    const started = Date.now();
    let ended = 0;
    const done = world.router.forTask("complex_reasoning").complete({ system: "", messages: [], tools: [], signal: new AbortController().signal }).then((response) => {
      ended = Date.now();
      return response;
    });
    await vi.runAllTimersAsync();
    await done;
    expect(ended - started).toBe(waited);
    expect(world.asked).toEqual(["cheap", "main"]);
    expect(world.switches()).toEqual([null, { from: "candidate", reason }]);
    // 明确回了错误的退还；断线、超时按估算记（P-61）
    const unsure = reason === "offline" || reason === "timeout";
    expect(world.released).toHaveLength(unsure ? 0 : 1);
    expect(world.settled.map((audit) => [audit.provider, audit.basis])).toEqual([...(unsure ? [["candidate", "estimated_failure_usage"]] : []), ["original", "provider_usage"]]);
  });

  it("AC-3: 结论里的来源编号对不上：换主模型重写；主模型也对不上就作废，不再来回换", async () => {
    const wrote = (id: string): string => JSON.stringify({ answer: { outcome: "relevant", timeChange: null, body: `花展 3 月 1 日开幕[${id}]` }, enough: true, nextQuery: null });
    const world = await setup("cheap", { cheap: wrote("s7"), main: wrote("s1") });
    expect(await world.check()).toMatchObject({ ok: true, output: { body: "花展 3 月 1 日开幕[s1]" } });
    expect(world.asked).toEqual(["cheap", "main"]);
    expect(world.switches()).toEqual([null, { from: "candidate", reason: "source_mismatch" }]);
    expect(world.attempts[1]?.route?.kind).toBe("research");

    const both = await setup("cheap", { cheap: wrote("s7"), main: wrote("s8") });
    expect((await both.check()).ok).toBe(false);
    expect(both.asked).toEqual(["cheap", "main"]);
  });

  it("AC-3: 主模型的格式也不对：照旧让主模型改一次，不再回去问便宜的", async () => {
    const world = await setup("cheap", { cheap: "坏", main: "也坏" });
    expect((await world.chat()).ok).toBe(false);
    expect(world.asked).toEqual(["cheap", "main", "main"]);
    expect(world.switches()).toEqual([null, { from: "candidate", reason: "format" }, null]);
  });

  it.each([["便宜的断线", "offline"], ["便宜的答坏了", "坏"]] as [string, Reply][])("AC-4: %s、主模型也连不上：说没接住，不算一句话", async (_name, cheap) => {
    const world = await setup("cheap", { cheap, main: { status: 500 } });
    expect(replyOf(await world.chat())).toBe("没答成 down");
    expect(world.asked).toEqual(["cheap", "main"]);
    expect(await world.used()).toBe(0);
  });

  it("AC-6: 升级那次钱不够：不发出去，说额度不够；便宜的那次照记，不算一句话", async () => {
    const world = await setup("cheap", { cheap: "坏" }, 100_000);
    expect(await world.chat()).toMatchObject({ ok: false, blocked: "trial" });
    expect(world.asked).toEqual(["cheap"]);
    expect(world.bills()).toEqual([["candidate", PAID.cheap, "provider_usage"]]);
    expect(await world.used()).toBe(0);
  });

  it("AC-6: 连便宜的都不够：一次也不问", async () => {
    const world = await setup("cheap", {}, 1_000);
    expect(await world.chat()).toMatchObject({ ok: false, blocked: "trial" });
    expect(world.asked).toEqual([]);
  });

  it.each(["cheap", "main"] as const)("AC-3: 先问%s，用户中途停下：不换另一家，也不算它坏了", async (first) => {
    const world = await setup(first, { cheap: "hang", main: "hang" });
    for (let count = 0; count < 3; count += 1) {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 1_000);
      expect((await world.chat({}, controller.signal)).ok).toBe(false);
    }
    expect(world.asked).toEqual([first, first, first]);
    expect(world.pauses).toEqual([]);
  });

  it("AC-5: 连着两次连不上就停 10 分钟，直接问主模型；到点只放一个去试，好了就恢复。答得不好不算", async () => {
    const world = await setup("cheap", { cheap: "坏" });
    for (let count = 0; count < 3; count += 1) await world.chat();
    expect(world.pauses).toEqual([]);
    world.state.cheap = { status: 500 };
    world.asked.length = 0;
    for (let count = 0; count < 3; count += 1) expect(replyOf(await world.chat())).toBe("主模型答的。");
    expect(world.asked).toEqual(["cheap", "main", "cheap", "main", "main"]);
    expect(world.pauses).toEqual(['{"event":"candidate_model_paused","minutes":10,"reason":"500 x"}']);
    // 停着的时候不是升级
    expect(world.attempts.at(-1)?.route).toEqual({ kind: "chat", first: "candidate" });
    vi.setSystemTime(Date.now() + 10 * MIN);
    world.state.cheap = GOOD;
    expect(replyOf(await world.chat())).toBe("我在。");
  });
});

describe("P-76 主模型不回应也换一家", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([["25 秒没答完", "hang", "timeout"], ["断线", "offline", "offline"], ["太忙", { status: 503 }, "rate_limited"], ["出错", { status: 500 }, "error"]] as [string, Reply, string][])(
    "AC-4: 主模型%s：换备用的答，只算一句话", async (_name, main, reason) => {
      const world = await setup("main", { main });
      expect(replyOf(await world.chat())).toBe("我在。");
      expect(world.asked).toEqual(["main", "cheap"]);
      expect(world.switches()).toEqual([null, { from: "original", reason }]);
      expect(world.bills().at(-1)).toEqual(["candidate", PAID.cheap, "provider_usage"]);
      expect(await world.used()).toBe(1);
    });

  it("AC-4: 主模型答了但格式不对、或者说 400：照旧，不换备用的", async () => {
    const bad = await setup("main", { main: "坏" });
    await bad.chat();
    expect(bad.asked).toEqual(["main", "main"]);
    const refused = await setup("main", { main: { status: 400 } });
    await refused.chat();
    expect(refused.asked).toEqual(["main"]);
  });

  it.each([["也断线", "offline"], ["答坏了", "坏"]] as [string, Reply][])("AC-4: 备用的%s：说没接住，不算一句话", async (_name, cheap) => {
    const world = await setup("main", { main: "hang", cheap });
    expect(replyOf(await world.chat())).toBe("没答成 down");
    expect(world.asked).toEqual(["main", "cheap"]);
    expect(await world.used()).toBe(0);
  });

  it("AC-4: 两边都一直不回：一句话总共 90 秒封顶", async () => {
    const world = await setup("main", { main: "hang", cheap: "hang" });
    const started = Date.now();
    let ended = 0;
    const done = world.chat().then((result) => {
      ended = Date.now();
      return result;
    });
    expect(replyOf(await done)).toBe("没答成 down");
    expect(ended - started).toBeLessThanOrEqual(90_000);
    expect(world.asked).toEqual(["main", "cheap"]);
  });

  it("AC-4: 主模型连着坏、停着的时候，直接由备用的答，不再等 25 秒", async () => {
    const world = await setup("main", { main: { status: 500 } });
    for (let count = 0; count < 3; count += 1) expect(replyOf(await world.chat())).toBe("我在。");
    expect(world.asked).toEqual(["main", "cheap", "main", "cheap", "cheap"]);
    expect(world.switches().at(-1)).toEqual({ from: "original", reason: "paused" });
  });
});

describe("P-76 看得出每一次是谁答的", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("AC-9: 日志写明哪一类、先问谁、是不是升级、为什么；没有正文", async () => {
    const world = await setup("cheap", { cheap: "坏" });
    await world.chat({ text: "secret-words" });
    const lines = world.attempts.map((attempt) => modelAttemptLog(attempt, { modelId: "m", cacheTtl: null, pricingPolicy: null }));
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      expect.objectContaining({ provider: "candidate", route: "chat", route_first: "candidate", escalated: false, escalation_reason: null, backup_reason: null }),
      expect.objectContaining({ provider: "original", route: "chat", route_first: "candidate", escalated: true, escalation_reason: "format", backup_reason: null }),
    ]);
    expect(lines.join("")).not.toMatch(/secret/);
    const other = await setup("main", { main: "offline" });
    await other.chat();
    expect(JSON.parse(modelAttemptLog(other.attempts[1] as ModelAttemptAudit, { modelId: "m", cacheTtl: null, pricingPolicy: null }))).toMatchObject({ escalated: false, escalation_reason: null, backup_reason: "offline" });
  });

  it("AC-9: 用量记录里也有，和访客、日期在同一行；被拒绝、退还的那次也写", async () => {
    const world = await setup("cheap", { cheap: { status: 429 } });
    await world.chat();
    expect(world.released[0]).toMatchObject({ provider: "candidate", route: "chat" });
    expect(world.released[0]).not.toHaveProperty("switchedFrom");
    expect(world.settled[0]).toMatchObject({ provider: "original", route: "chat", switchedFrom: "candidate", switchReason: "rate_limited" });
  });
});

describe("P-76 上限照旧", () => {
  it("P-60 AC-5: 「够不够再说一句」还是按 16 KB 的请求和主模型的单价估：0.385 元", async () => {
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
