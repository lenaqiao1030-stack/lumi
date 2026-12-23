import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("P-43 本人单邀请 3 元全周期金额迁移", () => {
  const up = readFileSync(join(process.cwd(), "supabase/migrations/0004_lumi_personal_money_cap.sql"), "utf8");
  const down = readFileSync(join(process.cwd(), "supabase/rollback/0004_lumi_personal_money_cap.sql"), "utf8");
  it("AC-13: 只对带 cost_limit 的身份启用且调用前在同一全局锁预留", () => {
    expect(up).toContain("cost_limit_micros");
    expect(up).toContain("cost_subject = 'owner-trial-v1'");
    expect(up).toContain("pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0))");
    expect(up).toContain("public.cost_spent_micros(v_subject) + p_reserved_cost_micros > v_limit");
    expect(up).toContain("return jsonb_build_object('state', 'pricing')");
    expect(up).toContain("return jsonb_build_object('state', 'cost')");
    expect(up).not.toContain("security definer");
  });
  it("AC-13: 花掉的钱记在邀请名下，过期没结算的按预留上界算，删数据或重启都不会还回来", () => {
    expect(up).toContain("pricing_policy = left(p_pricing_policy, 100), cost_subject = v_subject");
    expect(up).toContain("set status = 'settled', actual_tokens = reserved_tokens, actual_cost_micros = reserved_cost_micros");
    expect(up).toContain("from public.usage_reservations where cost_subject = p_subject");
    expect(up).toContain("check (cost_limit_micros is null or cost_subject is not null)");
  });
  it("AC-13: 回退保留金额、邀请和用户数据", () => {
    expect(down).not.toContain("drop table");
    expect(down).not.toContain("drop column");
    expect(down).not.toContain("delete from");
  });
});
