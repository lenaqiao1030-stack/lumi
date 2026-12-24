import { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import type { SessionOptions } from "../../src/cloud/session.js";
import type { MODEL_TASKS } from "../../src/model/index.js";
import { renderChatPage } from "../../src/server/pages/chat.js";
import { NOW, memoryDb, withCloud } from "../helpers/cloud-harness.js";
import { createDemoModel } from "../../src/demo/model.js";

const CANDIDATE = {
  LUMI_CANDIDATE_ENABLED: "true", LUMI_CANDIDATE_PROVIDER: "deepseek", LUMI_CANDIDATE_API_KEY: "test-candidate-secret", LUMI_CANDIDATE_MODEL: "cheap", LUMI_CANDIDATE_BASE_URL: "https://cheap.example.com",
  LUMI_CANDIDATE_INPUT_MICROS_PER_MILLION: "2000000", LUMI_CANDIDATE_OUTPUT_MICROS_PER_MILLION: "8000000",
  LUMI_CANDIDATE_CACHED_INPUT_MICROS_PER_MILLION: "40000", LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION: "2000000",
};
const ALL_CHEAP = { LUMI_ROUTE_CHAT: "candidate", LUMI_ROUTE_RESEARCH: "candidate", LUMI_ROUTE_RECHECK: "candidate" };
/** 删掉了、但线上还留着的变量 */
const LEFT_BEHIND = {
  LUMI_SIMPLE_TASK_ROUTING_ENABLED: "true", LUMI_CHAT_MODEL: "quick", LUMI_CHAT_INPUT_MICROS_PER_MILLION: "贵", LUMI_CHAT_OUTPUT_MICROS_PER_MILLION: "136000000",
  LUMI_CHAT_CACHED_INPUT_MICROS_PER_MILLION: "", LUMI_CHAT_CACHE_WRITE_MICROS_PER_MILLION: "0",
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
      if (body.model === "cheap" && refuse !== null) return Response.json({ error: { type: refuse === 429 ? "rate_limit_reached_error" : "unknown" } }, { status: refuse });
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: String(body.model) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
    }
    if (path.includes("reserve_usage")) return Response.json({ state: "reserved", reservation_id: "6b5bd1b4-0000-4000-8000-000000000002" });
    return path.includes("rpc/") ? new Response(null, { status: 204 }) : Response.json(0);
  }));
  vi.resetModules();
  let modelNames: readonly string[] | undefined;
  let open: ((id: string) => Promise<unknown>) | undefined;
  let session: SessionOptions | undefined;
  vi.doMock("../../src/cloud/http.js", () => ({ createCloudHandler: (options: { openSession: typeof open; modelNames?: readonly string[] }) => {
    open = options.openSession;
    modelNames = options.modelNames;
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
    names: () => [modelNames, session?.modelNames],
    session: () => session,
    ask: (task: (typeof MODEL_TASKS)[number]) => ask(session?.modelForTask?.(task)),
  };
}

describe("P-76 线上入口", () => {
  afterEach(() => {
    vi.doUnmock("../../src/cloud/http.js");
    vi.doUnmock("../../src/cloud/session.js");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const TASKS = ["complex_reasoning", "final_writing", "structured_parse", "research"] as const;
  const answers = async (world: Awaited<ReturnType<typeof start>>): Promise<(string | undefined)[]> => {
    const got: (string | undefined)[] = [];
    for (const task of TASKS) got.push((await world.ask(task))?.text);
    return got;
  };

  it("AC-2: 三个开关各管各的，默认都是主模型；启动日志写出开关和两家的模型名", async () => {
    for (const [extra, expected] of [
      [{}, ["main", "main", "main", "main"]],
      [{ LUMI_ROUTE_CHAT: "candidate" }, ["cheap", "main", "main", "main"]],
      [{ LUMI_ROUTE_RESEARCH: "candidate" }, ["main", "cheap", "main", "main"]],
      [{ LUMI_ROUTE_RECHECK: "candidate" }, ["main", "main", "cheap", "main"]],
    ] as const) {
      const world = await start({ ...CANDIDATE, ...extra });
      expect(await answers(world)).toEqual(expected);
      expect(world.config()).toMatchObject({
        model: { model_id: "main" }, candidate: { provider: "deepseek", model_id: "cheap", host: "cheap.example.com", reasoning: "off" },
        routes: { chat: "LUMI_ROUTE_CHAT" in extra ? "candidate" : "original", research: "LUMI_ROUTE_RESEARCH" in extra ? "candidate" : "original", recheck: "LUMI_ROUTE_RECHECK" in extra ? "candidate" : "original" },
      });
      expect(world.lines.join("")).not.toMatch(/secret|chat:1|6b5bd1b4/);
      vi.restoreAllMocks();
    }
  });

  it("AC-10: DeepSeek 的请求按官方文档写：关思考、要 JSON、max_tokens；没有 Kimi 的缓存参数", async () => {
    const world = await start({ ...CANDIDATE, ...ALL_CHEAP });
    await world.ask("complex_reasoning");
    expect(world.bodies).toEqual([{ model: "cheap", messages: [{ role: "system", content: "secret-words" }], thinking: { type: "disabled" }, response_format: { type: "json_object" }, max_tokens: 4_096 }]);
  });

  it("AC-7: DeepSeek 不占 Kimi 的名额；它限流时马上换主模型，不等", async () => {
    const world = await start({ ...CANDIDATE, ...ALL_CHEAP, LUMI_PROVIDER_RPM: "1" });
    for (let count = 0; count < 4; count += 1) expect((await world.ask("complex_reasoning"))?.text).toBe("cheap");
    const limited = await start({ ...CANDIDATE, ...ALL_CHEAP }, 429);
    const started = performance.now();
    expect((await limited.ask("complex_reasoning"))?.text).toBe("main");
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(limited.bodies.map((body) => body.model)).toEqual(["cheap", "main"]);
    expect(limited.attempts().map((line) => [line.provider, line.model_id, line.status, line.escalated, line.escalation_reason])).toEqual([
      ["candidate", "cheap", "error", false, null], ["original", "main", "success", true, "rate_limited"],
    ]);
  });

  it("P-62 AC-1: 主模型的几类共用一份名额，经过线上入口也排队", async () => {
    const world = await start({ LUMI_PROVIDER_RPM: "1" });
    expect((await world.ask("complex_reasoning"))?.text).toBe("main");
    let answered = false;
    void world.ask("research")?.then(() => {
      answered = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(answered).toBe(false);
    expect(world.bodies).toHaveLength(1);
  });

  it.each<[string, Record<string, string | undefined>, string]>([
    ["开关填错", { ...CANDIDATE, LUMI_ROUTE_CHAT: "deepseek" }, "LUMI_ROUTE_CHAT"],
    ["开了一类却没启用备用模型", { ...CANDIDATE, LUMI_ROUTE_RECHECK: "candidate", LUMI_CANDIDATE_ENABLED: "false" }, "LUMI_CANDIDATE_ENABLED"],
    ...Object.keys(CANDIDATE).filter((name) => name !== "LUMI_CANDIDATE_ENABLED").map((name) => [`缺 ${name}`, { ...CANDIDATE, LUMI_ROUTE_CHAT: "candidate", [name]: undefined }, name] satisfies [string, Record<string, string | undefined>, string]),
    ["三个开关都没开、备用的启用了却缺一个单价", { ...CANDIDATE, LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION: undefined }, "LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION"],
  ])("AC-2: %s：真实版不开，说出是哪个变量", async (_name, extra, name) => {
    const world = await start(extra);
    expect(world.lines).not.toContain("真实版已开启");
    expect(world.lines.find((line) => line.includes("缺少或不合法"))).toMatch(new RegExp(`：${name}$`));
  });

  it("AC-11: 删掉的那几个变量还留着，当没看见：照常启动，和没有它们一样", async () => {
    const world = await start(LEFT_BEHIND);
    expect(world.lines).toContain("真实版已开启");
    expect(world.config()).not.toHaveProperty("chat_model");
    expect(await answers(world)).toEqual(["main", "main", "main", "main"]);
    expect(world.lines.join("")).not.toMatch(/quick|LUMI_CHAT|SIMPLE_TASK/);
  });

  it("AC-8: 只写真的在用的那几家：没启用备用模型只有 Kimi，启用了才加上 DeepSeek", async () => {
    expect((await start({})).names()).toEqual([["Kimi"], ["Kimi"]]);
    vi.restoreAllMocks();
    expect((await start(CANDIDATE)).names()).toEqual([["Kimi", "DeepSeek"], ["Kimi", "DeepSeek"]]);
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
