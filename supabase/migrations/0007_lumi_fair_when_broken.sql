-- P-61: 出故障时不白扣。只换函数,不改表,也不改任何记账行;新旧应用都能用。
-- 1. 同一笔占钱重试时认得出来:自己占着的不再被算成「不够了」。
-- 2. 停用、到期的邀请占不到钱。旧应用只认原来的几种结果,所以仍返回 visitor,另加 closed。
-- 3. 过期后按预留记下的,确定没花的还能退。
-- 4. 查额度时多说两件事:正在进行的事占着多少钱,全站停用是哪一种、什么时候开始。

create or replace function public.usage_guard_facts() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('guard_type', r.error_code, 'guard_at', r.settled_at)
    from public.usage_reservations r
   where r.error_code in ('cost_overrun', 'usage_overrun')
   order by r.settled_at limit 1;
$$;

create or replace function public.reserve_usage_with_cost(
  p_day date, p_idempotency_key text, p_visitor uuid, p_scope text, p_kind text, p_task_key text,
  p_reserved_tokens bigint, p_global_limit bigint, p_visitor_limit bigint, p_background_limit bigint,
  p_trial_global_limit bigint, p_interactive_trial_limit bigint, p_visitor_trial_limit bigint,
  p_background_trial_limit bigint, p_expires_at timestamptz,
  p_reserved_cost_micros bigint, p_pricing_policy text
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_limit bigint;
  v_subject text;
  v_disabled boolean;
  v_expires_at timestamptz;
  v_existing public.usage_reservations%rowtype;
  v_retry boolean;
  v_result jsonb;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  if exists (select 1 from public.usage_reservations where error_code = 'cost_overrun') then
    return jsonb_build_object('state', 'guarded') || public.usage_guard_facts();
  end if;
  perform public.settle_expired_usage();
  select i.cost_limit_micros, i.cost_subject, i.disabled, i.expires_at
    into v_limit, v_subject, v_disabled, v_expires_at
    from public.visitors v join public.invites i on i.code = v.invite_code
   where v.id = p_visitor;
  select * into v_existing from public.usage_reservations
   where day = p_day and idempotency_key = p_idempotency_key;
  v_retry := found;
  if v_retry then
    if v_existing.status <> 'reserved' or v_existing.reserved_cost_micros is distinct from p_reserved_cost_micros
       or v_existing.pricing_policy is distinct from left(p_pricing_policy, 100) then
      return jsonb_build_object('state', 'idempotency')
        || case when v_existing.error_code = 'expired' then jsonb_build_object('reservation_id', v_existing.id) else '{}'::jsonb end;
    end if;
  else
    if v_disabled or v_expires_at <= now() then
      return jsonb_build_object('state', 'visitor', 'closed', true);
    end if;
    if v_limit is not null then
      if p_reserved_cost_micros is null or p_reserved_cost_micros <= 0
         or p_pricing_policy is null or char_length(p_pricing_policy) < 3 then
        return jsonb_build_object('state', 'pricing');
      end if;
      if public.cost_spent_micros(v_subject) + p_reserved_cost_micros > v_limit then return jsonb_build_object('state', 'cost'); end if;
    end if;
  end if;
  v_result := public.reserve_usage(
    p_day, p_idempotency_key, p_visitor, p_scope, p_kind, p_task_key, p_reserved_tokens,
    p_global_limit, p_visitor_limit, p_background_limit, p_trial_global_limit,
    p_interactive_trial_limit, p_visitor_trial_limit, p_background_trial_limit, p_expires_at
  );
  if v_result->>'state' = 'guarded' then return v_result || public.usage_guard_facts(); end if;
  if v_result->>'state' = 'reserved' and not v_retry then
    v_id := (v_result->>'reservation_id')::uuid;
    update public.usage_reservations set reserved_cost_micros = p_reserved_cost_micros,
      pricing_policy = left(p_pricing_policy, 100), cost_subject = v_subject where id = v_id;
  end if;
  return v_result;
end;
$$;

create or replace function public.release_usage(p_reservation uuid, p_error_code text, p_failure_audit jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  update public.usage_reservations
     set status = 'released', error_code = left(p_error_code, 80), actual_tokens = null, actual_cost_micros = null,
         audit = p_failure_audit - 'requestText' - 'responseText' - 'query' - 'content', settled_at = now()
   where id = p_reservation and (status = 'reserved' or (status = 'settled' and error_code = 'expired'));
end;
$$;

create or replace function public.usage_status_with_cost(
  p_day date, p_visitor uuid, p_global_limit bigint, p_visitor_limit bigint, p_background_limit bigint,
  p_trial_global_limit bigint, p_interactive_trial_limit bigint, p_visitor_trial_limit bigint,
  p_background_trial_limit bigint
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_status jsonb;
  v_guard jsonb;
  v_limit bigint;
  v_subject text;
  v_remaining bigint;
  v_held bigint;
begin
  v_status := public.usage_status(p_day, p_visitor, p_global_limit, p_visitor_limit, p_background_limit,
    p_trial_global_limit, p_interactive_trial_limit, p_visitor_trial_limit, p_background_trial_limit);
  v_guard := public.usage_guard_facts();
  if v_guard is not null then
    return v_status || v_guard || jsonb_build_object('state','global','global_remaining',0,'cost_remaining_micros',0);
  end if;
  select i.cost_limit_micros, i.cost_subject into v_limit, v_subject from public.visitors v
    join public.invites i on i.code = v.invite_code where v.id = p_visitor;
  if v_limit is null then return v_status; end if;
  v_remaining := greatest(v_limit - public.cost_spent_micros(v_subject), 0);
  select coalesce(sum(reserved_cost_micros), 0) into v_held from public.usage_reservations
   where cost_subject = v_subject and status = 'reserved' and expires_at > now();
  return v_status || jsonb_build_object(
    'state', case when v_remaining = 0 and v_held = 0 then 'visitor' else v_status->>'state' end,
    'cost_limit_micros', v_limit, 'cost_remaining_micros', v_remaining, 'cost_held_micros', v_held
  );
end;
$$;

revoke all on function public.usage_guard_facts() from public, anon, authenticated;
grant execute on function public.usage_guard_facts() to service_role;
