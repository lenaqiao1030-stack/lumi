import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { answer, draft, hit, materialUrls, pageHtml, TOPICS } from "../helpers/briefing-kit.js";

vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));

/** 把真正的线上入口从头跑一遍：假数据库、假搜索、假网页、假模型，没有任何真实请求 */
const ENV: Record<string, string> = {
  TZ: "Asia/Shanghai", PORT: "0",
  SUPABASE_URL: "https://db.example", SUPABASE_SECRET_KEY: "sb_secret_test_value_0000",
  LUMI_LLM_API_KEY: "test-llm-key", LUMI_LLM_MODEL: "m", LUMI_LLM_BASE_URL: "https://model.example/v1", LUMI_LLM_REASONING_EFFORT: "high",
  LUMI_SEARCH_API_KEY: "test-search-key", LUMI_SEARCH_BASE_URL: "https://search.example/v1",
  LUMI_DAILY_TOKENS: "1400000", LUMI_TRIAL_TOTAL_TOKENS: "2000000", LUMI_COST_POLICY_ID: "test-2026-12-23", LUMI_SEARCH_MAX_COST_MICROS: "30000",
  LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION: "13000000", LUMI_ORIGINAL_OUTPUT_MICROS_PER_MILLION: "68000000",
  LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION: "1300000", LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION: "13000000",
  // 北京零点，任何时候跑都已经过了
  LUMI_BRIEFING_UTC_HOUR: "16",
};

describe("P-50 线上入口", () => {
  const before = { ...process.env };
  const logs: string[] = [];
  beforeAll(() => {
    Object.assign(process.env, ENV);
    vi.spyOn(process.stdout, "write").mockImplementation((text) => {
      logs.push(String(text));
      return true;
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const name of Object.keys(ENV)) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  });

  it("AC-7: 启动后过了钟点就写一次：3 次搜索、1 次模型、低档思考、6000 输出上限，存进数据库", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fake = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
      const url = String(input);
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      calls.push({ url, body });
      if (url.includes("/rpc/claim_shared_report")) return Response.json(true);
      if (url.includes("/rpc/briefing_budget_status")) return Response.json({
        state: "available", period: "2026-12", spent_micros: 100_000, held_micros: 0, remaining_micros: 9_900_000,
      });
      if (url.includes("/rpc/reserve_usage_with_cost")) return Response.json({ state: "reserved", reservation_id: "3f1c2b6a-9d4e-4f7a-8b1c-2d3e4f5a6b7c" });
      if (url.includes("/rpc/purge_visitors")) return Response.json(0);
      if (url.includes("/rpc/")) return new Response(null, { status: 204 });
      if (url.includes("/rest/v1/shared_reports")) return Response.json([]);
      if (url.endsWith("/tools/search")) return Response.json({ search_results: TOPICS.map((_, index) => ({ title: hit(index).title, url: hit(index).url, snippet: hit(index).snippet })) });
      if (url.endsWith("/chat/completions")) {
        const [, user] = body.messages as { content: string }[];
        const { text, usage } = answer(draft(materialUrls(user?.content ?? ""), { cards: 4 }));
        return Response.json({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens } });
      }
      return new Response(pageHtml(new URL(url).hostname), { headers: { "content-type": "text/html" } });
    };
    vi.stubGlobal("fetch", fake);
    await import("../../src/cloud/main.js");
    const to = (part: string) => calls.filter((call) => call.url.includes(part));
    await vi.waitFor(() => expect(to("/rpc/finish_shared_report")).toHaveLength(1), 5000);

    expect(to("/tools/search")).toHaveLength(3);
    expect(to("/tools/search")[0]?.body).toMatchObject({ limit: 20, include_content: false });
    const [model, ...more] = to("/chat/completions");
    expect(more).toHaveLength(0);
    expect(model?.body).toMatchObject({ reasoning_effort: "low", max_completion_tokens: 6000 });
    expect(Buffer.byteLength(JSON.stringify(model?.body))).toBeLessThanOrEqual(23_000);
    expect(to("/rpc/finish_shared_report")[0]?.body).toMatchObject({ p_status: "ready", p_error_code: null });
    const claimed = to("/rpc/claim_shared_report")[0]?.body ?? {};
    expect(claimed.p_day).toBe(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date()));
    const reserved = to("/rpc/reserve_usage_with_cost").map((call) => Number(call.body.p_reserved_cost_micros));
    expect(reserved.reduce((sum, value) => sum + value, 0)).toBeLessThanOrEqual(800_000);
    const line = logs.find((text) => text.includes("早报已生成")) ?? "";
    expect(line).toContain("run_id");
    expect(line).toMatch(/搜索 3 次.*读到 8\/8 页，模型 1 次.*约 0\.372 元/);
    expect(logs.join("")).not.toMatch(/test-llm-key|test-search-key|sb_secret/);
    expect(logs.find((text) => text.includes("cloud_config"))).toMatch(/briefing_monthly_limit_micros.*10000000.*briefing_first_round_micros.*797000/);
  });
});
