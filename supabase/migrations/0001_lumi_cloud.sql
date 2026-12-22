-- Lumi 真实版的数据。只有服务端用密钥访问，浏览器拿不到任何表。
create table public.invites (
  code text primary key check (char_length(code) between 16 and 64),
  label text not null default '',
  max_visitors integer not null default 20 check (max_visitors > 0),
  messages_per_visitor integer not null default 10 check (messages_per_visitor > 0),
  expires_at timestamptz,
  disabled boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.visitors (
  id uuid primary key default gen_random_uuid(),
  invite_code text not null references public.invites (code) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  messages_used integer not null default 0,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index visitors_invite_code_idx on public.visitors (invite_code);
create index visitors_last_seen_idx on public.visitors (last_seen_at);

create table public.visitor_files (
  visitor_id uuid not null references public.visitors (id) on delete cascade,
  path text not null check (char_length(path) <= 200),
  content text not null check (octet_length(content) <= 2000000),
  updated_at timestamptz not null default now(),
  primary key (visitor_id, path)
);

create table public.daily_usage (
  day date primary key,
  tokens bigint not null default 0
);

create table public.shared_reports (
  day date primary key,
  content text not null,
  created_at timestamptz not null default now()
);

alter table public.invites enable row level security;
alter table public.visitors enable row level security;
alter table public.visitor_files enable row level security;
alter table public.daily_usage enable row level security;
alter table public.shared_reports enable row level security;
revoke all on public.invites, public.visitors, public.visitor_files, public.daily_usage, public.shared_reports from anon, authenticated;
grant all on public.invites, public.visitors, public.visitor_files, public.daily_usage, public.shared_reports to service_role;

-- 用邀请码换一个访客。锁住邀请码这一行，人数上限不会被同时打开的人冲破。
create function public.join_invite(p_code text, p_token_hash text) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  v_invite public.invites%rowtype;
  v_id uuid;
begin
  select * into v_invite from public.invites where code = p_code for update;
  if not found or v_invite.disabled or (v_invite.expires_at is not null and v_invite.expires_at <= now()) then
    return null;
  end if;
  if (select count(*) from public.visitors where invite_code = p_code) >= v_invite.max_visitors then
    return null;
  end if;
  insert into public.visitors (invite_code, token_hash) values (p_code, p_token_hash) returning id into v_id;
  return v_id;
end;
$$;

-- 用掉一句话。还有额度返回剩余句数，没有额度返回 -1。
create function public.use_message(p_visitor uuid) returns integer
language plpgsql security invoker set search_path = '' as $$
declare
  v_left integer;
begin
  update public.visitors v
     set messages_used = v.messages_used + 1, last_seen_at = now()
    from public.invites i
   where v.id = p_visitor and i.code = v.invite_code and not i.disabled
     and v.messages_used < i.messages_per_visitor
  returning i.messages_per_visitor - v.messages_used into v_left;
  return coalesce(v_left, -1);
end;
$$;

create function public.add_usage(p_day date, p_tokens bigint) returns bigint
language sql security invoker set search_path = '' as $$
  insert into public.daily_usage (day, tokens) values (p_day, greatest(p_tokens, 0))
  on conflict (day) do update set tokens = public.daily_usage.tokens + greatest(p_tokens, 0)
  returning tokens;
$$;

create function public.purge_visitors(p_days integer) returns integer
language plpgsql security invoker set search_path = '' as $$
declare
  v_count integer;
begin
  delete from public.visitors where last_seen_at < now() - make_interval(days => p_days);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.join_invite(text, text), public.use_message(uuid), public.add_usage(date, bigint), public.purge_visitors(integer) from public, anon, authenticated;
grant execute on function public.join_invite(text, text), public.use_message(uuid), public.add_usage(date, bigint), public.purge_visitors(integer) to service_role;
