# P-66 独立复测后的修补

- 状态:已冻结(G3)
- 风险等级:R1
- 对应设计章节:PRD 5.2、`docs/design/usage-guard-recovery.md`
- 依赖的前置 spec:P-53、P-58、P-61、P-62、P-63

## 1. 背景与目标

独立复测的结论是 10 个人可以放,另外报了 8 处问题。这一批修这 8 处,不改数据库。

## 2. 范围

做:

- 额度加上去、邀请恢复以后,打开页面就接着查。邀请停用或到期不算额度用完。
- 停止时等记账和内容写完,最长到说好的时限。
- 主模型停着时,去试的那个 20 秒没回就放下一个;一直试不成,停的时间加长到最多 5 分钟。
- 同一份邀请一天内断线、超时、5xx 满 20 次,当天不再替它发请求。
- 因为模型停着没做成的那一趟,不算进一天 8 趟。
- 回答写到上限被截断后,不再原样重问。
- 删数据的三处说法改准。
- 两个实例同时各收到一句时,两句都留下。

不做(明确写出):

- 不加数据库迁移,不改记账的算法。
- 不动排队和限速(P-62)、省处理器(P-64)、每天问几件(P-67)。
- 旧实例答得很慢、又没收到停止信号时,新实例仍只等 28 秒。

## 3. 接口与数据结构

```ts
// 预算:closed 是邀请停用或到期,failures 是今天坏的次数太多
class BudgetError { reason: UsageBlockReason | "unknown" | "closed" | "failures" }
interface FailureCap { over(visitorId: string): Promise<boolean>; known(visitorId: string): boolean; hit(visitorId: string): void }
interface CloudDb { failuresOn(visitorId: string, day: string): Promise<{ subject: string; count: number }> }

// 额度:failures 只在内存里传,存进数据的仍是 today,旧版本认得
type QuotaStop = "trial" | "today" | "failures";
interface QuotaGate { ended?(error: unknown): boolean; enough?(): Promise<boolean> }

// 去试的那一个
interface Turn { readonly probe: number | null }
interface FastLane { enter(): Turn | null; paused(): boolean; shaky(): boolean }
```

用量记录的 `audit` 多一个 `providerFailure: true`,重启后靠它把次数数回来。

## 4. 验收标准

- AC-1:停用、到期不记「额度用完」,不留失败记录。钱够了,打开页面就去掉「停在这里」接着查;今天查过的不重复;剩的没变多不反复开始。
- AC-2:停止时没有别的事撑着,也等到记账写完或到时限;会话收起时内容没存上,在时限内一直重试。
- AC-3:去试的 20 秒没回就放下一个;它成了就恢复,前一个晚到的失败不算。
- AC-4:主模型连着试不成,停 1、2、4、5、5 分钟;试成一次回到 1 分钟。
- AC-5:一份邀请一天坏满 20 次就不再发请求,句数不扣,页面、看板、对话、追踪都写「今天连不上的次数太多」;重启后接着数,第二天重新算。用户自己停下的、没发出去的、429 不算。
- AC-6:因为模型停着没做成的一趟不算进 8 趟;停过还没恢复时一次只派一位去试,没试过的先来;恢复以后当天照样查完。
- AC-7:对话被截断时只问一次,用已经写出来的几句,不给卡片。写结论被截断时带一句「写短一点」再问一次,写了一半的不带回去。
- AC-8:删除出错写「不确定删掉没有」;凭码删除找不到人写「没有找到」;删完再点一次写「可能已经删掉了」。
- AC-9:两个实例同时各收到一句:两句都在,只问一次模型,没问的那句说明白,不扣句数。

## 5. 测试要求

- 单元测试(禁止真实模型与网络):`tests/cloud/retest-fixes.test.ts`(AC-1 到 AC-7、AC-9)、`tests/cloud/find-your-way-back.test.ts`(AC-8)、`tests/assistant/harness/call.test.ts`(AC-7)。
- 集成测试:复测的复现脚本在本机的真 Postgres 上重跑。
- 评测集指标(如适用):不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:`src/cloud/`(`provider-queue.ts` 除外)、`src/assistant/{chat,check,material,quota,cut-reply}.ts`、`src/assistant/harness/call.ts`、`src/cli/{run,serve}.ts`、`src/pa/{catch-up,check-steps,watch-view,worker}.ts`、`src/server/{copy,handler}.ts`、`src/server/pages/chat.ts`、对应测试、`docs/design/usage-guard-recovery.md`。

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`supabase/`、`public/`、`src/demo/`、`.github/`、`src/cloud/provider-queue.ts`

## 7. 非功能要求

每位用的人每天、每个实例多查两次数据库(数今天坏了几次)。只有追踪停在那里时,打开页面才多看一次额度。对话问模型之前先存一次,写的次数不变。

## 8. 发布、回滚与线上核实判据

不需要升级数据库。旧应用能读新数据,可以直接退回。发布后看日志:停止时不再出现「退出时还有记账没写完」;`main_model_paused` 的 `minutes` 会是 1 到 5。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 回执完整

## 10. 开放问题

无
