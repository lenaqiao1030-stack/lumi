import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("P-43 句数原子预留迁移", () => {
  const up = readFileSync(join(process.cwd(), "supabase/migrations/0005_lumi_message_reservations.sql"), "utf8");
  const down = readFileSync(join(process.cwd(), "supabase/rollback/0005_lumi_message_reservations.sql"), "utf8");
  it("AC-12: 按访客和请求键唯一、锁访客、幂等确认和释放", () => {
    expect(up).toContain("primary key(visitor_id, request_key)");
    expect(up).toContain("for update of v");
    expect(up).toContain("and status='reserved'");
    expect(up).toContain("messages_used=messages_used+1");
    expect(up).not.toContain("security definer");
  });
  it("AC-12: 回退不删除句数和用户历史", () => {
    expect(down).not.toContain("drop table");
    expect(down).not.toContain("delete from");
  });
});
