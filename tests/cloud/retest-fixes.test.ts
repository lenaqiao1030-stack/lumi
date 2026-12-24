import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { runChat } from "../../src/assistant/chat.js";
import { cutReply } from "../../src/assistant/cut-reply.js";
import { markCallNotSent, markCallRejected } from "../../src/billing/call-boundary.js";
import { BudgetError, createBudget } from "../../src/cloud/budget.js";
import { CloudDbError, createMemoryDb, createSupabaseDb, type CloudDb, type UsageStatus } from "../../src/cloud/db.js";
import { MAX_FAILURES, createFailureCap, isProviderFailure } from "../../src/cloud/failures.js";
import { createLane, guardMain, type Lane } from "../../src/model/lane.js";
import { mergeTalk } from "../../src/cloud/merge-talk.js";
import { cloudBar, quotaPage } from "../../src/cloud/pages.js";
import { createQuotaGate } from "../../src/cloud/quota.js";
import { createDailyRound } from "../../src/cloud/round.js";
import type { CloudSession } from "../../src/cloud/session.js";
import { createDemoModel } from "../../src/demo/model.js";
import { ModelHttpError } from "../../src/model/index.js";
import { stopLine } from "../../src/pa/watch-view.js";
import { parseRules } from "../../src/pa/rules.js";
import type { Job, Message, Run, Stop, Watch } from "../../src/schemas/index.js";
import { CODE, memoryDb, NOW, withCloud, type CloudClient } from "../helpers/cloud-harness.js";
import { makeActiveWatch } from "../helpers/watch-check-harness.js";

const MIN = 60_000;
const DAY = new Date(2026, 11, 22, 9, 5);
const FULL: UsageStatus = { state: "available", globalRemaining: 1_000_000, visitorRemaining: 1_000_000, backgroundRemaining: 1_000_000 };

async function items<T>(db: CloudDb, name: string): Promise<T[]> {
  const id = (await db.recentVisitors(""))[0] ?? "";
  const text = (await db.loadFiles(id)).get(`data/${name}.json`);
  return text === undefined ? [] : (JSON.parse(text) as { items: T[] }).items;
}

async function seed(db: CloudDb, files: Record<string, unknown[]>): Promise<void> {
  const id = (await db.recentVisitors(""))[0] ?? "";
  await db.saveFiles(id, new Map(Object.entries(files).map(([name, list]) => [`data/${name}.json`, JSON.stringify({ version: 1, items: list })])));
}

const watch: Watch = makeActiveWatch({ id: "w_guest0000000", query: "开发者大会 报名时间", createdAt: new Date(2026, 11, 20, 10).toISOString() });
const stop: Stop = { userId: "me", targetId: watch.id, reason: "trial", at: DAY.toISOString() };

/** 这一位已经扣了几句 */
async function used(db: CloudDb): Promise<number> {
  const id = (await db.recentVisitors(""))[0] ?? "";
  return 5 - 1 - (await db.reserveMessage(id, "chat:count", NOW.toISOString()));
}

async function shows(client: CloudClient, path: string, text: string): Promise<string> {
  let body = "";
  await vi.waitFor(async () => {
    body = (await client.get(path)).body;
    expect(body).toContain(text);
  }, 4_000);
  return body;
}

