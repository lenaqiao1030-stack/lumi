-- 句数先预留，只有外呼成功或已发出但结果未知时才确认；确定未出网则幂等释放。
create table if not exists public.message_reservations (
  visitor_id uuid not null references public.visitors(id) on delete cascade,
  request_key text not null check (char_length(request_key) between 1 and 200),
  status text not null default 'reserved' check (status in ('reserved','committed','released')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  primary key(visitor_id, request_key)
);
alter table public.message_reservations enable row level security;
revoke all on public.message_reservations from public, anon, authenticated;
grant all on public.message_reservations to service_role;

create or replace function public.reserve_message(p_visitor uuid, p_request_key text, p_expires_at timestamptz) returns integer
language plpgsql security invoker set search_path='' as $$
declare v_used integer; v_limit integer; v_held integer; v_status text;
begin
  if char_length(p_request_key) < 1 or char_length(p_request_key) > 200 then return -1; end if;
  select v.messages_used, i.messages_per_visitor into v_used, v_limit
    from public.visitors v join public.invites i on i.code=v.invite_code
   where v.id=p_visitor and not i.disabled for update of v;
  if not found then return -1; end if;
  update public.message_reservations set status='released', settled_at=now()
   where visitor_id=p_visitor and status='reserved' and expires_at<=now();
  select status into v_status from public.message_reservations where visitor_id=p_visitor and request_key=p_request_key;
  select count(*) into v_held from public.message_reservations where visitor_id=p_visitor and status='reserved' and expires_at>now();
  if v_status in ('reserved','committed') then return greatest(v_limit-v_used-v_held,0); end if;
  if v_used+v_held>=v_limit then return -1; end if;
  -- 还回去的那句可以用同一个编号重新发:页面交不成时会按普通网页的方式再交一次。
  insert into public.message_reservations(visitor_id,request_key,expires_at) values(p_visitor,p_request_key,p_expires_at)
  on conflict (visitor_id,request_key) do update set status='reserved',expires_at=excluded.expires_at,settled_at=null;
  return v_limit-v_used-v_held-1;
end; $$;

create or replace function public.commit_message(p_visitor uuid,p_request_key text) returns void
language plpgsql security invoker set search_path='' as $$
begin
  perform 1 from public.visitors where id=p_visitor for update;
  update public.message_reservations set status='committed',settled_at=now()
   where visitor_id=p_visitor and request_key=p_request_key and status='reserved';
  if found then update public.visitors set messages_used=messages_used+1,last_seen_at=now() where id=p_visitor; end if;
end; $$;

create or replace function public.release_message(p_visitor uuid,p_request_key text) returns void
language plpgsql security invoker set search_path='' as $$
begin
  update public.message_reservations set status='released',settled_at=now()
   where visitor_id=p_visitor and request_key=p_request_key and status='reserved';
end; $$;

-- 滚动升级中的旧进程也必须看到新进程已预留的最后一句。
create or replace function public.use_message(p_visitor uuid) returns integer
language plpgsql security invoker set search_path='' as $$
declare v_used integer; v_limit integer; v_held integer;
begin
  select v.messages_used,i.messages_per_visitor into v_used,v_limit from public.visitors v
    join public.invites i on i.code=v.invite_code where v.id=p_visitor and not i.disabled for update of v;
  if not found then return -1; end if;
  update public.message_reservations set status='released',settled_at=now()
   where visitor_id=p_visitor and status='reserved' and expires_at<=now();
  select count(*) into v_held from public.message_reservations where visitor_id=p_visitor and status='reserved' and expires_at>now();
  if v_used+v_held>=v_limit then return -1; end if;
  update public.visitors set messages_used=messages_used+1,last_seen_at=now() where id=p_visitor;
  return v_limit-v_used-v_held-1;
end; $$;

revoke all on function public.reserve_message(uuid,text,timestamptz),public.commit_message(uuid,text),public.release_message(uuid,text)
 from public,anon,authenticated;
grant execute on function public.reserve_message(uuid,text,timestamptz),public.commit_message(uuid,text),public.release_message(uuid,text)
 to service_role;
