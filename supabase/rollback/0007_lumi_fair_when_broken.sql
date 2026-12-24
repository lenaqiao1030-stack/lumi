-- 回到 0006：三个函数换回 0002、0004 的版本，去掉 0007 新加的一个。只换函数，不改任何记账行，账一分不差。
-- 应用不用先退：P-61 的应用在 0006 上照常能用，只是少了「占着的钱」和停用的原因，停用的邀请要等会话收起才停。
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
  v_existing public.usage_reservations%rowtype;
  v_result jsonb;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  if exists (select 1 from public.usage_reservations where error_code = 'cost_overrun') then
    return jsonb_build_object('state', 'guarded');
  end if;
  perform public.settle_expired_usage();
  select i.cost_limit_micros, i.cost_subject into v_limit, v_subject
    from public.visitors v join public.invites i on i.code = v.invite_code
   where v.id = p_visitor;
  select * into v_existing from public.usage_reservations
   where day = p_day and idempotency_key = p_idempotency_key;
  if found and (v_existing.reserved_cost_micros is distinct from p_reserved_cost_micros
                or v_existing.pricing_policy is distinct from p_pricing_policy) then
    return jsonb_build_object('state', 'idempotency');
  end if;
  if v_limit is not null then
    if p_reserved_cost_micros is null or p_reserved_cost_micros <= 0
       or p_pricing_policy is null or char_length(p_pricing_policy) < 3 then
      return jsonb_build_object('state', 'pricing');
    end if;
    if public.cost_spent_micros(v_subject) + p_reserved_cost_micros > v_limit then return jsonb_build_object('state', 'cost'); end if;
  end if;
  v_result := public.reserve_usage(
    p_day, p_idempotency_key, p_visitor, p_scope, p_kind, p_task_key, p_reserved_tokens,
    p_global_limit, p_visitor_limit, p_background_limit, p_trial_global_limit,
    p_interactive_trial_limit, p_visitor_trial_limit, p_background_trial_limit, p_expires_at
  );
  if v_result->>'state' = 'reserved' then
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
     set status = 'released', error_code = left(p_error_code, 80),
         audit = p_failure_audit - 'requestText' - 'responseText' - 'query' - 'content', settled_at = now()
   where id = p_reservation and status = 'reserved';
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
  v_limit bigint;
  v_subject text;
  v_remaining bigint;
begin
  v_status := public.usage_status(p_day, p_visitor, p_global_limit, p_visitor_limit, p_background_limit,
    p_trial_global_limit, p_interactive_trial_limit, p_visitor_trial_limit, p_background_trial_limit);
  if exists (select 1 from public.usage_reservations where error_code = 'cost_overrun') then
    return v_status || jsonb_build_object('state','global','global_remaining',0,'cost_remaining_micros',0);
  end if;
  select i.cost_limit_micros, i.cost_subject into v_limit, v_subject from public.visitors v
    join public.invites i on i.code = v.invite_code where v.id = p_visitor;
  if v_limit is null then return v_status; end if;
  v_remaining := greatest(v_limit - public.cost_spent_micros(v_subject), 0);
  return v_status || jsonb_build_object(
    'state', case when v_remaining = 0 then 'visitor' else v_status->>'state' end,
    'cost_limit_micros', v_limit, 'cost_remaining_micros', v_remaining
  );
end;
$$;

drop function if exists public.usage_guard_facts();
