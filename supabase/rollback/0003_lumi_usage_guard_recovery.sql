-- 安全回退：先关闭真实模式并回退应用。本脚本不删除事故或核账历史。
-- 重新打开全部事故，使 0002 的永久保护恢复；之后移除人工恢复入口。

select pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));

update public.usage_guard_incidents set status = 'open', reconciled_at = null
 where status = 'reconciled';
update public.usage_reservations r set error_code = 'usage_overrun'
 where exists (select 1 from public.usage_guard_incidents i where i.reservation_id = r.id);

revoke all on function public.recover_usage_guard(bigint, text, date, bigint, bigint, bigint, bigint, bigint, bigint, bigint)
  from public, anon, authenticated, service_role;
drop function if exists public.recover_usage_guard(bigint, text, date, bigint, bigint, bigint, bigint, bigint, bigint, bigint);
