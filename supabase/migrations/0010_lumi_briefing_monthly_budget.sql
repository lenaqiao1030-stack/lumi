-- 全站共享早报按北京时间自然月独享 10 元（10,000,000 整数微元）。
-- 旧 daily:* 记录只用于历史归属；迁移后旧应用的新外呼保守拒绝，直到新应用改用 briefing:*。

create index if not exists usage_reservations_briefing_month_idx
  on public.usage_reservations (task_key, status)
  where scope = 'background' and (task_key like 'daily:%' or task_key like 'briefing:%');

-- 旧 daily_usage 只有混合 token，没有早报人民币归属。开通月必须由运维用审计依据补一个保守金额；
-- period 主键与 evidence_ref 唯一约束保证同一旧账只算一次。新月份没有旧 daily_usage 时无需人工操作。
create table if not exists public.briefing_legacy_cost_reconciliations (
  period date primary key check (period = date_trunc('month', period)::date),
  cost_micros bigint not null check (cost_micros > 0),
  evidence_ref text not null unique check (char_length(trim(evidence_ref)) between 3 and 200),
  created_at timestamptz not null default now()
);
alter table public.briefing_legacy_cost_reconciliations enable row level security;
revoke all on public.briefing_legacy_cost_reconciliations from public, anon, authenticated;
grant all on public.briefing_legacy_cost_reconciliations to service_role;

create or replace function public.reconcile_briefing_legacy_cost(
  p_period date,
  p_cost_micros bigint,
  p_evidence_ref text
) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  if p_period <> date_trunc('month', p_period)::date or p_cost_micros <= 0
     or char_length(trim(p_evidence_ref)) < 3 or char_length(p_evidence_ref) > 200 then
    raise exception 'invalid_briefing_legacy_reconciliation';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  insert into public.briefing_legacy_cost_reconciliations(period, cost_micros, evidence_ref)
  values (p_period, p_cost_micros, trim(p_evidence_ref))
  on conflict (period) do nothing;
  if found then return true; end if;
  if exists (
    select 1 from public.briefing_legacy_cost_reconciliations
     where period = p_period and cost_micros = p_cost_micros and evidence_ref = trim(p_evidence_ref)
  ) then return false; end if;
  raise exception 'briefing_legacy_reconciliation_conflict';
end;
$$;

