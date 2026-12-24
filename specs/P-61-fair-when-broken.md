# P-61 出故障时不白扣、不丢回答

- 状态:已冻结(G3)
- 风险等级:R2
- 对应设计章节:docs/design/usage-guard-recovery.md、docs/design/personal-money-cap.md
- 依赖的前置 spec:P-43、P-47、P-57、P-59、P-60、P-63

## 1. 背景与目标

独立复测的结论:钱封得住、没有串号,但供应商或数据库一出故障,用户就白白用完额度,有时答好了也看不到。

线上 34 次真实调用里,输出最多 470 个 token,中位约 200,每次却按 4,096 预留。官方文档写明 429 不收费、搜索失败或没有结果不收费,超时和断线按实际用掉的收。

目标:没有答就不收钱;答了就一定给用户;还有钱就不说用完了。

## 2. 范围

做:

- 输出上限按用途定
- 对方明确回错误时退还,断线和超时按估算记
- 两个模型都用不了时先停一下
- 记账失败时后台重试,回答照样显示
- 重启和发布时等正在做的做完
- 停用或到期的邀请在占钱时拦住
- 查资料时留够写结论的钱
- 钱只是被占着时不说用完
- 全站停用时写日志、换说法

不做(明确写出):

- 不改提示词,输出上限除外
- 演示版的步骤不变
- 不改表,不改已有的账

## 3. 接口与数据结构

### 3.1 输出上限

| 用途 | 上限 |
| --- | --- |
| 对话、找资料、追踪结论 | 2,000 |
| 资料和清单 | 3,000 |
| 早报 | 不变(自己的变量) |

`LUMI_MODEL_MAX_OUTPUT_TOKENS` 仍是全站的最高值,两者取小。`model_attempt` 加 `truncated`:写满被截断是 `true`,没有是 `false`,没答成是 `null`。

### 3.2 没答成时怎么记

| 结果 | 钱 | 句数 |
| --- | --- | --- |
| 400、401、403、404、429、5xx,错误正文读不出来也算 | 退还 | 不扣 |
| 断线、超时 | 输入按字节数 ÷ 3,输出按 600 | 不扣 |
| 搜索失败、没有结果 | 退还 | — |
| 搜索断线 | 按一次搜索的价 | — |
| 收到了回答但读不出用量 | 按预留 | 照旧 |

界限写在 `docs/design/usage-guard-recovery.md`。

### 3.3 主模型先停一下

主模型连续 2 次 5xx、断线或超时,60 秒内不再发请求,对话直接说「我这边暂时连不上，这句没接住。过一会儿再说一遍就好。」。到点只放一个去试。停着的时候后台的检查不开始,恢复后再查。

快的回 400 也换主模型,并算一次用不了。主模型也回 400,才说「这句我没想明白，卡住了。」。

### 3.4 记账失败

`src/cloud/steady-db.ts`:结算、退还、确认句数失败时不影响回答,在后台按先后重试到成功。占钱带固定编号,重试只占一笔;一直连不上就说「暂时连不上」,可能占上的那笔等数据库恢复后退掉。日志:`bookkeeping_delayed`、`bookkeeping_recovered`、`bookkeeping_refused`。

### 3.5 重启和发布

收到停止信号后不接新的,等正在答、正在查的做完,最多 25 秒,再用最多 3 秒写完最后的账。没等到的那句写「刚才服务重启了，这句没接住。再说一遍就好。」。

第一次查资料没查完的,下次打开页面就接着查,一次最多 3 条。新的服务打开一个还在旧服务里回答的会话时,最多等 28 秒。

### 3.6 占钱时拦住

停用或到期的邀请返回 `{"state":"visitor","closed":true}`,旧应用当成额度用完。09:00 那一轮跳过这些人。

### 3.7 查资料留够写结论的钱

已经读到至少一页时,每一步之前先算:做完这一步,剩下的还够不够写结论。不够就停下,用已经读到的写。一个网页都没读到、或搜索全失败,照 P-63 算没查成。开始前至少要剩 0.5 元(以前 0.6 元),`LUMI_CHECK_MIN_COST_MICROS` 可以改。

### 3.8 钱只是被占着

`usage_status_with_cost` 多返回 `cost_held_micros`。算上占着的够用时,看板照常写「还能说 N 句」。说话时最多等 30 秒;等满了说没排上,不说用完。快的占不下就直接用主模型,不等。

### 3.9 全站停用

`usage_status_with_cost` 多返回停用的类型和时间。日志写 `{"event":"usage_guard_open","type":"cost_overrun","since":"…"}`,10 分钟最多一行。页面和对话写「Lumi 暂时停用了，我们在处理。看板上的待办和资料照常能看、能改。」。

### 3.10 数据库

`0007_lumi_fair_when_broken.sql` 只换函数,不改表和数据,可以重复执行。P-60 的应用在 0007 上照常能用,P-61 的应用在 0006 上也能用(没有 3.6、3.8、3.9 里靠数据库的部分)。回退把函数换回 0006 的原文。

## 4. 验收标准

- AC-1:按 3.1 发出和预留;截断时日志看得出来
- AC-2:按 3.2 退还,不扣句数
- AC-3:断线和超时按 3.2 估算
- AC-4:按 3.3 停和恢复,快的 400 换主模型
- AC-5:按 3.4,数据库断了回答照样显示,每笔只记一次
- AC-6:按 3.5
- AC-7:按 3.6
- AC-8:按 3.7,停下时一定有结论
- AC-9:按 3.8
- AC-10:按 3.9
- AC-11:0007 和回退都不动账

## 5. 测试要求

- `tests/cloud/fair-when-broken.test.ts`(AC-1、AC-4 到 AC-6、AC-8 到 AC-10)
- `tests/cloud/cloud-budget.test.ts`、`tests/cloud/patient-fetch.test.ts`(AC-2、AC-3)
- `tests/cloud/fast-chat.test.ts`(AC-4)、`tests/cloud/steady-db.test.ts`(AC-5)
- `tests/cloud/fair-migration.test.ts`(AC-7、AC-11)
- 本机真实 Postgres 上走一遍升级、回退、再升级

## 6. 涉及文件与依赖

`src/cloud/{steady-db,guard-log,budget,db,fast-chat,main,quota,round,session,attempt-log,patient-fetch,pages}.ts`、`src/billing/{call-boundary,cost}.ts`、`src/model/{busy,router,index,openai-compatible}.ts`、`src/tools/kimi-search.ts`、`src/assistant/{chat,quota}.ts`、`src/assistant/harness/{call,researcher}.ts`、`src/pa/{worker,catch-up,check-steps}.ts`、`src/server/pages/chat.ts`、`src/cli/{run,serve}.ts`、`supabase/`。新依赖:无。

## 7. 非功能要求

金额上限照旧。日志没有正文、邀请码、访客编号。

## 8. 发布、回滚与线上核实判据

先执行 `0007`,再部署应用。核实:说一句,`model_attempt` 带 `truncated:false`,看板的句数少 1。

回滚:先退应用,再执行 `supabase/rollback/0007_lumi_fair_when_broken.sql`。

## 9. 完成定义

- 所有 AC 有对应测试且通过;pnpm lint、typecheck、test 通过

## 10. 开放问题

无