describe("P-66 加了钱、恢复了邀请就接着查", () => {
  it("AC-1: 钱还不够时停着；加了钱，打开页面就去掉「停在这里」接着查，今天查过的不再查", async () => {
    let now = DAY;
    const db = memoryDb(5, 5, () => now);
    let left = 100_000;
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await seed(db, { watches: [watch], stops: [stop] });
      expect((await client.get("/watches")).body).toContain("试用额度用完了");
      expect(await items<Run>(db, "runs")).toEqual([]);
      left = 3_000_000;
      now = new Date(2026, 11, 22, 11, 0);
      await client.get("/");
      expect(await shows(client, "/watches", "今天 11:00 查过")).not.toContain("额度用完");
      await vi.waitFor(async () => expect(await items<Stop>(db, "stops")).toEqual([]));
      now = new Date(2026, 11, 22, 12, 0);
      await client.get("/");
      await client.get("/watches");
      expect(await items<Run>(db, "runs")).toHaveLength(1);
    }, { db, now: () => now, quota: (found) => ({ ...found, costRemainingMicros: left }) });
  });

  it("AC-1: 查到一半邀请停用：不记成额度用完，也不留失败记录；恢复后打开页面接着查", async () => {
    let now = DAY;
    let off = false;
    const db = memoryDb(5, 5, () => now);
    const demo = createDemoModel({ today: () => "2026-12-22" });
    let asked = 0;
    const model: ModelClient = {
      async complete(request) {
        asked += 1;
        if (asked === 1) off = true;
        return demo.complete(request);
      },
    };
    const guarded: CloudDb = { ...db, reserveUsage: async (input) => (off ? { state: "visitor", closed: true } : db.reserveUsage(input)) };
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await seed(db, { watches: [watch] });
      await client.get("/");
      await vi.waitFor(async () => expect((await items<Job>(db, "jobs")).map((job) => job.status)).toEqual(["failed"]), 4_000);
      expect([asked, await items(db, "stops"), await items(db, "runs")]).toEqual([1, [], []]);
      off = false;
      now = new Date(2026, 11, 22, 9, 30);
      await shows(client, "/watches", "今天 09:30 查过");
    }, { db: guarded, model, now: () => now, quota: (found) => found });
  });

  it("AC-1: 数据库说 closed 就是停用或到期；旧数据库不说，照旧当额度", async () => {
    const reply = (body: unknown): CloudDb => createSupabaseDb({ url: "https://db.example.com", secretKey: "k".repeat(24), now: () => NOW, fetchImpl: async () => Response.json(body) });
    const ask = async (body: unknown): Promise<unknown> => createBudget({ db: reply(body), dailyTokens: 1_000_000, now: () => NOW })
      .wrapModel("v", "interactive", createDemoModel({ today: () => "2026-12-22" }))
      .complete({ system: "", messages: [], tools: [], signal: new AbortController().signal }).catch((error: unknown) => error);
    const closed = await ask({ state: "visitor", closed: true });
    const old = await ask({ state: "visitor" });
    const gate = createQuotaGate({ status: async () => FULL });
    expect([gate.ended?.(closed), gate.blocked(closed), gate.ended?.(old), gate.blocked(old)]).toEqual([true, false, false, true]);
  });

  it("AC-1: 看着够、做着做着不够的，剩的没变多就不反复开始", async () => {
    let left = 600_000;
    const gate = createQuotaGate({ status: async () => ({ ...FULL, costRemainingMicros: left, costHeldMicros: 0 }) });
    expect(await gate.enough?.()).toBe(true);
    expect(await gate.why(new BudgetError("cost"))).toBe("trial");
    expect(await gate.enough?.()).toBe(false);
    left = 3_000_000;
    expect(await gate.enough?.()).toBe(true);
  });
});

describe("P-66 停止时把该写的写完", () => {
  it("AC-2: 没有别的事撑着时，进程也等到记账写进去才退出", () => {
    const code = `
      import { createSteadyDb } from "./src/cloud/steady-db.ts";
      import { CloudDbError } from "./src/cloud/db.ts";
      const from = Date.now();
      const db = createSteadyDb({ settleUsage: async () => { if (Date.now() - from < 700) throw new CloudDbError("x", 0); process.stdout.write("written "); } });
      void db.settleUsage("a", {});
      process.stdout.write(String(await db.settled(3000)));`;
    const hooks = 'import { registerHooks } from "node:module"; registerHooks({ resolve: (name, context, next) => next(name.startsWith(".") && !String(context.parentURL).includes("node_modules") ? name.replace(/\\.js$/, ".ts") : name, context) });';
    const ran = spawnSync(process.execPath, ["--no-warnings", "--import", `data:text/javascript,${encodeURIComponent(hooks)}`, "--input-type=module", "-e", code], { encoding: "utf8" });
    expect(ran.stdout + ran.stderr).toBe("written true");
  }, 15_000);

  it("AC-2: 收起时存不上，就在时限内一直试到存上", async () => {
    const real = memoryDb();
    let broken = false;
    let tries = 0;
    const db: CloudDb = {
      ...real,
      async saveVersionedFiles(id, files) {
        if (broken && (tries += 1) < 4) throw new CloudDbError("存数据", 0);
        return real.saveVersionedFiles(id, files);
      },
    };
    await withCloud(async ({ visitor, handler }) => {
      const client = visitor();
      await client.join();
      await client.say("你好");
      await client.waitChat(/msg-lumi/);
      await vi.waitFor(async () => expect((await items<Message>(real, "messages")).length).toBe(2));
      await client.say("第二句");
      broken = true;
      await handler.close();
    }, { db, graceMs: () => 5_000 });
    expect(tries).toBeGreaterThanOrEqual(4);
    expect((await items<Message>(real, "messages")).filter((item) => item.role === "lumi")).toHaveLength(2);
  });
});

