# usage_overrun 人工恢复

`usage_overrun` 表示供应商报告的实际用量超过天花板（请求体 1 字节 1 个输入 token，加输出上限）。正常计费到不了这个数，出现就说明计费方式和配置不一致。系统会跨日、跨重启停止新的付费调用；恢复不是清零预算，而是受权运维在核账后的显式确认。

## 只超过预留，不用恢复

预留按 2 字节 1 个输入 token 算（P-57）。实际超过预留、没超过天花板时，系统按实际记账，不停用，也不产生事故。审计里的 `overrunTokens`、`costOverrunMicros` 是超出的部分。

代价：一份邀请最多可能多花「最后几次没结算的调用」的差额，之后的调用照样被拦。一次调用的差额最大是「请求字节数 ÷ 2 × 输入单价」，按线上实测的密度（1 个 token 合 3.43 到 4.73 字节）是 0 元。

## 3 元的界限（P-61）

账上记的和对方真收的，只在下面几种情况会不一样：

| 情况 | 账上记 | 真花最多是账上的几倍 |
| --- | --- | --- |
| 正常答完 | 对方报的用量 | 1 倍 |
| 断线、超时 | 输入按字节数 ÷ 3，输出按 600 | 对话、找资料、追踪结论 3.4 倍；资料和清单 5 倍 |
| 对方明确回了错误（400、401、403、404、429、5xx） | 不记 | 对方不收费时没有差别；如果 5xx 其实收费，账上看不到 |
| 搜索失败、没有结果 | 不记 | 同上，官方写明不收费 |
| 回答收到了但读不出用量 | 按预留 | 2 倍以内 |

倍数是极端情况：1 个字节就是 1 个 token，输出写满上限，每一次都断线，对方每一次都收全价。3 元的邀请因此有这几个数：

- **按实测的密度和输出（不到 470 个 token）**：断线记的比真花的多，真花不超过 3 元。
- **没有断线，按最密计费、输出写满**：超出的是最后同时在答的几次的输入差额。40 人同时说话的极端测试里，真花 4.06 元，账上也是 4.06 元，之后一次也没再发。
- **每一次都断线，再加上最密、写满**：P-66 以前，一个人每 10 秒说一遍，21 分钟就能走到真花 8.61 元、账上 2.80 元。P-66 起一天坏满 20 次就停，同样的条件下当天真花 7.49 元、账上 2.44 元。第二天还能接着坏，理论上仍不超过 15 元。

次数从用量记录里数：断线、超时、5xx 的那一行，`audit` 里有 `providerFailure: true`。

断线多的那几天，用这条查询找出估算的调用，和供应商账单核对：

```sql
select created_at, reserved_cost_micros, actual_cost_micros
from public.usage_reservations
where audit::text like '%estimated_failure_usage%'
order by created_at desc;
```

对方如果对 5xx 收费，账单会比账上多，同一份邀请一天坏满 20 次就停（P-66），按实测的密度一天最多约 2 元；另外连着去试都不行时，停的时间从 1 分钟加长到 5 分钟。这些 5xx 仍不记账。核对账单时发现有收费，就要把 5xx 改回按估算记。

这条查询如果经常有结果，说明预留公式该调了：

```sql
select created_at, reserved_tokens, actual_tokens, reserved_cost_micros, actual_cost_micros
from public.usage_reservations
where status = 'settled' and error_code is null
  and (actual_tokens > reserved_tokens or actual_cost_micros > reserved_cost_micros)
order by created_at desc;
```

应用没传天花板时（旧版本），超过预留仍按天花板处理，会停用。

## 怎么知道停了

应用日志会有一行 `{"event":"usage_guard_open","type":"usage_overrun","since":"…"}`，`type` 也可能是 `cost_overrun`。没有正文、邀请码、访客编号，10 分钟最多一行；没有人打开页面或说话时不会写。用户看到的是「Lumi 暂时停用了，我们在处理。看板上的待办和资料照常能看、能改。」。

日志要能看到类型，数据库需要先升到 `0007`。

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

## 金额超过天花板（cost_overrun）

供应商实付超过金额天花板时，记录的 `error_code` 是 `cost_overrun`，所有带金额上限的调用都会停。它没有恢复函数，因为正常情况下不会发生：出现就说明单价或计费方式和配置不一致。先核对账单并改正价格配置，再由受权运维执行：

```sql
update public.usage_reservations
   set error_code = 'cost_overrun_reconciled',
       audit = audit || jsonb_build_object('reconciliationRef', 'billing-ticket-id')
 where error_code = 'cost_overrun';
```

实付金额保留原值，仍算进上限。
