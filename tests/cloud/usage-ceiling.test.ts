import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelClient, ModelUsage } from "../../src/agent/index.js";
import { createBudget } from "../../src/cloud/budget.js";
import { createMemoryDb, type CloudDb, type UsageAudit } from "../../src/cloud/db.js";
import type { MoneyCostPolicy } from "../../src/billing/cost.js";
import { NOW } from "../helpers/cloud-harness.js";

const ID = "3f1c2b6a-9d4e-4f7a-8b1c-2d3e4f5a6b7c";
const POLICY: MoneyCostPolicy = {
  id: "test-price",
  models: { original: { modelId: "m", cacheTtl: null, inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 1_000_000, cachedInputMicrosPerMillion: 1_000_000, cacheWriteMicrosPerMillion: 1_000_000 } },
  searchMaxMicros: 10,
};
const request = (): Parameters<ModelClient["complete"]>[0] => ({ system: "", messages: [], tools: [], signal: new AbortController().signal });

/** 请求 100,000 字节、输出上限 1,000：预留 51,000，天花板 101,000 */
function setup(usage: ModelUsage, old = false) {
  const db = createMemoryDb([]);
  const audits: UsageAudit[] = [];
  const settleUsage: CloudDb["settleUsage"] = async (id, audit) => {
    audits.push(audit);
    await db.settleUsage(id, old ? { ...audit, ceilingTokens: undefined, ceilingCostMicros: undefined } : audit);
  };
  const budget = createBudget({ db: { ...db, settleUsage }, dailyTokens: 1_000_000, modelMaxOutputTokens: 1_000, moneyCostPolicy: POLICY, now: () => NOW });
  const raw: ModelClient = { requestBytes: () => 100_000, complete: async () => ({ text: "好", toolCalls: [], usage }) };
  return { audits, budget, model: budget.wrapModelAttempt(ID, "interactive", "original", raw, { modelId: "m" }) };
}

describe("P-57 超过预留不等于停用", () => {
  it("AC-2: 实际超过预留、没超过天花板：按实记账，天花板一起记下，后面照常能用", async () => {
    const { audits, budget, model } = setup({ inputTokens: 80_000, outputTokens: 500 });
    await model.complete(request());
    expect(audits[0]).toMatchObject({ actualTokens: 80_500, actualCostMicros: 80_500, ceilingTokens: 101_000, ceilingCostMicros: 101_000 });
    expect((await budget.status(ID, "interactive")).visitorRemaining).toBe(1_000_000 - 80_500);
    await expect(model.complete(request())).resolves.toMatchObject({ text: "好" });
  });

  it("AC-3: 实际超过天花板：照旧停掉全站付费调用", async () => {
    const { model } = setup({ inputTokens: 150_000, outputTokens: 500 });
    await model.complete(request());
    await expect(model.complete(request())).rejects.toMatchObject({ reason: "guarded" });
  });

  it("AC-3: 不传天花板时，超过预留就停用，和以前一样", async () => {
    const { model } = setup({ inputTokens: 80_000, outputTokens: 500 }, true);
    await model.complete(request());
    await expect(model.complete(request())).rejects.toMatchObject({ reason: "guarded" });
  });

  it("AC-5: 一个客户端可以有自己的输出上限，不被全站上限压低，单次请求也不能超过它", async () => {
    const asked: (number | undefined)[] = [];
    const raw: ModelClient = { complete: async (input) => {
      asked.push(input.maxOutputTokens);
      return { text: "好", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
    } };
    const budget = createBudget({ db: createMemoryDb([]), dailyTokens: 1_000_000, modelMaxOutputTokens: 4_096, now: () => NOW });
    const briefing = budget.wrapModelAttempt(null, "background", "original", raw, { maxOutputTokens: 6_000 });
    const chat = budget.wrapModelAttempt(ID, "interactive", "original", raw);
    for (const model of [briefing, chat]) {
      await model.complete({ ...request(), maxOutputTokens: 6_000 });
      await model.complete({ ...request(), maxOutputTokens: 99_999 });
      await model.complete(request());
    }
    expect(asked).toEqual([6_000, 6_000, 6_000, 4_096, 4_096, 4_096]);
  });
});

describe("P-57 线上入口的输出上限", () => {
  afterEach(() => {
    vi.doUnmock("../../src/cloud/budget.js");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([[undefined, 4_096], ["12000", 12_000]])("AC-5: 变量填 %s 时全站上限是 %d，早报始终是自己的 6000", async (value, expected) => {
    for (const name of Object.keys(process.env)) if (name.startsWith("LUMI_")) vi.stubEnv(name, undefined);
    for (const [name, text] of Object.entries({
      SUPABASE_URL: "https://db.example.com", SUPABASE_SECRET_KEY: "test-database-secret-000000", LUMI_LLM_API_KEY: "k", LUMI_LLM_MODEL: "m",
      LUMI_LLM_BASE_URL: "https://model.example.com/v1", LUMI_SEARCH_API_KEY: "k", LUMI_SEARCH_BASE_URL: "https://search.example.com/v1",
      LUMI_DAILY_TOKENS: "1200000", LUMI_MODEL_MAX_OUTPUT_TOKENS: value,
    })) vi.stubEnv(name, text);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process, "on").mockReturnValue(process);
    vi.spyOn(Server.prototype, "listen").mockReturnThis();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(0)));
    vi.resetModules();
    const seen: { site?: number; briefing?: number } = {};
    vi.doMock("../../src/cloud/budget.js", async (original) => {
      const real = await original<typeof import("../../src/cloud/budget.js")>();
      return { ...real, createBudget: (options: Parameters<typeof createBudget>[0]) => {
        seen.site = options.modelMaxOutputTokens;
        const budget = real.createBudget(options);
        return { ...budget, wrapModelAttempt: (...args: Parameters<typeof budget.wrapModelAttempt>) => {
          if (args[1] === "background") seen.briefing = args[4]?.maxOutputTokens;
          return budget.wrapModelAttempt(...args);
        } };
      } };
    });
    await import("../../src/cloud/main.js");
    expect(seen).toEqual({ site: expected, briefing: 6_000 });
  });
});

describe("P-57 迁移 0006", () => {
  const read = (path: string): string => readFileSync(join(process.cwd(), "supabase", path), "utf8");
  const up = read("migrations/0006_lumi_usage_ceiling.sql");
  const down = read("rollback/0006_lumi_usage_ceiling.sql");
  const settle = (sql: string): string => /create or replace function public\.settle_usage[\s\S]*?\n\$\$;/.exec(sql)?.[0] ?? "";

  it("AC-6: 签名不变，不传天花板时预留就是天花板；序列不给网页角色", () => {
    expect(settle(up)).toContain("settle_usage(p_reservation uuid, p_audit jsonb)");
    expect(up).toContain("greatest(v_reserved, coalesce((p_audit->>'ceilingTokens')::bigint, v_reserved))");
    expect(up).toContain("greatest(v_reserved_cost, coalesce((p_audit->>'ceilingCostMicros')::bigint, v_reserved_cost))");
    expect(up).toContain("revoke all on sequence public.usage_guard_incidents_generation_seq from public, anon, authenticated");
    expect(up).not.toContain("security definer");
  });

  it("AC-6: 回退把 settle_usage 原样换回 0004 的版本，不动记账行", () => {
    expect(settle(down)).toBe(settle(read("migrations/0004_lumi_personal_money_cap.sql")));
    expect(down.replace(settle(down), "")).not.toMatch(/drop |delete |update |truncate /);
  });
});
