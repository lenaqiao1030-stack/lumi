-- P-43: 百人邀请、原子预算、早报领取和跨进程版本保存。
-- 先迁移，再部署应用；旧 join_invite(text,text) 保留给滚动升级中的旧进程。

alter table public.invites alter column max_visitors set default 1;
alter table public.invites add column if not exists batch_id uuid;
alter table public.invites add column if not exists revoked_at timestamptz;

alter table public.visitors add column if not exists claim_hash text;
alter table public.visitors add column if not exists recovery_hash text;
create unique index if not exists visitors_claim_hash_idx on public.visitors (invite_code, claim_hash) where claim_hash is not null;
create unique index if not exists visitors_recovery_hash_idx on public.visitors (recovery_hash) where recovery_hash is not null;

alter table public.visitor_files add column if not exists version bigint not null default 0;

create table if not exists public.usage_reservations (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 200),
  visitor_id uuid references public.visitors (id) on delete set null,
  scope text not null check (scope in ('interactive', 'background')),
  kind text not null check (kind in ('model', 'search')),
  task_key text not null check (char_length(task_key) between 1 and 200),
  reserved_tokens bigint not null check (reserved_tokens > 0),
  actual_tokens bigint check (actual_tokens >= 0),
  status text not null default 'reserved' check (status in ('reserved', 'settled', 'released')),
  expires_at timestamptz not null,
  audit jsonb not null default '{}'::jsonb,
  error_code text,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  unique (day, idempotency_key)
);
alter table public.usage_reservations add column if not exists request_fingerprint text;
create index if not exists usage_reservations_day_idx on public.usage_reservations (day, status);
create index if not exists usage_reservations_visitor_idx on public.usage_reservations (visitor_id, day);
create index if not exists usage_reservations_task_idx on public.usage_reservations (visitor_id, task_key, created_at);

alter table public.shared_reports add column if not exists status text not null default 'ready' check (status in ('generating', 'ready', 'failed'));
alter table public.shared_reports add column if not exists error_code text;
alter table public.shared_reports add column if not exists attempt integer not null default 1 check (attempt > 0);
alter table public.shared_reports add column if not exists lease_expires_at timestamptz;

alter table public.usage_reservations enable row level security;
revoke all on public.usage_reservations from anon, authenticated;
grant all on public.usage_reservations to service_role;

create or replace function public.join_invite(
  p_code text,
  p_token_hash text,
  p_recovery_hash text,
  p_claim_hash text
) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  v_invite public.invites%rowtype;
  v_id uuid;
begin
  select id into v_id from public.visitors where invite_code = p_code and claim_hash = p_claim_hash for update;
  if found then
    update public.visitors set token_hash = p_token_hash, recovery_hash = p_recovery_hash, last_seen_at = now() where id = v_id;
    return v_id;
  end if;

  select * into v_invite from public.invites where code = p_code for update;
  if not found or v_invite.disabled or v_invite.revoked_at is not null
     or (v_invite.expires_at is not null and v_invite.expires_at <= now()) then
    return null;
  end if;
  select id into v_id from public.visitors where invite_code = p_code and claim_hash = p_claim_hash for update;
  if found then
    update public.visitors set token_hash = p_token_hash, recovery_hash = p_recovery_hash, last_seen_at = now() where id = v_id;
    return v_id;
  end if;
  if (select count(*) from public.visitors where invite_code = p_code) >= v_invite.max_visitors then
    return null;
  end if;
  insert into public.visitors (invite_code, token_hash, recovery_hash, claim_hash)
  values (p_code, p_token_hash, p_recovery_hash, p_claim_hash)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.recover_visitor(p_recovery_hash text, p_token_hash text) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare v_id uuid;
begin
  update public.visitors v
     set token_hash = p_token_hash, last_seen_at = now()
    from public.invites i
   where v.recovery_hash = p_recovery_hash and i.code = v.invite_code
     and not i.disabled and i.revoked_at is null
     and (i.expires_at is null or i.expires_at > now())
  returning v.id into v_id;
  return v_id;
end;
$$;

create or replace function public.rotate_recovery(p_visitor uuid, p_recovery_hash text) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  update public.visitors set recovery_hash = p_recovery_hash where id = p_visitor;
  return found;
end;
$$;

create or replace function public.revoke_invite(p_code text) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  -- 已领取的空间不因撤回邀请而失效；需要删除用户时走单独的数据删除流程。
  update public.invites set revoked_at = now()
   where code = p_code and revoked_at is null
     and not exists (select 1 from public.visitors where invite_code = p_code);
  return found;
end;
$$;

