-- P-75: 上线后看真实行为。每位访客每天一行数字;用户点「不对」时发来的那一句单独一张表;一个视图按天、按周汇总。
-- 只加新表、新函数、新视图,不动已有的表和函数:先迁移、后部署;旧应用在 0008 上照常能用。
-- 两张新表都跟着访客走:访客删除数据、30 天没来被清理时,一起删掉。

create table if not exists public.visitor_days (
  visitor_id uuid not null references public.visitors (id) on delete cascade,
  day date not null,
  -- 这一天有没有打开过
  opened boolean not null default false,
  cards_given integer not null default 0 check (cards_given >= 0),
  cards_accepted integer not null default 0 check (cards_accepted between 0 and cards_given),
  turns_clear integer not null default 0 check (turns_clear >= 0),
  turns_rephrased integer not null default 0 check (turns_rephrased between 0 and turns_clear),
  asks_total integer not null default 0 check (asks_total >= 0),
  asks_wanted integer not null default 0 check (asks_wanted >= 0),
  asks_unwanted integer not null default 0 check (asks_unwanted >= 0),
  -- 每一句从发出到看见回答,毫秒
  took_ms integer[] not null default '{}' check (cardinality(took_ms) <= 200),
  updated_at timestamptz not null default now(),
  primary key (visitor_id, day),
  check (asks_wanted + asks_unwanted <= asks_total)
);
create index if not exists visitor_days_day_idx on public.visitor_days (day);

create table if not exists public.reply_feedback (
  visitor_id uuid not null references public.visitors (id) on delete cascade,
  reply_id text not null check (reply_id ~ '^c_[a-z0-9]{12}$'),
  reason text not null check (reason in ('misheard', 'misremembered', 'undone', 'other')),
  said text not null check (char_length(said) <= 500),
  answered text not null check (char_length(answered) <= 1000),
  created_at timestamptz not null default now(),
  primary key (visitor_id, reply_id)
);

alter table public.visitor_days enable row level security;
alter table public.reply_feedback enable row level security;
revoke all on public.visitor_days, public.reply_feedback from public, anon, authenticated;
grant all on public.visitor_days, public.reply_feedback to service_role;

