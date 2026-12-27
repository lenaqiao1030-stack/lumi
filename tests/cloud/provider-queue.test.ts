import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAgent, type ModelClient } from "../../src/agent/index.js";
import { createTimeLimit, timedBy } from "../../src/agent/time-limit.js";
import { isCallNotSent, isCallRejected } from "../../src/billing/call-boundary.js";
import { createProviderQueue, type ProviderQueue, type ProviderQueueOptions } from "../../src/cloud/provider-queue.js";
import { isModelBusy } from "../../src/model/busy.js";
import { createLane, createModelRouter, createProviderClient, latencyOf, measureLatency } from "../../src/model/index.js";
import { createKimiSearchProvider } from "../../src/tools/index.js";
import { createDemoModel } from "../../src/demo/model.js";
import { localDate } from "../../src/pa/clock.js";
import { NOW, pendingCard, withCloud } from "../helpers/cloud-harness.js";

type Reply = { status: number; type?: string; headers?: Record<string, string> };
const MIN = 60_000;

/** 假供应商：每次答 answerMs 毫秒，记下发到它那里的先后和时间 */
function setup(options: Partial<ProviderQueueOptions> = {}, answerMs = 1_000) {
  const lines: string[] = [];
  const queue = createProviderQueue({ concurrency: 10, rpm: 1_000, searchQps: 1_000, log: (text) => lines.push(text), ...options });
  const sent: { name: string; at: number }[] = [];
  const replies: Reply[] = [];
  const state = { now: 0, peak: 0 };
  const start = Date.now();
  const impl: typeof fetch = async (input) => {
    state.now += 1;
    state.peak = Math.max(state.peak, state.now);
    sent.push({ name: String(input), at: Date.now() - start });
    await new Promise((resolve) => setTimeout(resolve, answerMs));
    state.now -= 1;
    const reply = replies.shift();
    return reply === undefined ? new Response("ok") : Response.json({ error: { type: reply.type } }, { status: reply.status, headers: reply.headers });
  };
  const model = queue.fetch("model", impl);
  const chat = (name: string, visitor = queue.visitor()) => visitor.chat(async () => (await model(name)).text());
  const work = (name: string, first: boolean, calls = 1, visitor = queue.visitor()) =>
    visitor.work({ targetId: name, first, signal: new AbortController().signal }, async () => {
      for (let count = 0; count < calls; count += 1) await model(name);
    });
  return { queue, lines, sent, replies, state, impl, model, chat, work, names: () => sent.map((item) => item.name) };
}

const many = <T>(count: number, make: (index: number) => T): T[] => Array.from({ length: count }, (_, index) => make(index));

