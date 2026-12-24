import { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import type { SessionOptions } from "../../src/cloud/session.js";
import { MODEL_TASKS } from "../../src/model/index.js";
import { renderChatPage } from "../../src/server/pages/chat.js";
import { NOW, memoryDb, withCloud } from "../helpers/cloud-harness.js";
import { createDemoModel } from "../../src/demo/model.js";

const PRICES = {
  LUMI_CHAT_INPUT_MICROS_PER_MILLION: "26000000", LUMI_CHAT_OUTPUT_MICROS_PER_MILLION: "136000000",
  LUMI_CHAT_CACHED_INPUT_MICROS_PER_MILLION: "1300000", LUMI_CHAT_CACHE_WRITE_MICROS_PER_MILLION: "26000000",
};
const BASE = {
  SUPABASE_URL: "https://db.example.com", SUPABASE_SECRET_KEY: "test-database-secret-000000", LUMI_LLM_API_KEY: "test-model-secret", LUMI_LLM_MODEL: "main",
  LUMI_LLM_BASE_URL: "https://model.example.com/v1", LUMI_SEARCH_API_KEY: "test-search-secret", LUMI_SEARCH_BASE_URL: "https://search.example.com/v1", LUMI_DAILY_TOKENS: "1200000",
  LUMI_COST_POLICY_ID: "price-table-1", LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION: "13000000", LUMI_ORIGINAL_OUTPUT_MICROS_PER_MILLION: "68000000",
  LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION: "1300000", LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION: "13000000", LUMI_SEARCH_MAX_COST_MICROS: "30000",
};
const VISITOR = "6b5bd1b4-0000-4000-8000-000000000001";

/** 执行真正的线上入口，拿到它给每位访客配的模型；网络都是假的 */
async function start(extra: Record<string, string | undefined>, refuse: number | null = null) {
  for (const name of Object.keys(process.env)) if (name.startsWith("LUMI_")) vi.stubEnv(name, undefined);
  for (const [name, value] of Object.entries({ ...BASE, ...extra })) vi.stubEnv(name, value);
  const lines: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String((JSON.parse(String(chunk)) as { message: unknown }).message));
    return true;
  });
  vi.spyOn(process, "on").mockReturnValue(process);
  vi.spyOn(Server.prototype, "listen").mockReturnThis();
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith("/chat/completions")) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      if (body.model === "quick" && refuse !== null) return Response.json({ error: { type: "exceeded_current_quota_error" } }, { status: refuse });
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: String(body.model) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
    }
    if (path.includes("reserve_usage")) return Response.json({ state: "reserved", reservation_id: "6b5bd1b4-0000-4000-8000-000000000002" });
    return path.includes("rpc/") ? new Response(null, { status: 204 }) : Response.json(0);
  }));
  vi.resetModules();
  let open: ((id: string) => Promise<unknown>) | undefined;
  let session: SessionOptions | undefined;
  vi.doMock("../../src/cloud/http.js", () => ({ createCloudHandler: (options: { openSession: typeof open }) => {
    open = options.openSession;
    return Object.assign(async () => {}, { sweep: async () => {}, close: async () => {}, lookAfter: async () => {} });
  } }));
  vi.doMock("../../src/cloud/session.js", async (original) => ({ ...(await original<object>()), openCloudSession: async (options: SessionOptions) => {
    session = options;
  } }));
  await import("../../src/cloud/main.js");
  await open?.(VISITOR);
  const ask = (model: ModelClient | undefined) => model?.complete({ system: "secret-words", messages: [], tools: [], signal: new AbortController().signal, auditTaskId: "chat:1" });
  return {
    lines, bodies,
    config: () => JSON.parse(lines.find((line) => line.includes('"cloud_config"')) ?? "{}") as Record<string, unknown>,
    attempts: () => lines.filter((line) => line.includes('"model_attempt"')).map((line) => JSON.parse(line) as Record<string, unknown>),
    newsOff: () => session?.newsOff,
    session: () => session,
    ask: (task: (typeof MODEL_TASKS)[number]) => ask(session?.modelForTask?.(task)),
  };
}

