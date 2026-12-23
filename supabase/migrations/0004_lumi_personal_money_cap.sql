-- 本人单份邀请的人民币微元账本；3 元 = 3,000,000 微元。
-- 先迁移，再配置经官方价格核对的应用价格表，最后由受权运维签发一份邀请。

alter table public.invites add column if not exists cost_limit_micros bigint check (cost_limit_micros > 0);
alter table public.invites add column if not exists cost_subject text unique;
alter table public.invites drop constraint if exists invites_cost_subject_required;
alter table public.invites add constraint invites_cost_subject_required check (cost_limit_micros is null or cost_subject is not null);
alter table public.usage_reservations add column if not exists reserved_cost_micros bigint check (reserved_cost_micros >= 0);
alter table public.usage_reservations add column if not exists actual_cost_micros bigint check (actual_cost_micros >= 0);
alter table public.usage_reservations add column if not exists pricing_policy text;
-- 花掉的钱记在这份邀请名下,不记在访客名下:删掉数据再领一次,不会重新得到 3 元。
alter table public.usage_reservations add column if not exists cost_subject text;
create index if not exists usage_reservations_cost_subject_idx on public.usage_reservations (cost_subject)
 where cost_subject is not null;

create or replace function public.settle_expired_usage() returns void
language sql security invoker set search_path = '' as $$
  update public.usage_reservations
     set status = 'settled', actual_tokens = reserved_tokens, actual_cost_micros = reserved_cost_micros,
         error_code = 'expired', settled_at = now()
   where status = 'reserved' and expires_at <= now();
$$;

-- 一份邀请已经花掉和占住的钱:没结算的一律按预留上界算。
create or replace function public.cost_spent_micros(p_subject text) returns bigint
language sql stable security invoker set search_path = '' as $$
  select coalesce(sum(case status when 'settled' then coalesce(actual_cost_micros, reserved_cost_micros)
                                  when 'reserved' then reserved_cost_micros else 0 end), 0)::bigint
    from public.usage_reservations where cost_subject = p_subject;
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

create or replace function public.settle_usage(p_reservation uuid, p_audit jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  v_reserved bigint;
  v_actual bigint;
  v_reserved_cost bigint;
  v_actual_cost bigint;
  v_error text;
begin
  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  select reserved_tokens, reserved_cost_micros into v_reserved, v_reserved_cost
    from public.usage_reservations where id = p_reservation and (status = 'reserved' or error_code = 'expired') for update;
  if not found then return; end if;
  v_actual := greatest(coalesce((p_audit->>'actualTokens')::bigint, v_reserved), 0);
  v_actual_cost := case when v_reserved_cost is null then null
    else greatest(coalesce((p_audit->>'actualCostMicros')::bigint, v_reserved_cost), 0) end;
  v_error := case when v_actual_cost is not null and v_actual_cost > v_reserved_cost then 'cost_overrun'
                  when v_actual > v_reserved then 'usage_overrun' else null end;
  update public.usage_reservations
     set status = 'settled', actual_tokens = v_actual, actual_cost_micros = v_actual_cost,
         error_code = v_error,
         audit = (p_audit - 'requestText' - 'responseText' - 'query' - 'content')
           || case when v_actual > v_reserved then jsonb_build_object('overrunTokens', v_actual - v_reserved, 'guarded', true) else '{}'::jsonb end
           || case when v_actual_cost is not null and v_actual_cost > v_reserved_cost
                   then jsonb_build_object('costOverrunMicros', v_actual_cost - v_reserved_cost, 'guarded', true) else '{}'::jsonb end,
         settled_at = now()
   where id = p_reservation;
end;
$$;

create or replace function public.create_personal_cost_invite(
  p_label text, p_messages integer, p_expires_at timestamptz, p_cost_limit_micros bigint
) returns text
language plpgsql security invoker set search_path = '' as $$
declare
  v_code text;
  v_schema text;
  v_random bytea;
begin
  if p_messages < 1 or p_cost_limit_micros < 1 then raise exception 'invalid_personal_invite_limits'; end if;
  perform pg_advisory_xact_lock(hashtextextended('lumi-personal-cost-invite', 0));
  select code into v_code from public.invites where cost_subject = 'owner-trial-v1';
  if found then return v_code; end if;
  select n.nspname into v_schema from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where p.proname = 'gen_random_bytes' and pg_catalog.pg_get_function_identity_arguments(p.oid) = 'integer'
   order by case when n.nspname = 'extensions' then 0 when n.nspname = 'public' then 1 else 2 end limit 1;
  if v_schema is null then raise exception 'pgcrypto_gen_random_bytes_missing'; end if;
  loop
    execute pg_catalog.format('select %I.gen_random_bytes($1)', v_schema) into v_random using 24;
    v_code := replace(replace(rtrim(encode(v_random, 'base64'), '='), '+', '-'), '/', '_');
    begin
      insert into public.invites(code, label, max_visitors, messages_per_visitor, expires_at, cost_limit_micros, cost_subject)
      values(v_code, left(p_label, 200), 1, p_messages, p_expires_at, p_cost_limit_micros, 'owner-trial-v1');
      return v_code;
    exception when unique_violation then
      if exists (select 1 from public.invites where cost_subject = 'owner-trial-v1') then
        select code into v_code from public.invites where cost_subject = 'owner-trial-v1'; return v_code;
      end if;
    end;
  end loop;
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

revoke all on function public.reserve_usage_with_cost(date,text,uuid,text,text,text,bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint,timestamptz,bigint,text),
  public.cost_spent_micros(text), public.create_personal_cost_invite(text,integer,timestamptz,bigint),
  public.usage_status_with_cost(date,uuid,bigint,bigint,bigint,bigint,bigint,bigint,bigint) from public, anon, authenticated;
grant execute on function public.reserve_usage_with_cost(date,text,uuid,text,text,text,bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint,timestamptz,bigint,text),
  public.cost_spent_micros(text), public.create_personal_cost_invite(text,integer,timestamptz,bigint),
  public.usage_status_with_cost(date,uuid,bigint,bigint,bigint,bigint,bigint,bigint,bigint) to service_role;
