# 本人单邀请 3 元全周期硬上限

这套金额账本只对 `cost_subject = owner-trial-v1` 的单份邀请生效。3 元以整数微元保存为 `3,000,000`；它不按天重置，不会给旧邀请或其他访客增加额度，旧访客仍受原 token 日限和全周期限额约束。

## 计价契约

- Kimi 的总输入 `I = 普通未命中 U + 缓存命中 H + 缓存写入 W`，三类互斥；输出已包含推理 token，不重复相加。
- 钱记在邀请的 `cost_subject` 名下；删除数据再领取、跨日、重启都不会重置。预留过期仍未结算的，按预留记为已花；结果晚到时再改正。
- 调用前以真正发出的请求体的 UTF-8 字节数除以 2 作为输入 token 预留（字节数本身是天花板，见 P-57），以 `max_completion_tokens` 作为含推理的输出上界；输入按当前模型和 TTL 下三类单价的最高者预留。
- 成功后按供应商返回的 `I/H/W/O` 分类别结算。供应商没报 `W` 时，普通输入按 `U`、`W` 里贵的单价算；报 0 不当成免费。若几处 `H` 不一致或 `H + W > I`，回答照常返回，全部输入 `I` 按三类单价的最高者结算，并在日志和审计里标出；断线、超时按估算结算（输入按字节数 ÷ 3，输出按 600）；收到了回答但读不出用量的按预留结算；对方明确回了错误（400、401、403、404、429、5xx）就是没有答，退还预留；搜索失败或没有结果也退还。
- 预留不是严格上界：按实测密度，一份 3 元的邀请真花不超过 3 元；极端情况的界限见 `docs/design/usage-guard-recovery.md`。
- 停用或到期的邀请在占钱这一步就拦住，已经打开的会话和正在查的也一样。
- 查资料前至少要剩 0.5 元（`LUMI_CHECK_MIN_COST_MICROS`）；查到一半，如果再查一步就不够写结论，就停下来用已经读到的写。
- 搜索按已核对的单次最坏价格预留和结算。价格、模型 ID、TTL 或搜索上界有任一未知/不匹配，金额受保护的邀请在 fetch 前返回 `pricing`，不外呼。
- `pricing_policy` 必须对应复核日期/版本。价格会变化，不能把任意 token 数直接称为人民币限额。

数据库审计不存请求正文或访客身份，只存预留/实付微元、模型 ID、TTL、价格版本、输入/命中/写入/输出、搜索次数、失败分类和结算依据。

## 最小配置

以下值是 2026-12-23 复核的 `kimi-k3.1-pro` 5 分钟档示例：普通输入与写入 ¥13/MTok、命中 ¥1.3/MTok、输出 ¥68/MTok。上线前仍须再次核对官方价格和真实搜索合同。

```text
LUMI_COST_POLICY_ID=kimi-k3.1-pro-5m-2026-12-23
LUMI_ORIGINAL_INPUT_MICROS_PER_MILLION=13000000
LUMI_ORIGINAL_OUTPUT_MICROS_PER_MILLION=68000000
LUMI_ORIGINAL_CACHED_INPUT_MICROS_PER_MILLION=1300000
LUMI_ORIGINAL_CACHE_WRITE_MICROS_PER_MILLION=13000000
LUMI_SEARCH_MAX_COST_MICROS=<核对后的单次最坏微元>
```

启用候选模型时还必须配置同一组 `LUMI_CANDIDATE_*` 价格；否则本人邀请不会发出候选调用，也不会静默回退消耗未知费用。

对话可以单独用快的模型(可选,见 `specs/P-60-faster-chat.md`)。5 个变量要一起填,缺一个就不开快的,用主模型。以下是 2026-12-23 `kimi-k3.1-pro-highspeed` 的官方价格:

```text
LUMI_CHAT_MODEL=kimi-k3.1-pro-highspeed
LUMI_CHAT_INPUT_MICROS_PER_MILLION=26000000
LUMI_CHAT_OUTPUT_MICROS_PER_MILLION=136000000
LUMI_CHAT_CACHED_INPUT_MICROS_PER_MILLION=1300000
LUMI_CHAT_CACHE_WRITE_MICROS_PER_MILLION=26000000
```

## 上线顺序（需另行批准）

1. 备份 Supabase；确认当前没有在途调用。
2. 依次执行 `0002` 到 `0007` 六个迁移。
3. 按官方模型、5m TTL 和搜索合同复核并配置价格；部署应用。先用普通状态接口确认金额邀请会显示剩余微元，不用真实模型探测。
4. 确认旧版本的服务已经停掉：旧版本不记金额。再仅由 `service_role` 调用 `create_personal_cost_invite(..., 3000000)` 一次。函数独立于旧邀请容量、`max_visitors=1` 且幂等；不得在日志或工单中输出返回的邀请码。
5. 正常领取后再做一条最小真实调用；对照供应商账单与去敏审计。未经批准不得充值、提额或重置账本。

回退必须先关闭真实模式和回退应用，再执行 `0004` 回退脚本。金额列、邀请、用户数据和费用证据均保留。
