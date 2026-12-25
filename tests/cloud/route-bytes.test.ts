import { createHash } from "node:crypto";
import { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runChat } from "../../src/assistant/chat.js";
import { runCheck } from "../../src/assistant/check.js";
import { createRecheckNotes, runRecheck } from "../../src/assistant/recheck/index.js";
import type { ModelTask } from "../../src/model/index.js";
import type { SessionOptions } from "../../src/cloud/session.js";
import type { ChatJobInput } from "../../src/pa/chat.js";
import { parseRules } from "../../src/pa/rules.js";
import { createFileStore } from "../../src/store/index.js";
import { withoutMore } from "../helpers/without-more.js";

/** 指纹是在加分流之前的提交（part-32）上录的：三个开关都是 original、没配备用模型时，发出去的一个字节也不能变。对话那条在 P-77、P-73 改了提示词和格式，重新录过。
 * P-70 的开关（LUMI_NUMBER_EVERY_DAYS）关着时：对话和 part-37 是同一个指纹；查资料、复查只多了例子里的来源编号，去掉它就是 part-37 的那两个。
 * P-78 给查资料、复查改了写改期的那两行、加了 moreChanges：比之前先换回去，其余一个字节也不能变 */
const PART_37 = { chat: "3c9060d8f228494d21d022aaf64af022", check: "ef549aeddbda9c306b64853c0dda0720", recheck: "2ad6b7133528105a069e944ce6fa06f2" };
const OFF = { chat: PART_37.chat, check: "cccebfe212d946b6ab9e56890c7ba8d3", recheck: "09252a952709095c4946a54d67422687" };
/** 打开时：只有对话多一行；这条查的是定了的事，查资料和复查同关着时 */
const ON = { chat: "a1215db51bdd30f7513b2b5173974392", check: OFF.check, recheck: OFF.recheck };
const NOW = new Date("2026-12-24T02:00:00.000Z");
const ENV = {
  SUPABASE_URL: "https://db.example.com", SUPABASE_SECRET_KEY: "test-database-secret-000000", LUMI_LLM_API_KEY: "test-model-secret", LUMI_LLM_MODEL: "main",
  LUMI_LLM_BASE_URL: "https://model.example.com/v1", LUMI_SEARCH_API_KEY: "test-search-secret", LUMI_SEARCH_BASE_URL: "https://search.example.com/v1", LUMI_DAILY_TOKENS: "1200000",
  LUMI_COST_POLICY_ID: "price-table-1", LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION: "13000000", LUMI_ORIGINAL_OUTPUT_MICROS_PER_MILLION: "68000000",
  LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION: "1300000", LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION: "13000000", LUMI_SEARCH_MAX_COST_MICROS: "30000",
};
const CHAT: ChatJobInput = {
  jobId: "j_aaaaaaaaaaaa", auditTaskId: "chat:1", today: "2026-12-24", weekday: "周四", text: "蛋糕取好了", aboutYou: "喜欢简短", memory: [{ line: 2, text: "- 周末不排事" }],
  history: [{ role: "user", text: "周六取蛋糕" }, { role: "lumi", text: "确认后我就记下。" }], goals: [{ id: "g_aaaaaaaaaaaa", title: "办好生日会", deadline: null, context: [] }],
  todos: [{ id: "t_aaaaaaaaaaaa", title: "取蛋糕", date: "2026-12-26", time: "15:00", goalId: null }], todoTotal: 1, watches: [], watchTotal: 0, entry: null,
};
const PAGE = (day: string): string => `<html><title>花展</title><body><p>春季花展官方公告：花展开幕日期是 ${day}，地点在植物园。</p><p>门票在官网预约，每天限一千人，请提前安排时间。</p></body></html>`;