create or replace function public.create_invite_batch(
  p_count integer,
  p_label text,
  p_messages integer,
  p_capacity integer,
  p_expires_at timestamptz default null
) returns table (code text, batch_id uuid)
language plpgsql security invoker set search_path = '' as $$
declare
  v_batch uuid := gen_random_uuid();
  v_index integer;
  v_code text;
  v_reserved bigint;
  v_crypto_schema text;
  v_random bytea;
begin
  if p_count < 1 or p_count > 1000 then raise exception 'p_count > 1000 or below 1'; end if;
  if p_capacity < 1 or p_capacity > 1000 then raise exception 'p_capacity > 1000 or below 1'; end if;
  if p_messages < 1 then raise exception 'p_messages below 1'; end if;
  -- Supabase 通常把 pgcrypto 放在 extensions；普通 PostgreSQL 常放 public。
  -- 保持空 search_path，并从已安装扩展的真实 schema 精确调用。
  select n.nspname into v_crypto_schema
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where p.proname = 'gen_random_bytes'
     and pg_catalog.pg_get_function_identity_arguments(p.oid) = 'integer'
   order by case when n.nspname = 'extensions' then 0 when n.nspname = 'public' then 1 else 2 end
   limit 1;
  if v_crypto_schema is null then raise exception 'pgcrypto_gen_random_bytes_missing'; end if;
  perform pg_advisory_xact_lock(hashtextextended('lumi-invite-capacity', 0));
  select coalesce(sum(max_visitors), 0) into v_reserved from public.invites
   where not disabled and revoked_at is null and (expires_at is null or expires_at > now());
  if v_reserved + p_count > p_capacity then raise exception 'invite_capacity_exceeded'; end if;
  for v_index in 1..p_count loop
    loop
      execute pg_catalog.format('select %I.gen_random_bytes($1)', v_crypto_schema) into v_random using 24;
      v_code := replace(replace(rtrim(encode(v_random, 'base64'), '='), '+', '-'), '/', '_');
      begin
        insert into public.invites (code, label, max_visitors, messages_per_visitor, expires_at, batch_id)
        values (v_code, left(p_label, 200), 1, p_messages, p_expires_at, v_batch);
        exit;
      exception when unique_violation then
      end;
    end loop;
    code := v_code;
    batch_id := v_batch;
    return next;
  end loop;
end;
$$;

create or replace function public.save_visitor_files(p_visitor uuid, p_changes jsonb)
returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_change jsonb;
  v_current bigint;
  v_path text;
  v_expected bigint;
  v_versions jsonb := '{}'::jsonb;
begin
  if jsonb_typeof(p_changes) <> 'array' then raise exception 'changes_not_array'; end if;
  perform 1 from public.visitors where id = p_visitor for update;
  if not found then raise exception 'visitor_not_found'; end if;
  for v_change in select value from jsonb_array_elements(p_changes) loop
    v_path := v_change->>'path';
    v_expected := (v_change->>'expected_version')::bigint;
    if char_length(v_path) > 200 or octet_length(v_change->>'content') > 2000000 then
      raise exception 'file_limit';
    end if;
    select f.version into v_current from public.visitor_files f
     where f.visitor_id = p_visitor and f.path = v_path for update;
    if coalesce(v_current, 0) <> v_expected then
      return jsonb_build_object('state', 'conflict');
    end if;
  end loop;
  for v_change in select value from jsonb_array_elements(p_changes) loop
    v_path := v_change->>'path';
    v_expected := (v_change->>'expected_version')::bigint;
    insert into public.visitor_files (visitor_id, path, content, version, updated_at)
    values (p_visitor, v_path, v_change->>'content', v_expected + 1, now())
    on conflict (visitor_id, path) do update
      set content = excluded.content, version = excluded.version, updated_at = excluded.updated_at;
    v_versions := v_versions || jsonb_build_object(v_path, v_expected + 1);
  end loop;
  return jsonb_build_object('state', 'saved', 'versions', v_versions);
end;
$$;

-- 到期还没结算的预留:进程可能在请求发出后重启,钱花没花不知道,按预留上界记账,不能当作没花。
create or replace function public.settle_expired_usage() returns void
language sql security invoker set search_path = '' as $$
  update public.usage_reservations
     set status = 'settled', actual_tokens = reserved_tokens, error_code = 'expired', settled_at = now()
   where status = 'reserved' and expires_at <= now();
