import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("全站早报月预算数据库迁移", () => {
  const up = readFileSync(join(process.cwd(), "supabase/migrations/0010_lumi_briefing_monthly_budget.sql"), "utf8");
  const down = readFileSync(join(process.cwd(), "supabase/rollback/0010_lumi_briefing_monthly_budget.sql"), "utf8");

  it("10 元上限、旧 daily 与新 briefing 都按自然月实时归属，未知旧账 fail-closed", () => {
    expect(up).toContain("10000000");
    expect(up).toContain("task_key ~ '^(daily|briefing):");
    expect(up).toContain("briefing_legacy_cost_reconciliations");
    expect(up).toContain("return jsonb_build_object('state', 'pricing')");
    expect(up).toContain("v_total + p_reserved_cost_micros > 10000000");
    expect(up).toContain("p_task_key ~ '^daily:");
  });

  it("新早报只退出旧累计池，仍受每日 token、全站事故和人民币原子锁保护", () => {
    expect(up).toContain("v_monthly_briefing");
    expect(up).toContain("v_global + p_reserved_tokens > p_global_limit");
    expect(up).toContain("v_background + p_reserved_tokens > p_background_limit");
    expect(up).toContain("error_code in ('usage_overrun', 'cost_overrun')");
    expect(up.match(/pg_advisory_xact_lock\(hashtextextended\('lumi-usage-global', 0\)\)/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
  });

  it("复试保留后续天数的日均首轮机会，回退不删账且 fail-closed", () => {
    expect(up).toContain("p_task_key like '%:retry'");
    expect(up).toContain("v_future_reserve");
    expect(down).toContain("'state', 'pricing'");
    expect(down).not.toMatch(/drop table|delete from|truncate/);
  });

  it("旧账核对只允许 service role，按月份和审计引用双重去重", () => {
    expect(up).toContain("period date primary key");
    expect(up).toContain("evidence_ref text not null unique");
    expect(up).toContain("briefing_legacy_reconciliation_conflict");
    expect(up).toContain("grant execute on function public.reconcile_briefing_legacy_cost(date, bigint, text) to service_role");
    expect(up).not.toContain("security definer");
    expect(up).toContain("cost_micros > 0");
    expect(up).toContain("p_cost_micros <= 0");
  });
});
