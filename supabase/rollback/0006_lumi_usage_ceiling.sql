-- 回到「超过预留就全站停用」：settle_usage 换回 0004 的版本。应用不用先退，新代码多交的天花板会被忽略。
-- 不改任何记账行；序列的权限不放回去。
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
