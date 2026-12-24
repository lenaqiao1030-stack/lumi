import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(join(process.cwd(), "supabase", path), "utf8");
const body = (sql: string, name: string): string => {
  const at = sql.indexOf(`create or replace function public.${name}(`);
  return sql.slice(at, sql.indexOf("\n$$;", at));
};

describe("P-61 数据库 0007", () => {
  const up = read("migrations/0007_lumi_fair_when_broken.sql");
  const down = read("rollback/0007_lumi_fair_when_broken.sql");

  it("AC-11: 只换函数，不改表、不改账；新函数只给服务角色", () => {
    for (const sql of [up, down]) expect(sql).not.toMatch(/alter table|drop table|truncate|delete from|security definer/);
    expect(up).toContain("revoke all on function public.usage_guard_facts() from public, anon, authenticated");
    expect(up).toContain("grant execute on function public.usage_guard_facts() to service_role");
  });

  it("AC-7: 停用和到期在占钱那一步拦住；旧应用不认识的新结果一个也不返回", () => {
    const reserve = body(up, "reserve_usage_with_cost");
    expect(reserve).toContain("if v_disabled or v_expires_at <= now() then");
    const states = [...reserve.matchAll(/'state', '([a-z]+)'/g)].map((match) => match[1]);
    const known = ["reserved", "global", "visitor", "background", "idempotency", "guarded", "cost", "pricing"];
    expect(states.filter((state) => !known.includes(state ?? ""))).toEqual([]);
  });

  it("AC-11: 回退是原来的函数，一字不差", () => {
    const [m2, m4] = [read("migrations/0002_lumi_trial_scale.sql"), read("migrations/0004_lumi_personal_money_cap.sql")];
    expect(body(down, "reserve_usage_with_cost")).toBe(body(m4, "reserve_usage_with_cost"));
    expect(body(down, "usage_status_with_cost")).toBe(body(m4, "usage_status_with_cost"));
    expect(body(down, "release_usage")).toBe(body(m2, "release_usage"));
    expect(down).toContain("drop function if exists public.usage_guard_facts()");
  });
});
