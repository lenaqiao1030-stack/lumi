-- 安全回退：先关闭 LUMI_BRIEFING_UTC_HOUR，再回退应用。
-- 不删除或改写任何早报费用历史、旧账核对证据；旧 daily:* 仍由 0010 的占款函数保守拒绝。
-- 如误在新应用仍运行时执行本文件，首轮预检会 fail-closed，不会继续付费。

create or replace function public.briefing_budget_status(
  p_day date,
  p_first_round_micros bigint
) returns jsonb
language sql security invoker set search_path = '' as $$
  select jsonb_build_object(
    'state', 'pricing',
    'period', to_char(p_day, 'YYYY-MM'),
    'spent_micros', 0,
    'held_micros', 0,
    'remaining_micros', 0
  );
$$;

revoke all on function public.briefing_budget_status(date, bigint) from public, anon, authenticated;
grant execute on function public.briefing_budget_status(date, bigint) to service_role;
