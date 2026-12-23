# usage_overrun 人工恢复

`usage_overrun` 表示供应商报告的实际用量超过调用前预留。系统会跨日、跨重启停止新的付费调用；恢复不是清零预算，而是受权运维在核账后的显式确认。

## 前提

1. 停止创建新的真实任务，等待所有已发出的模型与搜索调用完成。
2. 对照供应商账单核实每条 `usage_guard_incidents` 的实际费用；不得把内部 token 估算当账单。
3. 核实当日和试用全周期的全站、交互、单人、后台硬上限仍有余量。若要提高任何上限，须另行获批，不能借恢复操作提额。
4. 记录不含用户正文、密钥或个人信息的核账工单号，作为 `p_reconciliation_ref`。

## 操作

仅使用 Supabase `service_role` 在受控运维会话执行；`anon` 和 `authenticated` 没有函数权限。

先只读取得当前未恢复的最新代次和差额：

```sql
select generation, reservation_id, reserved_tokens, actual_tokens,
       overrun_tokens, detected_at
from public.usage_guard_incidents
where status = 'open'
order by generation;
```

确认账单和硬上限后，用查询得到的最大 `generation` 调用：

```sql
select public.recover_usage_guard(
  /* p_expected_generation */ 123,
  /* p_reconciliation_ref */ 'billing-ticket-id',
  /* p_day */ current_date,
  /* 当日全站、单人、后台 */ 10000, 5000, 1000,
  /* 全周期全站、交互、单人、后台 */ 10000, 9000, 5000, 1000
);
```

函数会在同一全局事务锁内拒绝：陈旧代次、仍有在途预留、核账限额无剩余、无事故或非法参数。并发重复只有第一次返回 `reconciled`，之后返回 `already_reconciled`；新事故不会被旧代次确认覆盖。

## 验证与回退

恢复后检查事故行仍保留 `reserved_tokens`、`actual_tokens`、`overrun_tokens`、核账引用和确认限额；原预留行保留实际用量与审计，并标记 `usage_overrun_reconciled`。再用普通状态接口确认仍按硬上限计算，不要用真实模型做探测。

若迁移或应用需要回退：先关闭真实模式并回退应用，再执行 `supabase/rollback/0003_lumi_usage_guard_recovery.sql`。回退脚本不删除费用证据，只把全部历史事故恢复为 fail-closed 并移除恢复入口。

## 金额超过预留（cost_overrun）

供应商实付超过预留金额时，记录的 `error_code` 是 `cost_overrun`，所有带金额上限的调用都会停。它没有恢复函数，因为正常情况下不会发生：出现就说明单价或计费方式和配置不一致。先核对账单并改正价格配置，再由受权运维执行：

```sql
update public.usage_reservations
   set error_code = 'cost_overrun_reconciled',
       audit = audit || jsonb_build_object('reconciliationRef', 'billing-ticket-id')
 where error_code = 'cost_overrun';
```

实付金额保留原值，仍算进上限。