create or replace function public.briefing_budget_status(
  p_day date,
  p_first_round_micros bigint
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_period text := to_char(p_day, 'YYYY-MM');
  v_unknown boolean;
  v_spent bigint;
  v_held bigint;
  v_remaining bigint;
  v_legacy bigint;
begin
  if p_first_round_micros <= 0 then raise exception 'invalid_first_round_cost'; end if;
  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  perform public.settle_expired_usage();
  select coalesce(bool_or(
           (status = 'reserved' and reserved_cost_micros is null)
           or (status = 'settled' and actual_cost_micros is null and reserved_cost_micros is null)
         ), false),
         coalesce(sum(case when status = 'settled' then coalesce(actual_cost_micros, reserved_cost_micros) else 0 end), 0),
         coalesce(sum(case when status = 'reserved' then reserved_cost_micros else 0 end), 0)
    into v_unknown, v_spent, v_held
    from public.usage_reservations
   where scope = 'background'
     and status in ('reserved', 'settled')
     and task_key ~ '^(daily|briefing):[0-9]{4}-[0-9]{2}-[0-9]{2}(:|$)'
     and substring(task_key from '^[a-z]+:([0-9]{4}-[0-9]{2})') = v_period;
  select r.cost_micros into v_legacy
    from public.briefing_legacy_cost_reconciliations r
   where r.period = date_trunc('month', p_day)::date;
  if v_legacy is null and exists (
    select 1 from public.daily_usage
     where day >= date_trunc('month', p_day)::date
       and day < (date_trunc('month', p_day) + interval '1 month')::date
       and tokens > 0
  ) then v_unknown := true;
  else v_spent := v_spent + coalesce(v_legacy, 0);
  end if;
  v_remaining := greatest(10000000 - v_spent - v_held, 0);
  return jsonb_build_object(
    'state', case when v_unknown then 'pricing'
                  when v_remaining < p_first_round_micros then 'cost'
                  else 'available' end,
    'period', v_period,
    'spent_micros', v_spent,
    'held_micros', v_held,
    'remaining_micros', v_remaining
  );
end;
$$;

-- 月账本替代早报的“一次性后台累计池”；每日 token、访客与全站保护保持原样。
create or replace function public.reserve_usage(
  p_day date,
  p_idempotency_key text,
  p_visitor uuid,
  p_scope text,
  p_kind text,
  p_task_key text,
  p_reserved_tokens bigint,
  p_global_limit bigint,
  p_visitor_limit bigint,
  p_background_limit bigint,
  p_trial_global_limit bigint,
  p_interactive_trial_limit bigint,
  p_visitor_trial_limit bigint,
  p_background_trial_limit bigint,
  p_expires_at timestamptz
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_existing public.usage_reservations%rowtype;
  v_id uuid;
  v_fingerprint text;
  v_global bigint;
  v_visitor bigint;
  v_background bigint;
  v_trial_global bigint;
  v_trial_interactive bigint;
  v_trial_visitor bigint;
  v_trial_background bigint;
  v_monthly_briefing boolean := p_scope = 'background'
    and p_task_key ~ '^briefing:[0-9]{4}-[0-9]{2}-[0-9]{2}:(bundle|search|first|retry)$';
begin
  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  perform public.settle_expired_usage();
  if exists (select 1 from public.usage_reservations where error_code in ('usage_overrun', 'cost_overrun')) then
    return jsonb_build_object('state', 'guarded');
  end if;
  v_fingerprint := jsonb_build_array(
    p_visitor, p_scope, p_kind, left(p_task_key, 200), p_reserved_tokens,
    p_global_limit, p_visitor_limit, p_background_limit, p_trial_global_limit,
    p_interactive_trial_limit, p_visitor_trial_limit, p_background_trial_limit
  )::text;
  select * into v_existing from public.usage_reservations
   where day = p_day and idempotency_key = p_idempotency_key;
  if found then
    if v_existing.status = 'reserved' and v_existing.expires_at > now()
       and v_existing.request_fingerprint = v_fingerprint then
      return jsonb_build_object('state', 'reserved', 'reservation_id', v_existing.id);
    end if;
    return jsonb_build_object('state', 'idempotency');
  end if;

  select coalesce((select tokens from public.daily_usage where day = p_day), 0)
       + coalesce(sum(case when status = 'settled' then actual_tokens when status = 'reserved' then reserved_tokens else 0 end), 0),
         coalesce(sum(case when visitor_id = p_visitor and status = 'settled' then actual_tokens
                           when visitor_id = p_visitor and status = 'reserved' then reserved_tokens else 0 end), 0),
         coalesce(sum(case when scope = 'background' and status = 'settled' then actual_tokens
                           when scope = 'background' and status = 'reserved' then reserved_tokens else 0 end), 0)
    into v_global, v_visitor, v_background
    from public.usage_reservations where day = p_day;

  select coalesce((select sum(tokens) from public.daily_usage), 0)
       + coalesce(sum(case when status = 'settled' then actual_tokens when status = 'reserved' then reserved_tokens else 0 end), 0),
         coalesce((select sum(tokens) from public.daily_usage), 0)
       + coalesce(sum(case when scope = 'interactive' and status = 'settled' then actual_tokens
                           when scope = 'interactive' and status = 'reserved' then reserved_tokens else 0 end), 0),
         coalesce(sum(case when visitor_id = p_visitor and status = 'settled' then actual_tokens
                           when visitor_id = p_visitor and status = 'reserved' then reserved_tokens else 0 end), 0),
         coalesce(sum(case when scope = 'background' and status = 'settled' then actual_tokens
                           when scope = 'background' and status = 'reserved' then reserved_tokens else 0 end), 0)
    into v_trial_global, v_trial_interactive, v_trial_visitor, v_trial_background
    from public.usage_reservations
   where not (scope = 'background' and task_key ~ '^briefing:[0-9]{4}-[0-9]{2}-[0-9]{2}:(bundle|search|first|retry)$');

  if v_global + p_reserved_tokens > p_global_limit
     or (not v_monthly_briefing and v_trial_global + p_reserved_tokens > p_trial_global_limit) then
    return jsonb_build_object('state', 'global');
  end if;
  if p_scope = 'interactive' and v_trial_interactive + p_reserved_tokens > p_interactive_trial_limit then
    return jsonb_build_object('state', 'global');
  end if;
  if p_scope = 'background' and (v_background + p_reserved_tokens > p_background_limit
     or (not v_monthly_briefing and v_trial_background + p_reserved_tokens > p_background_trial_limit)) then
    return jsonb_build_object('state', 'background');
  end if;
  if p_visitor is not null and (v_visitor + p_reserved_tokens > p_visitor_limit
     or v_trial_visitor + p_reserved_tokens > p_visitor_trial_limit) then
    return jsonb_build_object('state', 'visitor');
  end if;

  insert into public.usage_reservations
    (day, idempotency_key, visitor_id, scope, kind, task_key, reserved_tokens, expires_at, request_fingerprint)
  values
    (p_day, p_idempotency_key, p_visitor, p_scope, p_kind, left(p_task_key, 200), p_reserved_tokens, p_expires_at, v_fingerprint)
  returning id into v_id;
  return jsonb_build_object('state', 'reserved', 'reservation_id', v_id);
end;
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
  v_brief_day date;
  v_period text;
  v_unknown boolean;
  v_total bigint;
  v_future_days integer;
  v_future_reserve bigint;
  v_legacy bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  if exists (select 1 from public.usage_reservations where error_code in ('usage_overrun', 'cost_overrun')) then
    return jsonb_build_object('state', 'guarded') || public.usage_guard_facts();
  end if;
  perform public.settle_expired_usage();
  select * into v_existing from public.usage_reservations
   where day = p_day and idempotency_key = p_idempotency_key;
  v_retry := found;
  if v_retry then
    if v_existing.status <> 'reserved' or v_existing.reserved_cost_micros is distinct from p_reserved_cost_micros
       or v_existing.pricing_policy is distinct from left(p_pricing_policy, 100) then
      return jsonb_build_object('state', 'idempotency')
        || case when v_existing.error_code = 'expired' then jsonb_build_object('reservation_id', v_existing.id) else '{}'::jsonb end;
    end if;
  elsif p_scope = 'background' and p_task_key ~ '^daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    -- 旧应用不知道月账本和首轮预检，滚动切换时宁可停，不许绕过。
    return jsonb_build_object('state', 'pricing');
  elsif p_scope = 'background' and p_task_key ~ '^briefing:[0-9]{4}-[0-9]{2}-[0-9]{2}:(bundle|search|first|retry)$' then
    v_brief_day := substring(p_task_key from '^briefing:([0-9]{4}-[0-9]{2}-[0-9]{2})')::date;
    if v_brief_day <> p_day or p_reserved_cost_micros is null or p_reserved_cost_micros <= 0
       or p_pricing_policy is null or char_length(p_pricing_policy) < 3 then
      return jsonb_build_object('state', 'pricing');
    end if;
    v_period := to_char(v_brief_day, 'YYYY-MM');
    select coalesce(bool_or(
             (status = 'reserved' and reserved_cost_micros is null)
             or (status = 'settled' and actual_cost_micros is null and reserved_cost_micros is null)
           ), false),
           coalesce(sum(case when status = 'settled' then coalesce(actual_cost_micros, reserved_cost_micros)
                             when status = 'reserved' then reserved_cost_micros else 0 end), 0)
      into v_unknown, v_total
      from public.usage_reservations
     where scope = 'background' and status in ('reserved', 'settled')
       and task_key ~ '^(daily|briefing):[0-9]{4}-[0-9]{2}-[0-9]{2}(:|$)'
       and substring(task_key from '^[a-z]+:([0-9]{4}-[0-9]{2})') = v_period;
    select r.cost_micros into v_legacy
      from public.briefing_legacy_cost_reconciliations r
     where r.period = date_trunc('month', v_brief_day)::date;
    if v_legacy is null and exists (
      select 1 from public.daily_usage
       where day >= date_trunc('month', v_brief_day)::date
         and day < (date_trunc('month', v_brief_day) + interval '1 month')::date
         and tokens > 0
    ) then v_unknown := true;
    else v_total := v_total + coalesce(v_legacy, 0);
    end if;
    if v_unknown then return jsonb_build_object('state', 'pricing'); end if;
    if v_total + p_reserved_cost_micros > 10000000 then return jsonb_build_object('state', 'cost'); end if;
    if p_task_key like '%:retry' then
      v_future_days := (date_trunc('month', v_brief_day) + interval '1 month - 1 day')::date - v_brief_day;
      v_future_reserve := (10000000 / extract(day from (date_trunc('month', v_brief_day) + interval '1 month - 1 day'))::integer) * v_future_days;
      if 10000000 - v_total - p_reserved_cost_micros < v_future_reserve then
        return jsonb_build_object('state', 'cost');
      end if;
    end if;
  else
    select i.cost_limit_micros, i.cost_subject, i.disabled, i.expires_at
      into v_limit, v_subject, v_disabled, v_expires_at
      from public.visitors v join public.invites i on i.code = v.invite_code
     where v.id = p_visitor;
    if v_disabled or v_expires_at <= now() then return jsonb_build_object('state', 'visitor', 'closed', true); end if;
    if v_limit is not null then
      if p_reserved_cost_micros is null or p_reserved_cost_micros <= 0
         or p_pricing_policy is null or char_length(p_pricing_policy) < 3 then
        return jsonb_build_object('state', 'pricing');
      end if;
      if public.cost_spent_micros(v_subject) + p_reserved_cost_micros > v_limit then
        return jsonb_build_object('state', 'cost');
      end if;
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
    update public.usage_reservations
       set reserved_cost_micros = p_reserved_cost_micros,
           pricing_policy = left(p_pricing_policy, 100),
           cost_subject = case when v_brief_day is null then v_subject else 'briefing-month:' || v_period end
     where id = v_id;
  end if;
  return v_result;
end;
$$;

-- 交互和其他后台路径查累计余额时，不把月账本接管后的新早报重复算进旧累计池。
create or replace function public.usage_status(
  p_day date,
  p_visitor uuid,
  p_global_limit bigint,
  p_visitor_limit bigint,
  p_background_limit bigint,
  p_trial_global_limit bigint,
  p_interactive_trial_limit bigint,
  p_visitor_trial_limit bigint,
  p_background_trial_limit bigint
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_global bigint;
  v_visitor bigint;
  v_background bigint;
  v_trial_global bigint;
  v_trial_interactive bigint;
  v_trial_visitor bigint;
  v_trial_background bigint;
  v_state text := 'available';
begin
  if exists (select 1 from public.usage_reservations where error_code in ('usage_overrun', 'cost_overrun')) then
    return jsonb_build_object(
      'state', 'global', 'global_remaining', 0, 'visitor_remaining', 0,
      'background_remaining', 0, 'trial_global_remaining', 0,
      'trial_interactive_remaining', 0, 'trial_visitor_remaining', 0,
      'trial_background_remaining', 0
    );
  end if;
  select coalesce((select tokens from public.daily_usage where day = p_day), 0)
       + coalesce(sum(case when status = 'settled' then actual_tokens when status = 'reserved' then reserved_tokens else 0 end), 0),
         coalesce(sum(case when visitor_id = p_visitor and status = 'settled' then actual_tokens
                           when visitor_id = p_visitor and status = 'reserved' then reserved_tokens else 0 end), 0),
         coalesce(sum(case when scope = 'background' and status = 'settled' then actual_tokens
                           when scope = 'background' and status = 'reserved' then reserved_tokens else 0 end), 0)
    into v_global, v_visitor, v_background
    from public.usage_reservations where day = p_day;
  select coalesce((select sum(tokens) from public.daily_usage), 0)
       + coalesce(sum(case when status = 'settled' then actual_tokens when status = 'reserved' then reserved_tokens else 0 end), 0),
         coalesce((select sum(tokens) from public.daily_usage), 0)
       + coalesce(sum(case when scope = 'interactive' and status = 'settled' then actual_tokens
                           when scope = 'interactive' and status = 'reserved' then reserved_tokens else 0 end), 0),
         coalesce(sum(case when visitor_id = p_visitor and status = 'settled' then actual_tokens
                           when visitor_id = p_visitor and status = 'reserved' then reserved_tokens else 0 end), 0),
         coalesce(sum(case when scope = 'background' and status = 'settled' then actual_tokens
                           when scope = 'background' and status = 'reserved' then reserved_tokens else 0 end), 0)
    into v_trial_global, v_trial_interactive, v_trial_visitor, v_trial_background
    from public.usage_reservations
   where not (scope = 'background' and task_key ~ '^briefing:[0-9]{4}-[0-9]{2}-[0-9]{2}:(bundle|search|first|retry)$');
  if v_global >= p_global_limit or v_trial_global >= p_trial_global_limit or v_trial_interactive >= p_interactive_trial_limit then v_state := 'global';
  elsif p_visitor is not null and (v_visitor >= p_visitor_limit or v_trial_visitor >= p_visitor_trial_limit) then v_state := 'visitor';
  elsif v_background >= p_background_limit or v_trial_background >= p_background_trial_limit then v_state := 'background'; end if;
  return jsonb_build_object(
    'state', v_state,
    'global_remaining', greatest(p_global_limit - v_global, 0),
    'visitor_remaining', greatest(p_visitor_limit - v_visitor, 0),
    'background_remaining', greatest(p_background_limit - v_background, 0),
    'trial_global_remaining', greatest(p_trial_global_limit - v_trial_global, 0),
    'trial_interactive_remaining', greatest(p_interactive_trial_limit - v_trial_interactive, 0),
    'trial_visitor_remaining', greatest(p_visitor_trial_limit - v_trial_visitor, 0),
    'trial_background_remaining', greatest(p_background_trial_limit - v_trial_background, 0)
  );
end;
$$;

revoke all on function public.briefing_budget_status(date, bigint) from public, anon, authenticated;
revoke all on function public.reconcile_briefing_legacy_cost(date, bigint, text) from public, anon, authenticated;
grant execute on function public.briefing_budget_status(date, bigint) to service_role;
grant execute on function public.reconcile_briefing_legacy_cost(date, bigint, text) to service_role;
