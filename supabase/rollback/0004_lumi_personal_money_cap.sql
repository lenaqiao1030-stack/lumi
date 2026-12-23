-- 先关闭真实模式并回退应用。保留金额列和账本证据，不删除邀请或用户数据。
revoke all on function public.create_personal_cost_invite(text,integer,timestamptz,bigint) from public, anon, authenticated, service_role;
revoke all on function public.usage_status_with_cost(date,uuid,bigint,bigint,bigint,bigint,bigint,bigint,bigint) from public, anon, authenticated, service_role;
revoke all on function public.reserve_usage_with_cost(date,text,uuid,text,text,text,bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint,timestamptz,bigint,text)
  from public, anon, authenticated, service_role;
drop function if exists public.cost_spent_micros(text);
drop function if exists public.create_personal_cost_invite(text,integer,timestamptz,bigint);
drop function if exists public.usage_status_with_cost(date,uuid,bigint,bigint,bigint,bigint,bigint,bigint,bigint);
drop function if exists public.reserve_usage_with_cost(date,text,uuid,text,text,text,bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint,timestamptz,bigint,text);