-- 从访客的数据里算出来的那几个数。整行覆盖,重算几次都一样;打开过没有、等了多久不在这里改。
create or replace function public.save_visitor_days(p_visitor uuid, p_rows jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  -- 正好在删数据:不再写回去
  perform 1 from public.visitors where id = p_visitor for key share;
  if not found then return; end if;
  insert into public.visitor_days as d
    (visitor_id, day, cards_given, cards_accepted, turns_clear, turns_rephrased, asks_total, asks_wanted, asks_unwanted)
  select p_visitor, r.day, r.cards_given, r.cards_accepted, r.turns_clear, r.turns_rephrased, r.asks_total, r.asks_wanted, r.asks_unwanted
    from jsonb_to_recordset(p_rows) as r(day date, cards_given integer, cards_accepted integer, turns_clear integer,
      turns_rephrased integer, asks_total integer, asks_wanted integer, asks_unwanted integer)
  on conflict (visitor_id, day) do update set
    cards_given = excluded.cards_given, cards_accepted = excluded.cards_accepted,
    turns_clear = excluded.turns_clear, turns_rephrased = excluded.turns_rephrased,
    asks_total = excluded.asks_total, asks_wanted = excluded.asks_wanted, asks_unwanted = excluded.asks_unwanted,
    updated_at = now();
end;
$$;

-- 来过一次;带上毫秒就是又看到了一次回答。一天最多记 200 个。
create or replace function public.note_visitor_day(p_visitor uuid, p_day date, p_took_ms integer default null) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.visitors where id = p_visitor for key share;
  if not found then return; end if;
  insert into public.visitor_days as d (visitor_id, day, opened, took_ms)
  values (p_visitor, p_day, true, case when p_took_ms is null then '{}'::integer[] else array[p_took_ms] end)
  on conflict (visitor_id, day) do update set
    opened = true,
    took_ms = case when cardinality(d.took_ms) >= 200 then d.took_ms else d.took_ms || excluded.took_ms end,
    updated_at = now();
end;
$$;

revoke all on function public.save_visitor_days(uuid, jsonb), public.note_visitor_day(uuid, date, integer) from public, anon, authenticated;
grant execute on function public.save_visitor_days(uuid, jsonb), public.note_visitor_day(uuid, date, integer) to service_role;

-- 六个指标。span 是「日」或「周」(周一到周日),since 是那天或那周的周一。
-- 每个比例都写成「9 / 10」,后面跟着分子和分母两列数字;没有数据时分母是 0。
-- 周的 P50、P90 由那一周每一次的毫秒重新算,不是把每天的平均起来。
create or replace view public.online_metrics with (security_invoker = true) as
with spans as (
  select 'day'::text as unit, '日'::text as span union all select 'week', '周'
),
days as (
  select s.span, date_trunc(s.unit, d.day::timestamp)::date as since,
         count(distinct d.visitor_id) filter (where d.opened) as visitors,
         sum(d.cards_accepted) as cards_accepted, sum(d.cards_given) as cards_given,
         sum(d.turns_rephrased) as turns_rephrased, sum(d.turns_clear) as turns_clear,
         sum(d.asks_wanted) as asks_wanted, sum(d.asks_unwanted) as asks_unwanted, sum(d.asks_total) as asks_total
    from public.visitor_days d cross join spans s group by 1, 2
),
waits as (
  select s.span, date_trunc(s.unit, d.day::timestamp)::date as since, count(*) as answers,
         percentile_cont(0.5) within group (order by t.ms) as p50, percentile_cont(0.9) within group (order by t.ms) as p90
    from public.visitor_days d cross join lateral unnest(d.took_ms) as t(ms) cross join spans s group by 1, 2
),
-- 发给模型和搜索的每一次。没发出去的不算请求,连不上对方的算(那就是断线);自己停下的(收起、停止追踪)算请求、不算失败
calls as (
  select r.day, r.kind, r.task_key, r.visitor_id,
         case when r.status = 'settled' then coalesce(r.actual_cost_micros, r.reserved_cost_micros, 0) else 0 end as micros,
         coalesce(r.error_code, '') = 'expired' as unknown,
         coalesce(r.audit->>'providerFailure', '') = 'true'
           or (r.audit->>'failureCode' is not null and r.audit->>'failureCode' not in ('aborted', 'AbortError')) as failed
    from public.usage_reservations r
   where r.status in ('settled', 'released') and (coalesce(r.audit->>'billing', '') <> 'not_sent' or coalesce(r.audit->>'providerFailure', '') = 'true')
     and coalesce(r.error_code, '') <> 'reserve_unconfirmed'
),
requests as (
  select s.span, date_trunc(s.unit, c.day::timestamp)::date as since,
         count(*) filter (where c.failed and not c.unknown) as requests_failed,
         count(*) filter (where not c.unknown) as requests_total,
         count(*) filter (where c.unknown) as requests_unknown,
         sum(c.micros) filter (where c.kind = 'model') as model_micros,
         sum(c.micros) filter (where c.kind = 'search') as search_micros,
         sum(c.micros) filter (where c.task_key like 'chat:%') as turn_micros,
         count(distinct c.task_key) filter (where c.task_key like 'chat:%') as turns_paid
    from calls c cross join spans s group by 1, 2
),
-- 升级率(P-76):便宜的不行、换主模型重答的次数 ÷ 先问便宜的次数。没启用分流时是 0 / 0
routes as (
  select s.span, date_trunc(s.unit, r.day::timestamp)::date as since,
         count(*) filter (where r.audit->>'provider' = 'candidate' and r.audit->>'switchedFrom' is null) as asked_first,
         count(*) filter (where r.audit->>'switchedFrom' = 'candidate') as escalated
    from public.usage_reservations r cross join spans s
   where r.kind = 'model' and r.audit ? 'route' group by 1, 2
),
-- 试用的人按领取邀请的那天分组;第二天还没过完的先不算。开始记录以前来的人没有「第二天来没来」的记录,也不算
started as (
  select min(day) as day from public.visitor_days where opened
),
cohort as (
  select (v.created_at at time zone 'Asia/Shanghai')::date as day,
         exists (select 1 from public.visitor_days d where d.visitor_id = v.id and d.opened
                  and d.day = (v.created_at at time zone 'Asia/Shanghai')::date + 1) as back
    from public.visitors v, started
   where (v.created_at at time zone 'Asia/Shanghai')::date >= started.day
     and (v.created_at at time zone 'Asia/Shanghai')::date + 1 < (now() at time zone 'Asia/Shanghai')::date
),
retention as (
  select s.span, date_trunc(s.unit, c.day::timestamp)::date as since,
         count(*) filter (where c.back) as returned, count(*) as tried
    from cohort c cross join spans s group by 1, 2
),
keys as (
  select span, since from days union select span, since from requests union select span, since from retention union select span, since from routes
)
select k.span, k.since, coalesce(d.visitors, 0) as visitors,
       coalesce(d.cards_accepted, 0) || ' / ' || coalesce(d.cards_given, 0) as "采纳率",
       coalesce(d.cards_accepted, 0) as cards_accepted, coalesce(d.cards_given, 0) as cards_given,
       coalesce(d.turns_rephrased, 0) || ' / ' || coalesce(d.turns_clear, 0) as "重说率",
       coalesce(d.turns_rephrased, 0) as turns_rephrased, coalesce(d.turns_clear, 0) as turns_clear,
       coalesce(d.asks_wanted, 0) || ' / ' || coalesce(d.asks_total, 0) as "主动触达精确率",
       coalesce(d.asks_wanted, 0) as asks_wanted, coalesce(d.asks_total, 0) as asks_total,
       coalesce(d.asks_unwanted, 0) as asks_unwanted,
       coalesce(d.asks_total - d.asks_wanted - d.asks_unwanted, 0) as asks_unanswered,
       coalesce(q.requests_failed, 0) || ' / ' || coalesce(q.requests_total, 0) as "请求失败率",
       coalesce(q.requests_failed, 0) as requests_failed, coalesce(q.requests_total, 0) as requests_total,
       coalesce(q.requests_unknown, 0) as requests_unknown,
       coalesce(r.returned, 0) || ' / ' || coalesce(r.tried, 0) as "次日留存",
       coalesce(r.returned, 0) as returned, coalesce(r.tried, 0) as tried,
       round(w.p50)::integer as "端到端时延_P50_毫秒", round(w.p90)::integer as "端到端时延_P90_毫秒",
       coalesce(w.answers, 0) as answers_timed,
       round(coalesce(q.turn_micros, 0) / 1000000.0, 4) || ' 元 / ' || coalesce(q.turns_paid, 0) || ' 轮' as "单轮成本",
       round(q.turn_micros / 1000000.0 / nullif(q.turns_paid, 0), 4) as turn_yuan,
       coalesce(q.turn_micros, 0) as turn_micros, coalesce(q.turns_paid, 0) as turns_paid,
       round(coalesce(q.model_micros, 0) / 1000000.0, 4) as model_yuan,
       round(coalesce(q.search_micros, 0) / 1000000.0, 4) as search_yuan,
       coalesce(e.escalated, 0) || ' / ' || coalesce(e.asked_first, 0) as "升级率",
       coalesce(e.escalated, 0) as escalated, coalesce(e.asked_first, 0) as asked_first
  from keys k
  left join days d using (span, since)
  left join waits w using (span, since)
  left join requests q using (span, since)
  left join retention r using (span, since)
  left join routes e using (span, since)
 order by k.span, k.since desc;

revoke all on public.online_metrics from public, anon, authenticated;
grant select on public.online_metrics to service_role;
