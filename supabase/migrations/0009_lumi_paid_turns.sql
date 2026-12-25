-- P-78: 「单轮成本」的分母只数花过钱的对话轮次;被挡下、没发出去的那几轮不算(P-75 本来就是这么写的)。
-- 只重建 0008 的那个视图,列、口径的其他部分和权限都不变;不动任何表和数据,重复执行没有影响。新旧应用都能用。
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
         count(distinct c.task_key) filter (where c.task_key like 'chat:%' and c.micros > 0) as turns_paid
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