async function start(): Promise<{ bodies: string[]; model: (task: ModelTask) => ReturnType<NonNullable<SessionOptions["modelForTask"]>> }> {
  for (const name of Object.keys(process.env)) if (name.startsWith("LUMI_")) vi.stubEnv(name, undefined);
  for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(process, "on").mockReturnValue(process);
  vi.spyOn(Server.prototype, "listen").mockReturnThis();
  const bodies: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith("/chat/completions")) {
      bodies.push(`${path}\n${JSON.stringify(init?.headers)}\n${String(init?.body)}`);
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: "不是 JSON" } }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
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
  await open?.("6b5bd1b4-0000-4000-8000-000000000001");
  return {
    bodies,
    model: (task) => {
      const found = session?.modelForTask?.(task);
      if (found === undefined) throw new Error("没有拿到模型");
      return found;
    },
  };
}

const plain = (body: string): string => body.replaceAll("办完[s1]，第十七届开票时间还没公布[s2]。", "办完，第十七届开票时间还没公布。");
const hash = (bodies: readonly string[]): string => createHash("sha256").update(bodies.join("\n\n")).digest("hex").slice(0, 32);

describe("P-76 默认关着时和原来一样", () => {
  afterEach(() => {
    vi.doUnmock("../../src/cloud/http.js");
    vi.doUnmock("../../src/cloud/session.js");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([["关着", 0, OFF], ["打开", 1, ON]] as const)("AC-1: 盯数字的开关%s：对话、查资料写结论、复查比对，连同格式不对时补问的那次，请求逐字节一样", async (_name, numberEveryDays, want) => {
    const world = await start();
    const rules = parseRules(numberEveryDays === 0 ? null : JSON.stringify({ watch: { numberEveryDays } })).rules;
    const got: Record<string, { calls: number; hash: string }> = {};
    const without: Record<string, string> = {};
    const take = (name: string): void => {
      got[name] = { calls: world.bodies.length, hash: hash(world.bodies.map(withoutMore)) };
      without[name] = hash(world.bodies.map((body) => plain(withoutMore(body))));
      world.bodies.length = 0;
    };
    await runChat(CHAT, { model: world.model("complex_reasoning"), rules, trace: () => {}, now: () => NOW, maxOutputTokens: 2_000 });
    take("chat");
    let day = "2027-03-01";
    const deps = {
      model: world.model("research"), writerModel: world.model("final_writing"), recheckModel: world.model("structured_parse"), rules, trace: () => {}, now: () => NOW,
      search: { search: async () => [{ title: "春季花展官网", url: "https://flowers.example.com/a", snippet: "花展 2027-03-01" }] },
      fetchImpl: (async () => new Response(PAGE(day), { headers: { "content-type": "text/html" } })) as typeof fetch,
      resolveHost: async () => ["93.184.216.34"], lean: true, maxOutputTokens: 2_000,
    };
    const input = { jobId: "j_bbbbbbbbbbbb", watchId: "w_aaaaaaaaaaaa", query: "春季花展开幕日期", today: "2026-12-24", target: null };
    await runCheck(input, deps);
    take("check");
    const files = new Map<string, string>();
    const notes = createRecheckNotes(createFileStore("data", {
      readFileSync: (path) => {
        const text = files.get(path);
        if (text === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return text;
      },
      writeFileSync: (path, text) => void files.set(path, text),
      renameSync: (from, to) => void files.set(to, files.get(from) ?? ""),
      mkdirSync: () => {},
    }));
    const good = { complete: async () => ({ text: JSON.stringify({ answer: { outcome: "relevant", timeChange: null, body: "花展 3 月 1 日开幕[s1]" }, enough: true, nextQuery: null }), toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } }) };
    await runRecheck(input, { ...deps, writerModel: good }, notes, { outOfBudget: () => false });
    expect(world.bodies).toEqual([]);
    day = "2027-04-08";
    await runRecheck({ ...input, today: "2026-12-25" }, deps, notes, { outOfBudget: () => false });
    take("recheck");
    expect(got).toEqual({ chat: { calls: 2, hash: want.chat }, check: { calls: 2, hash: want.check }, recheck: { calls: 2, hash: want.recheck } });
    expect(without).toEqual({ ...PART_37, chat: want.chat });
  });
});
