import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("P-43 usage guard 人工恢复迁移", () => {
  const up = readFileSync(join(process.cwd(), "supabase/migrations/0003_lumi_usage_guard_recovery.sql"), "utf8");
  const down = readFileSync(join(process.cwd(), "supabase/rollback/0003_lumi_usage_guard_recovery.sql"), "utf8");

  it("AC-15: 只向 service_role 暴露恢复入口并保留 append-only 事故证据", () => {
    expect(up).toContain("create table if not exists public.usage_guard_incidents");
    expect(up).toContain("enable row level security");
    expect(up).toContain("grant execute on function public.recover_usage_guard");
    expect(up).toContain("to service_role");
    expect(up).toContain("stale_guard_confirmation");
    expect(up).toContain("usage_still_in_flight");
    expect(up).toContain("confirmed_budget_has_no_remaining_capacity");
    expect(up).not.toContain("security definer");
  });

  it("AC-15: 回退只恢复 fail-closed，不删事故、预留或费用历史", () => {
    expect(down).toContain("set error_code = 'usage_overrun'");
    expect(down).not.toContain("drop table");
    expect(down).not.toContain("delete from");
    expect(down).not.toContain("truncate");
  });
});
