-- P-57: 实际超过预留但没超过天花板,按实际记账、记下差额,不停用;超过天花板才全站停用。
-- 天花板由应用放在 p_audit 里(ceilingTokens、ceilingCostMicros),函数签名不变,新旧代码都能用。

create or replace function public.settle_usage(p_reservation uuid, p_audit jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  v_reserved bigint;
  v_actual bigint;
  v_ceiling bigint;
  v_reserved_cost bigint;
  v_actual_cost bigint;
  v_ceiling_cost bigint;
  v_error text;
begin
  perform pg_advisory_xact_lock(hashtextextended('lumi-usage-global', 0));
  select reserved_tokens, reserved_cost_micros into v_reserved, v_reserved_cost
    from public.usage_reservations where id = p_reservation and (status = 'reserved' or error_code = 'expired') for update;
  if not found then return; end if;
  v_actual := greatest(coalesce((p_audit->>'actualTokens')::bigint, v_reserved), 0);
  v_actual_cost := case when v_reserved_cost is null then null
    else greatest(coalesce((p_audit->>'actualCostMicros')::bigint, v_reserved_cost), 0) end;
  -- 旧代码不传天花板:预留就是天花板,和以前一样
  v_ceiling := greatest(v_reserved, coalesce((p_audit->>'ceilingTokens')::bigint, v_reserved));
  v_ceiling_cost := greatest(v_reserved_cost, coalesce((p_audit->>'ceilingCostMicros')::bigint, v_reserved_cost));
  v_error := case when v_actual_cost > v_ceiling_cost then 'cost_overrun'
                  when v_actual > v_ceiling then 'usage_overrun' else null end;
  update public.usage_reservations
     set status = 'settled', actual_tokens = v_actual, actual_cost_micros = v_actual_cost,
         error_code = v_error,
         audit = (p_audit - 'requestText' - 'responseText' - 'query' - 'content')
           || case when v_actual > v_reserved then jsonb_build_object('overrunTokens', v_actual - v_reserved) else '{}'::jsonb end
           || case when v_actual_cost > v_reserved_cost
                   then jsonb_build_object('costOverrunMicros', v_actual_cost - v_reserved_cost) else '{}'::jsonb end
           || case when v_error is not null then jsonb_build_object('guarded', true) else '{}'::jsonb end,
         settled_at = now()
   where id = p_reservation;
end;
$$;

-- Supabase 会给新建的序列默认权限;事故编号只有服务角色用得到
revoke all on sequence public.usage_guard_incidents_generation_seq from public, anon, authenticated;