describe("P-66 主模型停着时怎么去试", () => {
  function lane() {
    const at = { ms: 0 };
    const minutes: number[] = [];
    const made = createLane({ now: () => new Date(at.ms), log: (line) => minutes.push((JSON.parse(line) as { minutes: number }).minutes), pauseMs: MIN, maxPauseMs: 5 * MIN, event: "main_model_paused" });
    return { at, minutes, made };
  }
  function fail(made: Lane): void {
    const turn = made.enter();
    if (turn === null) throw new Error("还停着");
    made.leave(turn, "bad");
  }

  it("AC-3: 去试的 20 秒没回就放下一个；它成了就恢复，前一个晚到的失败不算", () => {
    const { at, minutes, made } = lane();
    fail(made);
    fail(made);
    at.ms = MIN;
    const stuck = made.enter();
    expect([stuck, made.enter()]).toEqual([{ probe: 1 }, null]);
    at.ms += 19_999;
    expect([made.paused(), made.enter()]).toEqual([true, null]);
    at.ms += 1;
    const next = made.enter();
    expect([next, made.enter()]).toEqual([{ probe: 2 }, null]);
    made.leave(stuck ?? { probe: null }, "bad");
    expect(minutes).toEqual([1]);
    made.leave(next ?? { probe: null }, "ok");
    expect([made.paused(), made.shaky(), made.enter()]).toEqual([false, false, { probe: null }]);
  });

  it("AC-4: 一直试不成，停 1、2、4、5、5 分钟；试成一次回到 1 分钟", () => {
    const { at, minutes, made } = lane();
    fail(made);
    fail(made);
    for (const wait of [1, 2, 4, 5]) {
      at.ms += wait * MIN - 1;
      expect(made.enter()).toBeNull();
      at.ms += 1;
      fail(made);
    }
    expect(minutes).toEqual([1, 2, 4, 5, 5]);
    at.ms += 5 * MIN;
    made.leave(made.enter() ?? { probe: null }, "ok");
    fail(made);
    fail(made);
    expect(minutes.at(-1)).toBe(1);
  });
});

describe("P-66 一天坏满 20 次就不再发", () => {
  const down = (status: number): Error => (status === 0 ? new ModelHttpError("x", 0) : markCallRejected(new ModelHttpError("x", status)));

  async function setup() {
    const at = { now: NOW };
    const db = createMemoryDb([{ code: CODE, maxVisitors: 3, messagesPerVisitor: 50 }], () => at.now);
    const id = (await db.joinInvite({ code: CODE, tokenHash: "t", recoveryHash: "r", claimHash: "c" })) ?? "";
    const state = { asked: 0, error: down(500) };
    const start = () => createBudget({ db, dailyTokens: 100_000_000, now: () => at.now, failures: createFailureCap({ db, now: () => at.now }) });
    const say = (budget: ReturnType<typeof createBudget>, who = id) => budget.wrapModel(who, "interactive", { complete: async () => { state.asked += 1; throw state.error; } })
      .complete({ system: "", messages: [], tools: [], signal: new AbortController().signal }).catch((error: unknown) => error);
    return { at, db, id, state, start, say };
  }

  it("AC-5: 断线、超时、5xx 合起来数，满 20 次不再发；重启、换一位同邀请的人都接着数，第二天重新算", async () => {
    const { at, db, state, start, say, id } = await setup();
    const first = start();
    for (let count = 0; count < MAX_FAILURES; count += 1) {
      state.error = [down(500), down(0), new DOMException("x", "TimeoutError")][count % 3] ?? down(500);
      await say(first);
    }
    expect(state.asked).toBe(20);
    expect(await say(first)).toMatchObject({ reason: "failures" });
    const again = start();
    const other = (await db.joinInvite({ code: CODE, tokenHash: "t2", recoveryHash: "r2", claimHash: "c2" })) ?? "";
    await db.deleteVisitor(id);
    expect(await say(again, other)).toMatchObject({ reason: "failures" });
    expect(await again.status(other, "interactive")).toMatchObject({ state: "visitor", tomorrow: true, tooManyFailures: true });
    expect(state.asked).toBe(20);
    at.now = new Date(NOW.getTime() + 24 * 60 * MIN);
    await say(again, other);
    expect(state.asked).toBe(21);
  });

  it("AC-5: 用户自己停下的、没发出去的、429 和 400 不算", () => {
    expect([down(500), down(503), down(0), new DOMException("x", "TimeoutError")].map(isProviderFailure)).toEqual([true, true, true, true]);
    expect([down(429), down(400), new DOMException("x", "AbortError"), markCallNotSent(new ModelHttpError("x", 0)), markCallNotSent(new DOMException("x", "TimeoutError")), new Error("x")].map(isProviderFailure)).toEqual(Array(6).fill(false));
  });

  it("AC-5: 次数从用量记录里数：有金额上限的按邀请数，没有的按访客数", async () => {
    const urls: string[] = [];
    const ask = async (subject: string | null) => createSupabaseDb({
      url: "https://db.example.com", secretKey: "k".repeat(24), now: () => NOW,
      fetchImpl: async (url) => {
        urls.push(String(url));
        return Response.json(String(url).includes("/visitors?") ? [{ invites: { cost_subject: subject } }] : [{ id: "a" }, { id: "b" }]);
      },
    }).failuresOn("v1", "2026-12-22");
    expect([await ask("s1"), await ask(null)]).toEqual([{ subject: "s1", count: 2 }, { subject: "v1", count: 2 }]);
    expect(urls[1]).toContain("day=eq.2026-12-22&cost_subject=eq.s1&audit->>providerFailure=eq.true");
    expect(urls[3]).toContain("&visitor_id=eq.v1&");
  });

  it("AC-5: 页面、看板那一行、对话和追踪都说清楚原因，不说额度用完", async () => {
    const status = { ...FULL, state: "visitor" as const, tomorrow: true, tooManyFailures: true as const };
    expect(quotaPage(status)).toMatch(/今天连不上的次数太多[\s\S]*明天再来。这句没有算进句数/);
    expect(cloudBar(9, status, "saved")).toContain("今天连不上的次数太多，明天再来");
    const gate = createQuotaGate({ status: async () => status });
    expect([await gate.before(), await gate.enough?.()]).toEqual(["failures", false]);
    expect(stopLine([{ ...stop, reason: "failures" }], stop.targetId, DAY)).toBe("今天连不上的次数太多，明天接着查。");
    const db = memoryDb();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("你好");
      expect(await client.waitChat(/msg-lumi/)).toContain("今天连不上的次数太多，明天再来。这句没有算进句数");
      expect((await client.get("/")).body).toContain("还能说 5 句");
    }, { db, model: { complete: () => Promise.reject(markCallNotSent(new BudgetError("failures"))) }, quota: () => FULL });
  });
});

