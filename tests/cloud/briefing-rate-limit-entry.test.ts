import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { answer, draft, hit, materialUrls, pageHtml, TOPICS } from "../helpers/briefing-kit.js";

vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));

const ENV: Record<string, string> = {
  TZ: "Asia/Shanghai", PORT: "0",
  SUPABASE_URL: "https://db.example", SUPABASE_SECRET_KEY: "sb_secret_test_value_0000",
  LUMI_LLM_API_KEY: "test-llm-key", LUMI_LLM_MODEL: "m", LUMI_LLM_BASE_URL: "https://model.example/v1",
  LUMI_SEARCH_API_KEY: "test-search-key", LUMI_SEARCH_BASE_URL: "https://search.example/v1",
  LUMI_DAILY_TOKENS: "1400000", LUMI_TRIAL_TOTAL_TOKENS: "2000000", LUMI_COST_POLICY_ID: "test-2026-12-23", LUMI_SEARCH_MAX_COST_MICROS: "30000",
  LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION: "13000000", LUMI_ORIGINAL_OUTPUT_MICROS_PER_MILLION: "68000000",
  LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION: "1300000", LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION: "13000000",
  LUMI_BRIEFING_UTC_HOUR: "16",
};

describe("真实早报装配的物理外呼边界", () => {
  const before = { ...process.env };
  beforeAll(() => {
    Object.assign(process.env, ENV);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
  });
  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const name of Object.keys(ENV)) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  });

  it("早报搜索和模型首次 429 后即使下一响应成功也各不自动重发，失败按整包结算", async () => {
    const calls: { url: string; body: Record<string, unknown>; redirect: RequestRedirect | undefined }[] = [];
    let searches = 0;
    let models = 0;
    const fake = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
      const url = String(input);
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      calls.push({ url, body, redirect: init.redirect });
      if (url.includes("/rpc/claim_shared_report")) return Response.json(true);
      if (url.includes("/rpc/briefing_budget_status")) return Response.json({
        state: "available", period: "2026-12", spent_micros: 0, held_micros: 0, remaining_micros: 10_000_000,
      });
      if (url.includes("/rpc/reserve_usage_with_cost")) return Response.json({ state: "reserved", reservation_id: "3f1c2b6a-9d4e-4f7a-8b1c-2d3e4f5a6b7c" });
      if (url.includes("/rpc/purge_visitors")) return Response.json(0);
      if (url.includes("/rpc/")) return new Response(null, { status: 204 });
      if (url.includes("/rest/v1/shared_reports")) return Response.json([]);
      if (url.endsWith("/tools/search")) {
        searches += 1;
        if (searches === 1) return Response.json({ error: { type: "rate_limit_reached_error" } }, { status: 429, headers: { "retry-after": "0" } });
        return Response.json({ search_results: TOPICS.map((_, index) => ({ title: hit(index).title, url: hit(index).url, snippet: hit(index).snippet })) });
      }
      if (url.endsWith("/chat/completions")) {
        models += 1;
        if (models === 1) return Response.json({ error: { type: "rate_limit_reached_error" } }, { status: 429, headers: { "retry-after": "0" } });
        const [, user] = body.messages as { content: string }[];
        const { text, usage } = answer(draft(materialUrls(user?.content ?? ""), { cards: 4 }));
        return Response.json({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens } });
      }
      return new Response(pageHtml(new URL(url).hostname), { headers: { "content-type": "text/html" } });
    };
    vi.stubGlobal("fetch", fake);
    await import("../../src/cloud/main.js");
    const to = (part: string) => calls.filter((call) => call.url.includes(part));
    await vi.waitFor(() => expect(to("/rpc/finish_shared_report")).toHaveLength(1), 5_000);

    expect(searches).toBe(3);
    expect(models).toBe(1);
    expect(to("/tools/search").map((call) => call.redirect)).toEqual(["error", "error", "error"]);
    expect(to("/chat/completions").map((call) => call.redirect)).toEqual(["error"]);
    expect(to("/rpc/finish_shared_report")[0]?.body).toMatchObject({ p_status: "failed", p_error_code: "model_error" });
    expect(to("/rpc/settle_usage")).toHaveLength(1);
  });
});
