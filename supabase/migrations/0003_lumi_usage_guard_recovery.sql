-- P-43: usage_overrun 人工核账恢复。
-- 必须在 0002 后迁移；应用部署顺序仍是先迁移、再部署。

create table if not exists public.usage_guard_incidents (
  generation bigint generated always as identity primary key,
  reservation_id uuid not null unique references public.usage_reservations (id),
  reserved_tokens bigint not null check (reserved_tokens > 0),
  actual_tokens bigint not null check (actual_tokens > reserved_tokens),
  overrun_tokens bigint generated always as (actual_tokens - reserved_tokens) stored,
  status text not null default 'open' check (status in ('open', 'reconciled')),
  detected_at timestamptz not null default now(),
  reconciled_at timestamptz,
  reconciliation_ref text,
  confirmed_limits jsonb
);

alter table public.usage_guard_incidents enable row level security;
revoke all on public.usage_guard_incidents from public, anon, authenticated;
grant all on public.usage_guard_incidents to service_role;
grant usage, select on sequence public.usage_guard_incidents_generation_seq to service_role;

create or replace function public.record_usage_guard_incident() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.error_code = 'usage_overrun'
     and new.actual_tokens > new.reserved_tokens
     and old.error_code is distinct from 'usage_overrun' then
    insert into public.usage_guard_incidents
      (reservation_id, reserved_tokens, actual_tokens)
    values (new.id, new.reserved_tokens, new.actual_tokens)
    on conflict (reservation_id) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists usage_guard_incident_trigger on public.usage_reservations;
create trigger usage_guard_incident_trigger
after update of error_code on public.usage_reservations
for each row execute function public.record_usage_guard_incident();

-- 升级库可能已经有事故；补录但不修改原始预留、实付或审计。
insert into public.usage_guard_incidents (reservation_id, reserved_tokens, actual_tokens)
select id, reserved_tokens, actual_tokens
  from public.usage_reservations
 where error_code = 'usage_overrun' and actual_tokens > reserved_tokens
on conflict (reservation_id) do nothing;

create or replace function public.recover_usage_guard(
  p_expected_generation bigint,
  p_reconciliation_ref text,
  p_day date,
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
  v_generation bigint;
  v_count bigint;
  v_global bigint;
  v_background bigint;
  v_daily_visitor bigint;
  v_trial_global bigint;
  v_trial_interactive bigint;
  v_trial_background bigint;
  v_trial_visitor bigint;
  v_limits jsonb;
begin
  if p_expected_generation <= 0 then raise exception 'invalid_guard_generation'; end if;
  if char_length(trim(p_reconciliation_ref)) < 3 or char_length(p_reconciliation_ref) > 200 then
    raise exception 'invalid_reconciliation_ref';
  end if;
  if least(p_global_limit, p_visitor_limit, p_background_limit, p_trial_global_limit,
           p_interactive_trial_limit, p_visitor_trial_limit, p_background_trial_limit) <= 0 then
    raise exception 'invalid_confirmed_limits';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  perform public.settle_expired_usage();

  select max(generation), count(*) into v_generation, v_count
    from public.usage_guard_incidents where status = 'open';
  if v_count = 0 then
    if exists (select 1 from public.usage_guard_incidents where generation = p_expected_generation and status = 'reconciled') then
      return jsonb_build_object('state', 'already_reconciled', 'generation', p_expected_generation);
    end if;
    raise exception 'usage_guard_not_open';
  end if;
  if v_generation <> p_expected_generation then raise exception 'stale_guard_confirmation'; end if;
  if exists (select 1 from public.usage_reservations where status = 'reserved') then
    raise exception 'usage_still_in_flight';
  end if;

  select coalesce((select tokens from public.daily_usage where day = p_day), 0)
         + coalesce(sum(actual_tokens), 0),
         coalesce(sum(actual_tokens) filter (where scope = 'background'), 0)
    into v_global, v_background
    from public.usage_reservations where day = p_day and status = 'settled';
  select coalesce(max(total), 0) into v_daily_visitor from (
    select sum(actual_tokens) as total from public.usage_reservations
     where day = p_day and status = 'settled' and visitor_id is not null group by visitor_id
  ) totals;

  select coalesce((select sum(tokens) from public.daily_usage), 0) + coalesce(sum(actual_tokens), 0),
         coalesce((select sum(tokens) from public.daily_usage), 0)
           + coalesce(sum(actual_tokens) filter (where scope = 'interactive'), 0),
         coalesce(sum(actual_tokens) filter (where scope = 'background'), 0)
    into v_trial_global, v_trial_interactive, v_trial_background
    from public.usage_reservations where status = 'settled';
  select coalesce(max(total), 0) into v_trial_visitor from (
    select sum(actual_tokens) as total from public.usage_reservations
     where status = 'settled' and visitor_id is not null group by visitor_id
  ) totals;

  if v_global >= p_global_limit or v_background >= p_background_limit
     or v_daily_visitor >= p_visitor_limit or v_trial_global >= p_trial_global_limit
     or v_trial_interactive >= p_interactive_trial_limit
     or v_trial_background >= p_background_trial_limit
     or v_trial_visitor >= p_visitor_trial_limit then
    raise exception 'confirmed_budget_has_no_remaining_capacity';
  end if;

  v_limits := jsonb_build_object(
    'day', p_day, 'global', p_global_limit, 'visitor', p_visitor_limit,
    'background', p_background_limit, 'trialGlobal', p_trial_global_limit,
    'trialInteractive', p_interactive_trial_limit, 'trialVisitor', p_visitor_trial_limit,
    'trialBackground', p_background_trial_limit
  );
  update public.usage_guard_incidents
     set status = 'reconciled', reconciled_at = now(),
         reconciliation_ref = left(p_reconciliation_ref, 200), confirmed_limits = v_limits
   where status = 'open' and generation <= p_expected_generation;
  get diagnostics v_count = row_count;
  update public.usage_reservations r
     set error_code = 'usage_overrun_reconciled',
         audit = r.audit || jsonb_build_object('guardRecoveryGeneration', p_expected_generation)
   where r.id in (
     select i.reservation_id from public.usage_guard_incidents i
      where i.status = 'reconciled' and i.reconciled_at is not null
        and i.generation <= p_expected_generation and i.confirmed_limits = v_limits
        and i.reconciliation_ref = left(p_reconciliation_ref, 200)
   ) and r.error_code = 'usage_overrun';
  return jsonb_build_object('state', 'reconciled', 'generation', p_expected_generation, 'incidents', v_count);
end;
$$;

revoke all on function public.record_usage_guard_incident() from public, anon, authenticated;
revoke all on function public.recover_usage_guard(bigint, text, date, bigint, bigint, bigint, bigint, bigint, bigint, bigint)
  from public, anon, authenticated;
grant execute on function public.record_usage_guard_incident() to service_role;
grant execute on function public.recover_usage_guard(bigint, text, date, bigint, bigint, bigint, bigint, bigint, bigint, bigint)
  to service_role;
