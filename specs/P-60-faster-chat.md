# P-60 对话先用快的模型

- 状态:已冻结(G3);高速模型那部分被 P-76 取代
- 风险等级:R2
- 对应设计章节:docs/design/personal-money-cap.md
- 依赖的前置 spec:P-43、P-47、P-57、P-59

## 1. 背景与目标

真实版说一句要等 7 到 17 秒,时间几乎都在模型那边。同一家的高速版参数一样,输出快 2 到 3 倍,单价是 2 倍;线上试过,模型那段从 5.2 秒降到 2.7 秒,一句从 0.049 元变成 0.100 元。

目标:用户说一句、在那里等的这一次用快的;快的用不了时,同一句里换回主模型,用户不用重说;两个都用不了时说实话。

## 2. 范围

做:

- 对话单独指定模型和单价
- 快的用不了时换回主模型,连续用不了就先停一阵
- 「够不够再说一句」的估算
- 用时写进日志;真实版等回答时看得勤一点
- 供应商那边出问题时换一种说法,不扣句数
- Lumi 在小窗里自己加了追踪,看板当场跟着变

不做(明确写出):

- 研究、写结论、复查、早报仍用主模型
- 演示版和本地版行为不变
- 不改提示词,不改数据库

## 3. 接口与数据结构

### 3.1 变量

`LUMI_CHAT_MODEL`,和 4 个单价 `LUMI_CHAT_INPUT_MICROS_PER_MILLION`、`LUMI_CHAT_OUTPUT_MICROS_PER_MILLION`、`LUMI_CHAT_CACHED_INPUT_MICROS_PER_MILLION`、`LUMI_CHAT_CACHE_WRITE_MICROS_PER_MILLION`。供应商、地址、密钥、思考档位和主模型相同。

- 都不填或留空:和以前完全一样
- 5 个都填、单价都是正整数,并且主模型的价格表配全:开
- 其他情况:不开,用主模型,启动日志写出是哪个变量。真实版照常开启

### 3.2 换回主模型

只接 `complex_reasoning`,只有对话用它。

| 快的结果 | 换主模型 | 快的那次怎么记账 |
| --- | --- | --- |
| 429(任何类型)、503、401、403、404 | 是 | 退还预留 |
| 其他 5xx、408、断网 | 是 | 按预留记 |
| 30 秒没答完 | 是 | 按预留记 |
| 剩的钱占不下 | 是 | 没有发出 |
| 400、回答读不懂 | 否 | 按现有规则 |
| 用户取消 | 否 | 按现有规则 |

- 快的这一路不等着重试
- 换了模型也只算一句话
- 两个都占不下才算额度用完

### 3.3 先停一阵

全站共用一个计数。连续 2 次用不了(表里前三行),10 分钟内直接用主模型,写一行 `{"event":"chat_model_paused","minutes":10,"reason":"429 exceeded_current_quota_error"}`。到点只放一句去试:成功就恢复,用不了再停 10 分钟。重启后重新数。

### 3.4 够不够再说一句

`status` 按 16 KB 的请求、主模型的单价估(以前约 8 KB)。输出上限 4096 时是 0.385 元。

### 3.5 日志

- `cloud_config` 加 `chat_model`,没开是 `null`
- `model_attempt` 加 `latency_ms`,从发出到收完,主模型的包括忙时等的时间;快的 `provider` 写 `chat`

### 3.6 页面

真实版的对话在等回答时每 1 秒看一次。第一次追踪的进度、演示版和本地版仍是 2 秒。

### 3.7 没答成时说什么

`src/model/busy.ts` 加 `isModelDown(error)`,和 `isModelBusy` 放在一起,换不换主模型也用这两个判断。只看错误类型和状态。`ChatResult` 失败时可以带 `down: true`。

| 主模型也没答成,原因是 | 写什么 | 扣句数 |
| --- | --- | --- |
| 欠费的 429、401、403、404、408、503 以外的 5xx、断网、超时 | 我这边暂时连不上，这句没接住。过一会儿再说一遍就好。 | 不扣 |
| 其他 429、503、被自己的额度拦下 | 照 P-59 | 不扣 |
| 400、回答读不懂、格式不对 | 这句我没想明白，卡住了。 | 照旧 |

这改了 P-57 3.6:500、504、断线、超时仍按预留记账,但不再算一句话。

### 3.8 自动加的追踪

小窗里新出现的回答带自动加的追踪时,告诉外面的看板看一次。普通回答不叫。演示站的看板不动。

## 4. 验收标准

- AC-1:只有对话用快的,按它的单价记账,请求参数和主模型一样,日志写 `chat` 和用时
- AC-2:按 3.2 换或不换;被拒绝的退还,只算一句话
- AC-3:按 3.3 停和恢复,同时来几句只放一句去试
- AC-4:剩的钱只够主模型就用主模型,两个都不够才算用完
- AC-5:按 3.4 估
- AC-6:变量不填、不全、不合法时按 3.1
- AC-7:刷新间隔按 3.6
- AC-8:按 3.7 说,按错误类型和状态判断
- AC-9:按 3.8,一条自动追踪只叫一次

## 5. 测试要求

- `tests/cloud/fast-chat.test.ts`(AC-1 到 AC-6)
- `tests/cloud/fast-chat-entry.test.ts`(AC-1、AC-2、AC-6、AC-7,走线上入口)
- `tests/cloud/busy.test.ts`(AC-8)、`tests/server/panel-and-page.test.ts`(AC-9)
- 本机真实 Postgres 上确认现有的预留和结算函数接受 `chat` 和它的单价

## 6. 涉及文件与依赖

`src/cloud/{fast-chat,main,budget,attempt-log}.ts`、`src/model/{latency,router,index}.ts`、`src/model/busy.ts`、`src/assistant/chat.ts`、`src/pa/worker.ts`、`src/server/{handler,pages/chat}.ts`、`src/cli/serve.ts`、`public/lumi.js`。新依赖:无。

不改:`src/cloud/patient-fetch.ts`、`src/server/copy.ts`、`supabase/`。

## 7. 非功能要求

金额上限照旧。日志没有正文、邀请码、访客编号。

## 8. 发布、回滚与线上核实判据

部署应用,再填 5 个变量。核实:启动日志 `chat_model` 是快的模型;说一句,`model_attempt` 的 `provider` 是 `chat`。

回滚:删掉 `LUMI_CHAT_MODEL` 和 4 个单价,重启。

## 9. 完成定义

- 所有 AC 有对应测试且通过;pnpm lint、typecheck、test 通过

## 10. 开放问题

无