describe("P-62 人多时自己排队", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("AC-1: 同时最多几个，做完一个才放下一个", async () => {
    const { chat, state, sent } = setup({ concurrency: 3 });
    const all = Promise.all(many(7, (index) => chat(String(index))));
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toHaveLength(3);
    await vi.runAllTimersAsync();
    expect(await all).toHaveLength(7);
    expect(state.peak).toBe(3);
  });

  it("AC-1: 任何一分钟里都不超过每分钟的次数", async () => {
    const { chat, sent } = setup({ rpm: 5 }, 10);
    const all = Promise.all(many(12, (index) => chat(String(index)).catch(() => "")));
    await vi.runAllTimersAsync();
    await all;
    for (const { at } of sent) expect(sent.filter((item) => item.at > at - MIN && item.at <= at).length).toBeLessThanOrEqual(5);
  });

  it("AC-1: 搜索单独算每秒几次，不占模型的名额", async () => {
    const { queue, impl, chat, sent } = setup({ concurrency: 1, searchQps: 3 }, 10);
    const search = queue.fetch("search", impl);
    const all = Promise.all([...many(7, () => search("search")), chat("chat")]);
    await vi.runAllTimersAsync();
    await all;
    const searches = sent.filter((item) => item.name === "search");
    expect(searches).toHaveLength(7);
    for (const { at } of searches) expect(searches.filter((item) => item.at > at - 1_000 && item.at <= at).length).toBeLessThanOrEqual(3);
    expect(sent.find((item) => item.name === "chat")?.at).toBe(0);
  });

  it("AC-2: 对话最先，刚点的其次，每天的最后；同一级先来先走", async () => {
    const { chat, work, names } = setup({ concurrency: 2 });
    const daily = work("daily", false);
    await vi.advanceTimersByTimeAsync(1);
    const all = Promise.all([daily, work("daily2", false), work("asked", true), chat("chat"), chat("chat2")]);
    await vi.runAllTimersAsync();
    await all;
    expect(names()).toEqual(["daily", "chat", "chat2", "asked", "daily2"]);
  });

  it("AC-2: 后台的占不满：同时几个和每分钟几次都给对话留着", async () => {
    const { chat, work, sent, state } = setup({ concurrency: 10, rpm: 20 }, 5_000);
    const jobs = many(30, (index) => work(`asked${String(index)}`, true, 3));
    void Promise.all(jobs);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(state.peak).toBe(8);
    expect(sent).toHaveLength(16);
    const from = sent.length;
    void chat("chat");
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.slice(from).map((item) => item.name)).toEqual(["chat"]);
    await vi.runAllTimersAsync();
    await Promise.all(jobs);
  });

  it("AC-2: 每天的最多占一半；先开始的几件先做完，不是一起做到一半", async () => {
    const { work, state, names } = setup({ concurrency: 4 });
    const all = Promise.all(many(6, (index) => work(String(index), false, 2)));
    await vi.runAllTimersAsync();
    await all;
    expect(state.peak).toBe(2);
    expect(names().slice(0, 4).sort()).toEqual(["0", "0", "1", "1"]);
  });

  it("AC-3: 对话一共排 75 秒，排不上才算忙，一次也没发", async () => {
    const { chat, lines, sent, state } = setup({ concurrency: 1 }, 100_000);
    const first = chat("first");
    const second = chat("second").then(() => null, (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(74_900);
    expect(lines).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    const error = await second;
    expect(isModelBusy(error)).toBe(true);
    expect(isCallNotSent(error) && !isCallRejected(error)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toEqual({ event: "provider_queue_full", kind: "model", rank: 0, waited_ms: 75_000, refused: false });
    await vi.runAllTimersAsync();
    await first;
    expect(state.now).toBe(0);
  });

  it("AC-3: 排队的时间不算进时限，也不算进用时；排到以后照常计时", async () => {
    const { queue, impl, chat } = setup({ concurrency: 1 }, 20_000);
    const client = measureLatency({ complete: async () => { await queue.fetch("model", impl)("x"); return { text: "", toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } }; } } as unknown as ModelClient, () => Date.now());
    const answer = (ms: number): Promise<number | undefined | "late"> => {
      const limit = createTimeLimit(ms, (abort) => abort(new Error("late")));
      const request = { signal: limit.signal } as Parameters<ModelClient["complete"]>[0];
      return queue.visitor().chat(() => timedBy(limit, () => Promise.race([
        client.complete(request).then(latencyOf),
        new Promise<"late">((resolve) => limit.signal.addEventListener("abort", () => resolve("late"))),
      ])));
    };
    const all = Promise.all([chat("a"), chat("b"), answer(25_000), answer(15_000)]);
    await vi.runAllTimersAsync();
    expect((await all).slice(2)).toEqual([20_000, "late"]);
  });

  it("AC-3: 查资料的总时限也不算排队的时间", async () => {
    const { queue, chat, model } = setup({ concurrency: 1 }, 20_000);
    const client = { async complete() { await model("agent"); return { text: "结论", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } }; } } as unknown as ModelClient;
    const blocked = Promise.all([chat("a"), chat("b")]);
    const run = queue.visitor().chat(() => runAgent({ model: client, system: "", tools: [], input: "查", maxTurns: 2, limits: { maxDurationMs: 30_000 } }));
    await vi.runAllTimersAsync();
    await blocked;
    expect((await run).status).toBe("completed");
  });

  it("AC-3: 排了 5 秒以上才说前面有几位；没在排就不说", async () => {
    const { queue, chat } = setup({ concurrency: 1 }, 20_000);
    const me = queue.visitor();
    const others = [chat("a"), chat("b"), chat("c")];
    const mine = chat("me", me);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(me.chatAhead()).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(me.chatAhead()).toBe(2);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(me.chatAhead()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(me.chatAhead()).toBeNull();
    await vi.runAllTimersAsync();
    await Promise.all([...others, mine]);
  });

  it("AC-3: 排队时取消就走，后面的接着排", async () => {
    const { queue, model, chat, names } = setup({ concurrency: 1 });
    const stop = new AbortController();
    const first = chat("first");
    const gone = queue.visitor().chat(() => model("gone", { signal: stop.signal })).then(() => null, (error: unknown) => error);
    const last = chat("last");
    stop.abort(new DOMException("不要了", "AbortError"));
    const error = await gone;
    expect(isCallNotSent(error)).toBe(true);
    expect(error).not.toBe(stop.signal.reason);
    await vi.runAllTimersAsync();
    await Promise.all([first, last]);
    expect(names()).toEqual(["first", "last"]);
  });

  it.each([
    [{ "retry-after": "7" }, 7_000],
    [undefined, 10_000],
  ])("AC-4: 对方嫌太快（%j）就等 %i 毫秒再排，全站一起停，用户不用重说", async (headers, wait) => {
    const { chat, replies, sent, lines } = setup({ rpm: 100 }, 100);
    replies.push({ status: 429, type: "rate_limit_reached_error", headers });
    const first = chat("first");
    await vi.advanceTimersByTimeAsync(200);
    const second = chat("second");
    await vi.runAllTimersAsync();
    expect(await first).toBe("ok");
    expect(await second).toBe("ok");
    // 到点先放一个去试，过了再放别的
    expect(sent.map((item) => [item.name, item.at])).toEqual([["first", 0], ["first", 100 + wait], ["second", 200 + wait]]);
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([{ event: "provider_rate_limited", kind: "model", wait_ms: wait }]);
  });

  it("早报只排队和记录 429 背压，不在同一次调用内自动重发；普通调用仍重发", async () => {
    const { queue, impl, replies, sent } = setup({}, 10);
    replies.push({ status: 429, type: "rate_limit_reached_error", headers: { "retry-after": "0" } });
    const once = queue.fetch("model", impl, { retryRateLimited: false });
    const stopped = once("briefing");
    await vi.runAllTimersAsync();
    expect((await stopped).status).toBe(429);
    expect(sent.map((item) => item.name)).toEqual(["briefing"]);

    replies.push({ status: 429, type: "rate_limit_reached_error", headers: { "retry-after": "0" } });
    const ordinary = queue.fetch("model", impl)("ordinary");
    await vi.runAllTimersAsync();
    expect((await ordinary).status).toBe(200);
    expect(sent.map((item) => item.name)).toEqual(["briefing", "ordinary", "ordinary"]);
  });

  it("AC-4: 一直嫌太快，对话等满 75 秒才说没排上；不记账", async () => {
    const { chat, replies } = setup({}, 100);
    replies.push(...many(50, () => ({ status: 429, type: "rate_limit_reached_error" })));
    const failed = chat("me").then(() => null, (error: unknown) => error);
    await vi.runAllTimersAsync();
    const error = await failed;
    expect(isModelBusy(error) && isCallRejected(error)).toBe(true);
  });

  it("AC-4: 欠费、对方太忙和 500 不在这里等，原样交给外面；搜索的 429 会等", async () => {
    const { model, queue, impl, replies, sent } = setup({}, 10);
    replies.push({ status: 429, type: "exceeded_current_quota_error" }, { status: 429, type: "engine_overloaded_error" }, { status: 500 }, { status: 429 });
    const search = queue.fetch("search", impl);
    const all = Promise.all([model("a"), model("b"), model("c")]);
    await vi.runAllTimersAsync();
    expect((await all).map((response) => response.status)).toEqual([429, 429, 500]);
    const found = search("s");
    await vi.runAllTimersAsync();
    expect((await found).status).toBe(200);
    expect(sent).toHaveLength(5);
  });

  it("AC-4: 主模型被嫌太快就按它说的等，等的时间不算进时限，不换备用模型；说自己太忙就换", async () => {
    const { queue, replies } = setup({}, 100);
    const asked: string[] = [];
    const lines: string[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      asked.push(model);
      const reply = model === "main" ? replies.shift() : undefined;
      if (reply !== undefined) return Response.json({ error: { type: reply.type } }, { status: reply.status, headers: reply.headers });
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: model } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    };
    const client = (model: string, impl: typeof fetch) => createProviderClient({ provider: "kimi", baseUrl: "https://model.example.com/v1", apiKey: "k", model, fetchImpl: impl });
    const lane = createLane({ now: () => new Date(), log: (text) => lines.push(text), event: "candidate_model_paused" });
    const chat = createModelRouter({ original: client("main", queue.fetch("model", fetchImpl)), candidate: { client: client("backup", fetchImpl), lane } }).forTask("complex_reasoning");
    const say = async (): Promise<string> => {
      const done = queue.visitor().chat(() => chat.complete({ system: "", messages: [], tools: [], signal: new AbortController().signal }));
      await vi.runAllTimersAsync();
      return (await done).text;
    };
    // 等 40 秒再排，比主模型的 25 秒时限还长
    replies.push({ status: 429, type: "rate_limit_reached_error", headers: { "retry-after": "40" } }, { status: 429, type: "rate_limit_reached_error", headers: { "retry-after": "1" } });
    expect(await say()).toBe("main");
    expect(asked).toEqual(["main", "main", "main"]);
    replies.push({ status: 429, type: "engine_overloaded_error" });
    expect(await say()).toBe("backup");
    expect(lines).toEqual([]);
  });

  it("AC-3: 客户端照原样交出「没排上」，不当成断线", async () => {
    const { queue, impl, model } = setup({ concurrency: 1, chatWaitMs: 50, searchQps: 1 }, 1_000);
    void model("hold").catch(() => {});
    const search = createKimiSearchProvider({ baseUrl: "https://search.example.com/v1", apiKey: "k", fetchImpl: queue.fetch("search", impl) });
    void queue.fetch("search", impl)("hold");
    const signal = new AbortController().signal;
    const client = createProviderClient({ provider: "kimi", baseUrl: "https://model.example.com/v1", apiKey: "k", model: "m", fetchImpl: model });
    const all = Promise.all([
      queue.visitor().chat(() => client.complete({ system: "", messages: [], tools: [], signal })).catch((error: unknown) => error),
      queue.visitor().chat(() => search.search("词", { maxResults: 1, signal })).catch((error: unknown) => error),
    ]);
    await vi.runAllTimersAsync();
    for (const error of await all) expect(isModelBusy(error) && isCallNotSent(error)).toBe(true);
  });
});