$$;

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
begin
  -- 全周期上限跨日期也共享一把事务锁，避免午夜时两个日期同时越过总额。
  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  perform public.settle_expired_usage();
  if exists (select 1 from public.usage_reservations where error_code = 'usage_overrun') then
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
    from public.usage_reservations;

  if v_global + p_reserved_tokens > p_global_limit or v_trial_global + p_reserved_tokens > p_trial_global_limit then return jsonb_build_object('state', 'global'); end if;
  if p_scope = 'interactive' and v_trial_interactive + p_reserved_tokens > p_interactive_trial_limit then return jsonb_build_object('state', 'global'); end if;
  if p_scope = 'background' and (v_background + p_reserved_tokens > p_background_limit or v_trial_background + p_reserved_tokens > p_background_trial_limit) then return jsonb_build_object('state', 'background'); end if;
  if p_visitor is not null and (v_visitor + p_reserved_tokens > p_visitor_limit or v_trial_visitor + p_reserved_tokens > p_visitor_trial_limit) then return jsonb_build_object('state', 'visitor'); end if;

  insert into public.usage_reservations
    (day, idempotency_key, visitor_id, scope, kind, task_key, reserved_tokens, expires_at, request_fingerprint)
  values
    (p_day, p_idempotency_key, p_visitor, p_scope, p_kind, left(p_task_key, 200), p_reserved_tokens, p_expires_at, v_fingerprint)
  returning id into v_id;
  return jsonb_build_object('state', 'reserved', 'reservation_id', v_id);
end;
$$;

create or replace function public.settle_usage(p_reservation uuid, p_audit jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  v_reserved bigint;
  v_actual bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  select reserved_tokens into v_reserved from public.usage_reservations
   where id = p_reservation and (status = 'reserved' or error_code = 'expired') for update;
  if not found then return; end if;
  v_actual := greatest(coalesce((p_audit->>'actualTokens')::bigint, v_reserved), 0);
  update public.usage_reservations
     set status = 'settled',
         actual_tokens = v_actual,
         error_code = case when v_actual > v_reserved then 'usage_overrun' end,
         audit = (p_audit - 'requestText' - 'responseText' - 'query' - 'content')
                 || case when v_actual > v_reserved
                         then jsonb_build_object('overrunTokens', v_actual - v_reserved, 'guarded', true)
                         else '{}'::jsonb end,
         settled_at = now()
   where id = p_reservation;
  if v_actual > v_reserved then
    raise warning 'lumi usage overrun on reservation %, future paid calls are guarded', p_reservation;
  end if;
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
  if exists (select 1 from public.usage_reservations where error_code = 'usage_overrun') then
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
    from public.usage_reservations;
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

create or replace function public.claim_shared_report(p_day date, p_lease_expires_at timestamptz) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.shared_reports (day, content, status, error_code, attempt, lease_expires_at)
  values (p_day, '', 'generating', null, 1, p_lease_expires_at)
  on conflict (day) do nothing;
  return found;
end;
$$;

create or replace function public.finish_shared_report(p_day date, p_status text, p_content text, p_error_code text) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if p_status not in ('ready', 'failed') then raise exception 'invalid_report_status'; end if;
  update public.shared_reports
     set status = case when lease_expires_at <= now() then 'failed' else p_status end,
         content = case when lease_expires_at <= now() then '' else p_content end,
         error_code = case when lease_expires_at <= now() then 'lease_expired' else left(p_error_code, 80) end,
         lease_expires_at = null
   where day = p_day and status = 'generating';
end;
$$;

revoke all on function public.join_invite(text, text, text, text),
  public.recover_visitor(text, text), public.rotate_recovery(uuid, text), public.revoke_invite(text),
  public.create_invite_batch(integer, text, integer, integer, timestamptz), public.save_visitor_files(uuid, jsonb),
  public.reserve_usage(date, text, uuid, text, text, text, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, timestamptz),
  public.settle_expired_usage(), public.settle_usage(uuid, jsonb), public.release_usage(uuid, text, jsonb),
  public.usage_status(date, uuid, bigint, bigint, bigint, bigint, bigint, bigint, bigint),
  public.claim_shared_report(date, timestamptz), public.finish_shared_report(date, text, text, text)
from public, anon, authenticated;

grant execute on function public.join_invite(text, text, text, text),
  public.recover_visitor(text, text), public.rotate_recovery(uuid, text), public.revoke_invite(text),
  public.create_invite_batch(integer, text, integer, integer, timestamptz), public.save_visitor_files(uuid, jsonb),
  public.reserve_usage(date, text, uuid, text, text, text, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, timestamptz),
  public.settle_expired_usage(), public.settle_usage(uuid, jsonb), public.release_usage(uuid, text, jsonb),
  public.usage_status(date, uuid, bigint, bigint, bigint, bigint, bigint, bigint, bigint),
  public.claim_shared_report(date, timestamptz), public.finish_shared_report(date, text, text, text)
to service_role;
