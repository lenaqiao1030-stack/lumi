import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ANSWERED_MAX, SAID_MAX, WRONG_REASONS } from "../../src/schemas/feedback.js";

const read = (path: string): string => readFileSync(join(process.cwd(), "supabase", path), "utf8");

describe("P-75 数据库 0008", () => {
  const up = read("migrations/0008_lumi_online_metrics.sql");
  const down = read("rollback/0008_lumi_online_metrics.sql");
  const table = (name: string): string => new RegExp(`create table if not exists public\\.${name} \\(([\\s\\S]*?)\\n\\);`).exec(up)?.[1] ?? "";

  it("AC-14: 每天那张表里没有文字；两张表都跟着访客一起删", () => {
    expect(table("visitor_days")).not.toMatch(/\b(text|jsonb?|varchar)\b/);
    for (const name of ["visitor_days", "reply_feedback"]) expect(table(name)).toContain("references public.visitors (id) on delete cascade");
  });

  it("AC-14: 只给服务角色；不动已有的表", () => {
    for (const name of ["visitor_days", "reply_feedback"]) expect(up).toContain(`alter table public.${name} enable row level security`);
    expect(up).toContain("revoke all on public.visitor_days, public.reply_feedback from public, anon, authenticated");
    expect(up).toContain("revoke all on public.online_metrics from public, anon, authenticated");
    expect(up).toContain("security_invoker = true");
    expect(up).not.toMatch(/security definer|drop |truncate|delete from|alter table public\.(?!visitor_days|reply_feedback)/);
  });

  it("AC-14: 字数和原因跟程序里一致", () => {
    expect(up).toContain(`char_length(said) <= ${String(SAID_MAX)}`);
    expect(up).toContain(`char_length(answered) <= ${String(ANSWERED_MAX)}`);
    expect(up).toContain(`reason in (${WRONG_REASONS.map((reason) => `'${reason}'`).join(", ")})`);
  });

  it("AC-15: 六个指标都在，每个比例带分子分母", () => {
    for (const name of ["采纳率", "重说率", "主动触达精确率", "请求失败率", "次日留存", "升级率"]) expect(up).toMatch(new RegExp(`' / ' \\|\\| .*as "${name}"`));
    for (const name of ["端到端时延_P50_毫秒", "端到端时延_P90_毫秒", "单轮成本"]) expect(up).toContain(`as "${name}"`);
  });

  it("AC-16: 回滚只去掉视图和函数，不删数据", () => {
    const run = down.split("\n").filter((line) => !line.startsWith("--")).join("\n");
    expect(run).toContain("drop view if exists public.online_metrics");
    expect(run).not.toMatch(/drop table|delete|truncate/);
  });
});

describe("P-78 数据库 0009", () => {
  const view = (sql: string): string => sql.slice(sql.indexOf("create or replace view public.online_metrics"));
  const old = view(read("migrations/0008_lumi_online_metrics.sql"));
  const up = read("migrations/0009_lumi_paid_turns.sql");
  const down = read("rollback/0009_lumi_paid_turns.sql");
  const code = (sql: string): string => sql.split("\n").filter((line) => !line.startsWith("--")).join("\n").trim();

  it("AC-14: 单轮成本的分母只数花过钱的对话轮次；视图的其他部分一字不变", () => {
    const paid = "filter (where c.task_key like 'chat:%' and c.micros > 0) as turns_paid";
    expect(view(up)).toContain(paid);
    expect(view(up).replace(paid, "filter (where c.task_key like 'chat:%') as turns_paid")).toBe(old);
  });

  it("AC-14: 只重建视图，权限和 0008 一样；回退就是 0008 的那个视图", () => {
    for (const sql of [up, down]) {
      expect(code(sql).startsWith("create or replace view public.online_metrics with (security_invoker = true) as")).toBe(true);
      expect(code(sql).endsWith("revoke all on public.online_metrics from public, anon, authenticated;\ngrant select on public.online_metrics to service_role;")).toBe(true);
      expect(code(sql).match(/;/g)).toHaveLength(3);
    }
    expect(view(down)).toBe(old);
  });
});