describe("P-60 线上入口", () => {
  afterEach(() => {
    vi.doUnmock("../../src/cloud/http.js");
    vi.doUnmock("../../src/cloud/session.js");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("AC-1: 只有对话那一次用快的，别的任务都用主模型；请求参数一样，日志有用时", async () => {
    const world = await start({ LUMI_CHAT_MODEL: "quick", ...PRICES });
    const got: Record<string, string | undefined> = {};
    for (const task of MODEL_TASKS) got[task] = (await world.ask(task))?.text;
    expect(got).toEqual({ simple_chat: "main", structured_parse: "main", complex_reasoning: "quick", research: "main", final_writing: "main" });
    const [main, quick] = [world.bodies.find((body) => body.model === "main"), world.bodies.find((body) => body.model === "quick")];
    expect({ ...quick, model: "main" }).toEqual(main);
    expect(world.config()).toMatchObject({ chat_model: "quick" });
    const attempts = world.attempts();
    expect(attempts.filter((line) => line.provider === "chat")).toEqual([expect.objectContaining({ model_id: "quick", task: "complex_reasoning" })]);
    for (const line of attempts) expect(line.latency_ms).toEqual(expect.any(Number));
    expect(world.lines.join("")).not.toMatch(/secret|chat:1|6b5bd1b4/);
  });

  it("AC-2: 快的说余额不足，马上换主模型，不等着重试", async () => {
    const world = await start({ LUMI_CHAT_MODEL: "quick", ...PRICES }, 429);
    expect((await world.ask("complex_reasoning"))?.text).toBe("main");
    expect(world.bodies.map((body) => body.model)).toEqual(["quick", "main"]);
    expect(world.attempts().map((line) => [line.provider, line.status, line.error_kind])).toEqual([["chat", "error", "quota"], ["original", "success", null]]);
  });

  it("P-62 AC-1: 快的和主模型共用一份名额，对话经过线上入口也排队", async () => {
    const world = await start({ LUMI_CHAT_MODEL: "quick", ...PRICES, LUMI_PROVIDER_RPM: "1" });
    expect((await world.ask("complex_reasoning"))?.text).toBe("quick");
    let answered = false;
    void world.ask("research")?.then(() => {
      answered = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(answered).toBe(false);
    expect(world.bodies.map((body) => body.model)).toEqual(["quick"]);
  });

  it("P-72 AC-6: 开关一直传到每位访客；查完那条日志按线上单价算钱", async () => {
    const stats = { task: "check", method: "lean" as const, ok: true, rounds: 1, searches: 1, searchesFailed: 0, pagesTried: 3, pagesRead: 3, modelCalls: 1, modelFailed: 0,
      ms: { total: 9, search: 1, read: 2, pick: 1, model: 5, queued: 0 }, usages: [{ inputTokens: 1_000, outputTokens: 100 }] };
    for (const [value, lean] of [[undefined, true], ["false", false]] as const) {
      const world = await start({ LUMI_LEAN_RESEARCH_ENABLED: value });
      expect(world.session()?.leanResearch).toBe(lean);
      world.session()?.onResearchDone?.(stats);
      expect(JSON.parse(world.lines.find((line) => line.includes('"research_done"')) ?? "{}")).toMatchObject({ method: "lean", cost_yuan: 0.0498 });
      vi.restoreAllMocks();
    }
  });

  it("P-65 AC-1: 早报钟点填 off，访客的看板不放早报那张卡，和没有这个变量一样", async () => {
    const seen: unknown[] = [];
    for (const hour of [undefined, "off", "3"]) seen.push((await start({ LUMI_BRIEFING_UTC_HOUR: hour })).newsOff());
    expect(seen).toEqual([true, true, false]);
  });

  it.each([
    ["不填", {}, /^$/],
    ["缺一个单价", { LUMI_CHAT_MODEL: "quick", ...PRICES, LUMI_CHAT_CACHE_WRITE_MICROS_PER_MILLION: undefined }, /快模型没有开，改用主模型；.*：LUMI_CHAT_CACHE_WRITE_MICROS_PER_MILLION$/],
    ["单价不合法", { LUMI_CHAT_MODEL: "quick", ...PRICES, LUMI_CHAT_OUTPUT_MICROS_PER_MILLION: "贵" }, /快模型没有开，改用主模型；.*：LUMI_CHAT_OUTPUT_MICROS_PER_MILLION$/],
    ["主模型的价格表没配全", { LUMI_CHAT_MODEL: "quick", ...PRICES, LUMI_COST_POLICY_ID: undefined }, /快模型没有开，改用主模型：主模型的价格表没配全$/],
  ])("AC-6: %s：用主模型，真实版照常开着，启动日志写明白", async (_name, extra, said) => {
    const world = await start(extra);
    expect(world.lines).toContain("真实版已开启");
    expect(world.config()).toMatchObject({ chat_model: null });
    expect(world.lines.find((line) => line.includes("快模型")) ?? "").toMatch(said);
    expect((await world.ask("complex_reasoning"))?.text).toBe("main");
  });
});

describe("P-60 等回答时看得勤一点", () => {
  const page = (hosted: boolean, running: boolean): string => renderChatPage({
    messages: [], goals: [], todos: [], watches: [], jobs: [], runs: [], context: null, defaultDays: 14, running: running ? { startedAt: NOW.toISOString() } : null,
    now: NOW, slowHintSec: 10, csrf: "c", panel: true, hosted,
  });

  it("AC-7: 真实版每 1 秒看一次，演示和本地版还是 2 秒；没在等就不看", () => {
    expect(page(true, true)).toContain('<meta name="lumi-refresh" content="1">');
    expect(page(false, true)).toContain('<meta name="lumi-refresh" content="2">');
    expect(page(true, false)).not.toContain("lumi-refresh");
  });

  it("AC-7: 从真实入口说一句，等的时候是 1 秒", async () => {
    let finish: () => void = () => {};
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const demo = createDemoModel({ today: () => "2026-12-22" });
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("你好");
      expect((await client.get("/chat")).body).toContain('http-equiv="refresh" content="1"');
      finish();
      expect(await client.waitChat(/我在/)).not.toContain('http-equiv="refresh"');
    }, { db: memoryDb(), model: { complete: async (request) => {
      await wait;
      return demo.complete(request);
    } } });
  });
});
