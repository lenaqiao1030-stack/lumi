import { describe, expect, it, vi } from "vitest";
import { BudgetError, createBudget, SEARCH_TOKENS } from "../../src/cloud/budget.js";
import { CloudDbError, createSupabaseDb } from "../../src/cloud/db.js";
import { createSharedReports } from "../../src/cloud/reports.js";
import { createDemoModel } from "../../src/demo/model.js";
import { createDemoFetch, createDemoSearch, resolveDemoHost } from "../../src/demo/web.js";
import { CloudClient, memoryDb, MODEL_ENV, NOW, withCloud } from "../helpers/cloud-harness.js";
import { beijingDate } from "../../src/pa/clock.js";

const BEIJING_NOW = beijingDate(NOW);

const ID = "3f1c2b6a-9d4e-4f7a-8b1c-2d3e4f5a6b7c";
const SECRET = "sb_secret_test_value_0000";

function supabase(reply: (url: string, init: RequestInit) => Response, secretKey = SECRET) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return reply(url, init);
  }) as typeof fetch;
  return { calls, db: createSupabaseDb({ url: "https://demo.supabase.co/", secretKey, fetchImpl, now: () => NOW }) };
}

describe("P-37 真实版：数据库、额度、早报", () => {
  it("AC-13: 数据库请求带密钥，条件值转义，结果按格式校验", async () => {
    const { calls, db } = supabase(() =>
      Response.json([{ id: ID, messages_used: 2, invites: { messages_per_visitor: 10, disabled: false, expires_at: null } }]),
    );
    expect(await db.findVisitor("a&b=c")).toEqual({ id: ID, messagesUsed: 2, messagesLimit: 10 });
    expect(calls[0]?.url).toContain("https://demo.supabase.co/rest/v1/visitors?");
    expect(calls[0]?.url).toContain("token_hash=eq.a%26b%3Dc");
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get("apikey")).toBe(SECRET);
    expect(headers.get("authorization")).toBeNull();
    const old = supabase(() => Response.json([]), "eyJ.old.key");
    await old.db.loadFiles(ID);
    expect(new Headers(old.calls[0]?.init.headers).get("authorization")).toBe("Bearer eyJ.old.key");
    await expect(supabase(() => Response.json([{ id: 1 }])).db.findVisitor("x")).rejects.toThrow();
  });

  it("AC-14: 停用或过期的邀请码不能用，已进来的访客也停用", async () => {
    const row = (disabled: boolean, expires: string | null) => ({ disabled, expires_at: expires });
    const past = "2026-12-01T00:00:00Z";
    expect(await supabase(() => Response.json([row(false, null)])).db.inviteOpen("c")).toBe(true);
    expect(await supabase(() => Response.json([row(true, null)])).db.inviteOpen("c")).toBe(false);
    expect(await supabase(() => Response.json([row(false, past)])).db.inviteOpen("c")).toBe(false);
    expect(await supabase(() => Response.json([])).db.inviteOpen("c")).toBe(false);
    const visitor = (invite: object) => Response.json([{ id: ID, messages_used: 0, invites: { messages_per_visitor: 5, ...invite } }]);
    expect(await supabase(() => visitor(row(true, null))).db.findVisitor("x")).toBeNull();
    expect(await supabase(() => visitor(row(false, past))).db.findVisitor("x")).toBeNull();
  });

  it("AC-18: 打开就算来过，不只是说话才算", async () => {
    const { calls, db } = supabase(() => new Response(null, { status: 204 }));
    await db.touchVisitor(ID);
    expect(calls[0]?.init.method).toBe("PATCH");
    expect(calls[0]?.url).toContain(`visitors?id=eq.${ID}`);
    expect(calls[0]?.init.body).toBe(JSON.stringify({ last_seen_at: NOW.toISOString() }));

    const memory = memoryDb();
    const touchVisitor = vi.fn(async () => {});
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.get("/");
      await client.get("/watches");
    }, { db: { ...memory, touchVisitor } });
    expect(touchVisitor).toHaveBeenCalledTimes(1);
  });

  it("AC-15: 数据库报错时错误里没有密钥和返回正文", async () => {
    const { db } = supabase(() => new Response(`bad ${SECRET}`, { status: 401 }));
    const error = await db.loadFiles(ID).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(CloudDbError);
    expect(String(error)).toBe("CloudDbError: 数据库操作失败：读数据（401）");
  });

  it("P-39 AC-1: 数据库返回看不懂的内容时，错误里没有返回正文", async () => {
    for (const body of ["not json: 私密内容", '[{"path":"私密内容"}]']) {
      const { db } = supabase(() => new Response(body, { status: 200 }));
      const error = await db.loadFiles(ID).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(CloudDbError);
      expect(String(error)).toBe("CloudDbError: 数据库操作失败：读数据（200）");
      expect(JSON.stringify(error)).not.toContain("私密内容");
      expect((error as Error).cause).toBeUndefined();
    }
  });

  it("P-39 AC-2: 服务刚启动时先读回今天的用量，超额就不调用；读不到也不调用，恢复后放行", async () => {
    const db = memoryDb();
    await db.addUsage("2026-12-22", 100);
    const complete = vi.fn(async () => ({ text: "好", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } }));
    const search = vi.fn(async () => []);
    const request = { system: "", messages: [], tools: [], signal: new AbortController().signal };
    const opts = { maxResults: 1, signal: request.signal };
    const full = createBudget({ db, dailyTokens: 100, now: () => NOW });
    await expect(full.wrapModel({ complete }).complete(request)).rejects.toThrow(BudgetError);
    await expect(full.wrapSearch({ search }).search("a", opts)).rejects.toThrow(BudgetError);

    let down = true;
    const flaky = createBudget({
      db: {
        addUsage: async (day, tokens) => {
          if (down) throw new Error("down");
          return db.addUsage(day, tokens);
        },
      },
      dailyTokens: 200,
      now: () => NOW,
    });
    await expect(flaky.wrapModel({ complete }).complete(request)).rejects.toThrow(BudgetError);
    expect(await flaky.open()).toBe(false);
    expect(complete).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    down = false;
    await flaky.wrapModel({ complete }).complete(request);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("AC-16: 用量到上限后不再调用模型和搜索，第二天恢复；重启后接着算", async () => {
    let now = NOW;
    const db = memoryDb();
    // 假供应商也必须遵守下发的输出上限；总 usage 不得超过调用前的保守预留。
    const complete = vi.fn(async () => ({ text: "好", toolCalls: [], usage: { inputTokens: 50, outputTokens: 11 } }));
    const request = { system: "", messages: [], tools: [], signal: new AbortController().signal };
    const budgetOptions = {
      db,
      dailyTokens: 100,
      searchTokens: 50,
      trialTotalTokens: 300,
      interactiveTrialTokens: 200,
      visitorTrialTokens: 200,
      backgroundTrialTokens: 100,
      now: () => now,
    };
    const budget = createBudget(budgetOptions);
    const model = budget.wrapModel({ complete });
    expect(await budget.open()).toBe(true);
    await model.complete(request);
    await expect(model.complete(request)).rejects.toThrow(BudgetError);
    expect(complete).toHaveBeenCalledTimes(1);
    await vi.waitFor(async () => expect(await createBudget(budgetOptions).open()).toBe(false));
    now = new Date(NOW.getTime() + 86_400_000);
    expect(await budget.open()).toBe(true);

    const search = budget.wrapSearch({ search: async () => [{ title: "t", url: "https://example.com", snippet: "s" }] });
    const opts = { maxResults: 1, signal: request.signal };
    await search.search("a", opts);
    await search.search("b", opts);
    expect(SEARCH_TOKENS).toBeGreaterThan(100);
    await expect(search.search("c", opts)).rejects.toThrow(BudgetError);
  });

  it("AC-17: 早报全站每天只生成一次，同时要也只生成一次，并放进每位访客的看板", async () => {
    const db = memoryDb();
    const demo = createDemoModel({ today: () => "2026-12-22" });
    const complete = vi.fn(demo.complete.bind(demo));
    const reports = createSharedReports({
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
    expect(await reports.latest()).toBeNull();
    const [left, right] = await Promise.all([reports.today(), reports.today()]);
    expect(left?.day).toBe(BEIJING_NOW);
    expect(right).toBe(left);
    const used = complete.mock.calls.length;
    await reports.today();
    expect(complete.mock.calls.length).toBe(used);
    expect((await db.recentReports())[0]?.content).toBe(left?.content);

    await withCloud(async ({ visitor }) => {
      const clients: CloudClient[] = [visitor(), visitor()];
      for (const client of clients) {
        await client.join();
        expect((await client.get("/")).body).toContain("OpenAI：研究员常说不清 Codex 做了什么决定");
        expect((await client.get("/news")).body.match(new RegExp(`href="/news/b_${BEIJING_NOW}_`, "g"))).toHaveLength(1);
      }
    }, { db, reports });
  });

  it("P-43 AC-11: 领取邀请和打开看板只读已有早报，不触发高费生成", async () => {
    const today = vi.fn(async () => null);
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      expect((await client.get("/")).status).toBe(200);
      expect((await client.get("/news")).status).toBe(200);
    }, {
      reports: { latest: async () => null, today, todayState: async () => null },
    });
    expect(today).not.toHaveBeenCalled();
  });

  it("P-40: 早报没生成成功时写明原因，当天不再试，重启也一样；看板仍显示前一天的早报", async () => {
    const db = memoryDb();
    const demo = createDemoModel({ today: () => "2026-12-22" });
    const deps = {
      env: MODEL_ENV,
      stdout: () => {},
      stderr: () => {},
      writeTrace: () => {},
      fetchImpl: createDemoFetch(),
      resolveHost: resolveDemoHost,
      signal: new AbortController().signal,
    };
    const at = (time: Date, model: { complete: typeof demo.complete }, log: (text: string) => void = () => {}) =>
      createSharedReports({ db, model, search: createDemoSearch(), secrets: ["key-12345"], log, deps: { ...deps, now: () => time } });
    const good = await at(NOW, demo).today();
    expect(good?.day).toBe(BEIJING_NOW);

    const tomorrow = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    const logs: string[] = [];
    const complete = vi.fn(async (): ReturnType<typeof demo.complete> => {
      throw new Error("key-12345 模型接口返回 429");
    });
    const first = at(tomorrow, { complete }, (text) => logs.push(text));
    expect(await first.today()).toBeNull();
    expect(complete).toHaveBeenCalled();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("早报没有生成：状态 failed");
    expect(logs[0]).not.toContain("key-12345");

    const used = complete.mock.calls.length;
    const restarted = at(new Date(tomorrow.getTime() + 2 * 60 * 60 * 1000), { complete });
    expect(await restarted.today()).toBeNull();
    expect(complete.mock.calls.length).toBe(used);
    expect((await restarted.latest())?.day).toBe(BEIJING_NOW);
  });

  it("P-40: 数据库不通时不生成早报", async () => {
    const complete = vi.fn();
    const down = async (): Promise<never> => {
      throw new Error("down");
    };
    const reports = createSharedReports({
      db: { recentReports: down, saveReport: down },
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
    expect(await reports.today()).toBeNull();
    expect(complete).not.toHaveBeenCalled();
  });
});