describe("P-66 模型停着没做成的那一趟不算", () => {
  it("AC-6: 对方坏三个多小时，好了以后当天照样替每个人查；一次只派一位去试，没试过的先来", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 22, 9, 0), toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const start = Date.now();
      const healed = start + 200 * MIN;
      const made = createLane({ now: () => new Date(), log: () => {}, pauseMs: MIN, maxPauseMs: 5 * MIN, event: "main_model_paused" });
      const model = guardMain({ complete: async () => { if (Date.now() < healed) throw new ModelHttpError("x", 500); return { text: "", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } }; } }, made);
      const ids = Array.from({ length: 12 }, (_, index) => `v${String(index)}`);
      const done = new Set<string>();
      const tried: string[] = [];
      const lines: string[] = [];
      const file = (list: unknown[]): string => JSON.stringify({ version: 1, items: list });
      const round = createDailyRound({
        db: {
          recentVisitors: async () => ids,
          loadVersionedFiles: async (id) => ({ files: new Map(done.has(id) ? [] : [["data/watches.json", file([watch])]]), versions: new Map() }),
        },
        async lookAfter(id, work) {
          let ok = false;
          return work({
            async catchUp() {
              if (made.paused()) return false;
              tried.push(id);
              ok = await model.complete({ system: "", messages: [], tools: [], signal: new AbortController().signal }).then(() => true, () => false);
              if (ok) done.add(id);
              return true;
            },
            busy: () => false,
            tally: () => ({ watches: 1, changed: 0, failed: ok ? 0 : 1 }),
          } as unknown as CloudSession);
        },
        now: () => new Date(), log: (line) => lines.push(line), paused: () => made.paused(), shaky: () => made.shaky(), pollMs: 5,
      });
      for (let minute = 0; minute < 300; minute += 1) {
        const tick = round.tick();
        await vi.advanceTimersByTimeAsync(MIN);
        await tick;
      }
      expect(done.size).toBe(12);
      // 每个人都先轮到一次，才轮到第二次；十几趟都没成也没有停下
      expect(tried.length - 12).toBeGreaterThan(8);
      expect(new Set(tried.slice(0, 12)).size).toBe(12);
      expect(JSON.parse(lines.at(-1) ?? "{}")).toMatchObject({ finished: true });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("P-66 写到上限被截断", () => {
  const rules = parseRules("{}").rules;
  const input = { jobId: "j_1", text: "写长一点", today: "2026-12-22", weekday: "周二", aboutYou: [], goals: [], todos: [], memory: [], history: [], entry: null };

  it("AC-7: 对话只问一次，用已经写出来的那几句；卡片不要", async () => {
    const complete = vi.fn(async () => ({ text: '{"reply":"先说结论。第二点还没', toolCalls: [], truncated: true as const, usage: { inputTokens: 1, outputTokens: 2_000 } }));
    const result = await runChat(input as unknown as Parameters<typeof runChat>[0], { model: { complete }, rules, trace: { write() {} } as never, now: () => NOW });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, output: { reply: "先说结论。（后面没写完，要接着说就告诉我。）", intent: "answer", card: null } });
  });

  it.each([
    ['{"reply":"写到一半', "写到一半……（后面没写完，要接着说就告诉我。）"],
    ['{"reply":"他说\\"好\\"。\\u4f', "他说\"好\"。（后面没写完，要接着说就告诉我。）"],
    ["", "这句要写的太长，没写完。换个说法，或者分几句问我。"],
    ['{"reply":"', "这句要写的太长，没写完。换个说法，或者分几句问我。"],
  ])("AC-7: 截在 %s 也说得通", (text, reply) => {
    expect(cutReply(text).reply).toBe(reply);
    expect(cutReply(`{"reply":"${"长".repeat(900)}`).reply.length).toBeLessThanOrEqual(300);
  });
});