describe("P-62 页面上怎么说", () => {
  /** 把名额占住，直到 free() */
  function crowd(options: Partial<ProviderQueueOptions> = {}): { queue: ProviderQueue; fetch: typeof fetch; free: () => void } {
    const queue = createProviderQueue({ concurrency: 1, rpm: 1_000, searchQps: 100, log: () => {}, tellAfterMs: 0, ...options });
    let free = (): void => {};
    const held = new Promise<void>((resolve) => {
      free = resolve;
    });
    const gated = queue.fetch("model", async () => {
      await held;
      return new Response("ok");
    });
    return { queue, fetch: gated, free };
  }

  it("AC-3: 等的时候写清前面还有几位；排满了才说没排上，不扣句数", async () => {
    const { queue, fetch: gated, free } = crowd({ chatWaitMs: 400 });
    const demo = createDemoModel({ today: () => localDate(NOW) });
    const send = queue.fetch("model", async () => new Response("ok"));
    const model: ModelClient = { ...demo, complete: async (request) => { await send("chat", { signal: request.signal }); return demo.complete(request); } };
    const others = [queue.visitor().chat(() => gated("a")), queue.visitor().chat(() => gated("b")).catch(() => null)];
    await withCloud(async ({ visitor }) => {
      const me = visitor();
      await me.join();
      await me.say("你好");
      expect(await me.waitChat(/现在人有点多/)).toContain("现在人有点多，前面还有 1 位…");
      const page = await me.waitChat(/我没排上/);
      expect(page).not.toContain("前面还有");
      expect((await me.get("/")).body).toContain("还能说 5 句");
      free();
      await Promise.all(others);
      await me.say("你好");
      expect(await me.waitChat(/name="text"/)).not.toContain("前面还有");
    }, { model, turns: queue.visitor() });
  });

  it("AC-5: 第一次追踪在排队时写「排队中，排到就开始查」，排到了就查成", async () => {
    const { queue, free } = crowd();
    // 别人的一件检查占着开始的名额
    let done = (): void => {};
    const other = queue.visitor().work({ targetId: "w_other", first: true, signal: new AbortController().signal }, () => new Promise<void>((resolve) => {
      done = resolve;
    }));
    await withCloud(async ({ visitor }) => {
      const me = visitor();
      await me.join();
      await me.say("下周四下午两点去报名 AI 开发者大会");
      const card = await me.waitChat(/\/confirm"/);
      const form = card.slice(card.indexOf(pendingCard(card)));
      await me.post(pendingCard(card), { csrf: /name="csrf" value="([^"]*)"/.exec(form)?.[1] ?? "", nonce: /name="nonce" value="([^"]*)"/.exec(form)?.[1] ?? "" });
      const waiting = await me.waitChat(/排队中/);
      expect(waiting).toContain("排队中，排到就开始查。");
      const list = (await me.get("/watches")).body;
      expect(list).toContain("排队中，排到就开始查。");
      expect(list).not.toContain("没查成");
      expect((await me.get("/")).body).toContain("排队中，排到就开始查。");
      done();
      await other;
      const after = await me.waitChat(/step-done/);
      expect(after).not.toContain("排队中");
      expect((await me.get("/watches")).body).not.toMatch(/没查成|排队中/);
    }, { turns: queue.visitor() });
    free();
  });
});

describe("P-64 被挡过以后更快放行", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("AC-6: 先放一个去试，发出去 3 秒没被挡就放别人，不用等它整个答完", async () => {
    const { chat, sent, replies } = setup({}, 20_000);
    replies.push({ status: 429, type: "rate_limit_reached_error", headers: { "retry-after": "2" } });
    const all = Promise.all(many(4, (index) => chat(String(index)).catch(() => "")));
    // 四个一起出去；第一个回来说太快，等 2 秒
    await vi.advanceTimersByTimeAsync(20_000);
    const more = Promise.all(many(3, (index) => chat(`后来${String(index)}`).catch(() => "")));
    await vi.advanceTimersByTimeAsync(2_100);
    expect(sent.slice(4)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_800);
    expect(sent.slice(4)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.slice(4)).toHaveLength(4);
    await vi.runAllTimersAsync();
    await Promise.all([all, more]);
  });

  it("AC-6: 试的那个后来还是被挡，就再停一次，再放一个去试", async () => {
    const { chat, sent, replies } = setup({}, 5_000);
    const limited = { status: 429, type: "rate_limit_reached_error", headers: { "retry-after": "2" } };
    replies.push(limited, limited);
    const all = Promise.all(many(3, (index) => chat(String(index)).catch(() => "")));
    await vi.runAllTimersAsync();
    await all;
    const again = sent.slice(3).map((item) => item.at);
    expect(again.length).toBeGreaterThanOrEqual(2);
    expect((again[1] ?? 0) - (again[0] ?? 0)).toBeGreaterThanOrEqual(3_000);
    const after = chat("之后");
    await vi.runAllTimersAsync();
    expect(await after).toBe("ok");
  });

  it("AC-1: 有人在等回答、或者处理器忙，每天的检查先让着；刚点的不让；一直有人说话也最多让 1 分钟", async () => {
    let crowded = false;
    const { chat, work, names, sent } = setup({ crowded: () => crowded }, 5_000);
    const first = chat("chat");
    const all = Promise.all([work("daily", false), work("asked", true)]);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(names()).toEqual(["chat", "asked"]);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(names()).toEqual(["chat", "asked", "daily"]);
    await vi.runAllTimersAsync();
    await Promise.all([first, all]);
    crowded = true;
    const from = sent.length;
    const late = work("late", false);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(sent).toHaveLength(from);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toHaveLength(from + 1);
    await vi.runAllTimersAsync();
    await late;
  });

  it("AC-2: 每天的检查隔 2 秒开始一件，不会一起挤上来；刚点的不用隔", async () => {
    const { work, sent } = setup({}, 100);
    const all = Promise.all([...many(3, (index) => work(`d${String(index)}`, false)), ...many(3, (index) => work(`w${String(index)}`, true))]);
    await vi.runAllTimersAsync();
    await all;
    const at = (kind: string): number[] => sent.filter((item) => item.name.startsWith(kind)).map((item) => Math.round(item.at / 100) * 100);
    expect(at("w")).toEqual([0, 0, 0]);
    expect(at("d")).toEqual([0, 2_000, 4_000]);
  });

  it("AC-1: 有人在等回答时说得出来，答完或没答成都算完；查资料的不算", async () => {
    const { chat, work, queue, replies } = setup({}, 5_000);
    expect(queue.talking()).toBe(false);
    replies.push({ status: 500 });
    const all = Promise.allSettled([chat("a"), chat("b")]);
    expect(queue.talking()).toBe(true);
    await vi.runAllTimersAsync();
    await all;
    expect(queue.talking()).toBe(false);
    const other = work("w", true);
    await vi.advanceTimersByTimeAsync(100);
    expect(queue.talking()).toBe(false);
    await vi.runAllTimersAsync();
    await other;
  });

  it("AC-4: 处理器忙的时候，查资料同时最多开 2 件，对话照常；缓过来自己多开", async () => {
    let crowded = true;
    const { work, chat, state, names } = setup({ crowded: () => crowded }, 5_000);
    const all = Promise.all([...many(6, (index) => work(`w${String(index)}`, true)), chat("chat")]);
    await vi.advanceTimersByTimeAsync(100);
    expect(names().sort()).toEqual(["chat", "w0", "w1"]);
    crowded = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.now).toBe(7);
    await vi.runAllTimersAsync();
    await all;
  });
});
