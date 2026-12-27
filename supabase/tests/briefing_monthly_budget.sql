-- 在一次性本地 PostgreSQL 上、应用 0001..0010 后执行：
-- docker exec -i <container> psql -v ON_ERROR_STOP=1 -U postgres < supabase/tests/briefing_monthly_budget.sql

begin;

-- 旧系统只有混合 token 时，必须先保守核账，不能把开通月当成 0 元。
insert into public.daily_usage(day, tokens) values ('2026-12-01', 12345);
do $$
declare v jsonb;
begin
  v := public.briefing_budget_status('2026-12-26', 511400);
  if v->>'state' <> 'pricing' then raise exception 'legacy mixed usage must fail closed: %', v; end if;
end;
$$;
select public.reconcile_briefing_legacy_cost('2026-12-01', 250000, 'local-test-evidence-2026-12');
select public.reconcile_briefing_legacy_cost('2026-12-01', 250000, 'local-test-evidence-2026-12');

-- 已有逐笔旧早报同样按 task_key 实时归属；重复核账不会翻倍。
insert into public.usage_reservations
  (day, idempotency_key, scope, kind, task_key, reserved_tokens, actual_tokens, status,
   expires_at, reserved_cost_micros, actual_cost_micros, pricing_policy, settled_at)
values
  ('2026-12-24', 'old-briefing', 'background', 'model', 'daily:2026-12-24', 1, 1, 'settled',
   '2026-12-24T00:10:00Z', 300000, 300000, 'local-test', '2026-12-24T00:00:01Z');
do $$
declare v jsonb;
begin
  v := public.briefing_budget_status('2026-12-26', 511400);
  if (v->>'spent_micros')::bigint <> 550000 then raise exception 'historical cost mismatch: %', v; end if;
end;
$$;

-- 迁移后旧应用 daily:* 外呼被拦；新 briefing:* 不借旧累计池，但仍占每日池。
do $$
declare v jsonb;
begin
  v := public.reserve_usage_with_cost(
    '2026-12-26', 'old-app', null, 'background', 'search', 'daily:2026-12-26',
    1, 1000000, 1000000, 1000000, 1, 1, 1, 1, '2026-12-26T00:10:00Z', 30000, 'local-test'
  );
  if v->>'state' <> 'pricing' then raise exception 'old app must be blocked: %', v; end if;
  v := public.reserve_usage_with_cost(
    '2026-12-26', 'new-app', null, 'background', 'model', 'briefing:2026-12-26:first',
    100, 1000000, 1000000, 1000000, 1, 1, 1, 1, '2026-12-26T00:10:00Z', 421400, 'local-test'
  );
  if v->>'state' <> 'reserved' then raise exception 'new monthly briefing must bypass only trial pool: %', v; end if;
  v := public.usage_status('2026-12-26', null, 1000000, 1000000, 1000000, 1000000, 1000000, 1000000, 1000000);
  if (v->>'trial_global_remaining')::bigint <> 987654 then raise exception 'monthly briefing leaked into trial pool: %', v; end if;
end;
$$;

-- 最后一笔可以恰好占到 10 元，下一笔拒绝；重复结算只记一次。
insert into public.usage_reservations
  (day, idempotency_key, scope, kind, task_key, reserved_tokens, actual_tokens, status,
   expires_at, reserved_cost_micros, actual_cost_micros, pricing_policy, settled_at)
values
  ('2027-01-01', 'january-old', 'background', 'model', 'briefing:2027-01-01:first', 1, 1, 'settled',
   '2027-01-01T00:10:00Z', 9500000, 9500000, 'local-test', '2027-01-01T00:00:01Z');
do $$
declare v jsonb; rid uuid;
begin
  v := public.reserve_usage_with_cost(
    '2027-01-31', 'january-last', null, 'background', 'model', 'briefing:2027-01-31:first',
    1, 1000000, 1000000, 1000000, 1, 1, 1, 1, '2027-01-31T00:10:00Z', 500000, 'local-test'
  );
  if v->>'state' <> 'reserved' then raise exception 'exact last call rejected: %', v; end if;
  rid := (v->>'reservation_id')::uuid;
  perform public.settle_usage(rid, '{"actualTokens":1,"actualCostMicros":500000,"ceilingTokens":1,"ceilingCostMicros":500000}'::jsonb);
  perform public.settle_usage(rid, '{"actualTokens":1,"actualCostMicros":500000,"ceilingTokens":1,"ceilingCostMicros":500000}'::jsonb);
  v := public.reserve_usage_with_cost(
    '2027-01-31', 'january-over', null, 'background', 'search', 'briefing:2027-01-31:search',
    1, 1000000, 1000000, 1000000, 1, 1, 1, 1, '2027-01-31T00:10:00Z', 1, 'local-test'
  );
  if v->>'state' <> 'cost' then raise exception 'monthly cap crossed: %', v; end if;
  v := public.briefing_budget_status('2027-01-31', 1);
  if (v->>'spent_micros')::bigint <> 10000000 then raise exception 'duplicate settlement or last-call error: %', v; end if;
  v := public.briefing_budget_status('2027-02-01', 511400);
  if v->>'state' <> 'available' or (v->>'remaining_micros')::bigint <> 10000000 then
    raise exception 'new month did not reset: %', v;
  end if;
end;
$$;

-- 月初复试会优先给后续天数留日均份额；同金额首轮仍可走。
do $$
declare first_call jsonb; retry_call jsonb;
begin
  first_call := public.reserve_usage_with_cost(
    '2027-03-01', 'march-first', null, 'background', 'model', 'briefing:2027-03-01:first',
    1, 1000000, 1000000, 1000000, 1, 1, 1, 1, '2027-03-01T00:10:00Z', 440900, 'local-test'
  );
  retry_call := public.reserve_usage_with_cost(
    '2027-03-01', 'march-retry', null, 'background', 'model', 'briefing:2027-03-01:retry',
    1, 1000000, 1000000, 1000000, 1, 1, 1, 1, '2027-03-01T00:10:00Z', 440900, 'local-test'
  );
  if first_call->>'state' <> 'reserved' or retry_call->>'state' <> 'cost' then
    raise exception 'retry fairness mismatch: first %, retry %', first_call, retry_call;
  end if;
end;
$$;

rollback;