describe("P-66 两边同时说话", () => {
  const talk = (...ids: string[]): string => JSON.stringify({ version: 1, items: ids.map((id) => ({ id: `c_${id.padEnd(12, "0")}`, userId: "me", role: "user", text: id, context: null, card: null, jobId: null, createdAt: NOW.toISOString() })) });

  it("AC-9: 只补我这边新说的；删过、改过旧的就不算只加了新的", () => {
    const merged = mergeTalk(talk("a"), talk("a", "mine"), talk("a", "theirs"));
    expect([merged.items.map((item) => item.text), merged.added, merged.onlyAdded]).toEqual([["a", "theirs", "mine"], 1, true]);
    expect(mergeTalk(talk("a"), talk("mine"), talk("a")).onlyAdded).toBe(false);
    expect(mergeTalk(undefined, undefined, talk("a"))).toMatchObject({ added: 0, onlyAdded: true });
  });

  it("AC-9: 两个实例同时各说一句：两句都在，只问一次，没问的那句说明白，句数只扣一句", async () => {
    const real = memoryDb();
    // 两句都过了「手上是不是最新的」那一关，才一起往下走
    let arrived = 0;
    let both = (): void => {};
    const together = new Promise<void>((resolve) => { both = resolve; });
    const db: CloudDb = { ...real, async reserveMessage(...args) { if ((arrived += 1) === 2) both(); await together; return real.reserveMessage(...args); } };
    const demo = createDemoModel({ today: () => "2026-12-22" });
    let asked = 0;
    const model: ModelClient = { async complete(request) { asked += 1; await new Promise((resolve) => setTimeout(resolve, 200)); return demo.complete(request); } };
    await withCloud(async (one) => {
      const left = one.visitor();
      await left.join();
      await withCloud(async (two) => {
        const right = left.at(two.port);
        const [a, b] = [await left.get("/chat"), await right.get("/chat")];
        const form = (html: string): Record<string, string> => Object.fromEntries([...html.matchAll(/name="(csrf|nonce)" value="([^"]*)"/g)].map((hit) => [hit[1] ?? "", hit[2] ?? ""]));
        await Promise.all([left.post("/chat", { ...form(a.body), nonce: "left00000001", text: "左边说的" }), right.post("/chat", { ...form(b.body), nonce: "right0000001", text: "右边说的" })]);
        await vi.waitFor(async () => expect(await items(db, "messages")).toHaveLength(4), 4_000);
      }, { db, model, handover: { waitMs: 3_000, pollMs: 20 } });
    }, { db, model, handover: { waitMs: 3_000, pollMs: 20 } });
    const all = await items<Message>(db, "messages");
    expect(all.filter((item) => item.role === "user").map((item) => item.text).sort()).toEqual(["右边说的", "左边说的"].sort());
    expect(all.map((item) => item.text).join("|")).toContain("另一个窗口正好也在说，这句没接住，也没有算进句数。再说一遍就好。");
    expect(asked).toBe(1);
    expect(await used(real)).toBe(1);
  });
});
