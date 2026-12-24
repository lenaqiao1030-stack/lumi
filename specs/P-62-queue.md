# P-62 人多时自己排队

- 状态:已冻结(G3)
- 风险等级:R2
- 对应设计章节:docs/design/personal-money-cap.md
- 依赖的前置 spec:P-57、P-59、P-60、P-61

## 1. 背景与目标

供应商按账号限速:累计充值 50 元时,模型同时 15 个、每分钟 100 次,搜索每秒 3 次,两边分开算。以前请求直接发,人一多就被拒绝,用户看到「我没排上」,第一次查资料写「没查成」。

目标:自己先排好队再发。用户在等的对话最先,排得到的都答上、都查成。

## 2. 范围

做:

- 发给供应商的请求都过一道闸
- 对话、刚点的第一次、每天的,分三级先后
- 排队的时间不算进回答的时限,等得久了写清前面还有几位
- 对方仍说太快时,按它说的等,再排
- 第一次追踪在排队时写「排队中」

不做(明确写出):

- 不改提示词,不改数据库
- 演示版和本地版不排队,行为不变
- 几个实例之间不共享名额

## 3. 接口与数据结构

### 3.1 变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `LUMI_PROVIDER_CONCURRENCY` | 14 | 模型同时几个 |
| `LUMI_PROVIDER_RPM` | 95 | 模型每分钟几次 |
| `LUMI_SEARCH_QPS` | 3 | 搜索每秒几次 |

都可以不填。快的和主模型共用一份,搜索单独算。备用模型换了一家时不占这里的名额。启动日志 `cloud_config` 加 `limits`。

### 3.2 闸口

`src/cloud/provider-queue.ts`,包在 `fetch` 外面,重试也要重新过闸。读完回答才算做完。每分钟按任意 61 秒算,每秒按任意 1.1 秒算,给路上的快慢留余量。

### 3.3 先后

| 级 | 是什么 | 最多占 |
| --- | --- | --- |
| 1 | 对话 | 全部 |
| 2 | 从来没查成过的追踪、资料、清单 | 和第 3 级一起,八成 |
| 3 | 每天 09:00 的检查、更新资料、早报 | 五成 |

同一级先来先走。比例对「同时几个」和「每分钟几次」都算,至少是 1。

查资料要问好几次,所以同时开始的件数也按第 2、3 级的比例限制:排到了才开始,先开始的先做完。

### 3.4 时限

排队时,外面套着的时限都停表:对话 90 秒、快的 30 秒、查资料 300 秒、工具 15 秒。`latency_ms` 也不含排队。

一句对话一共最多排 75 秒,别的一次请求最多排 8 分钟,都是「还没发出去」:不记钱,不扣句数。写一行 `{"event":"provider_queue_full","kind":"model","rank":0,"waited_ms":75000,"refused":false}`。

### 3.5 页面

- 对话排了 5 秒以上:「现在人有点多，前面还有 3 位…」,前面没有人时「现在人有点多，马上就到你…」
- 排满 75 秒才说「现在人有点多，我没排上。过一会儿再说一遍就好。」
- 还没开始的检查和资料:「排队中，排到就开始查。」,对话、追踪、待办、目标页都这样写;看板上只有排队的时也这样写

### 3.6 对方仍说太快

| 对方回的 | 怎么办 |
| --- | --- |
| `rate_limit_reached_error`,搜索的 429 | 不算坏了。按 `Retry-After` 等(最多 60 秒);没写就等到下一个时间窗,最多 10 秒试一次。全站一起停,到点先放一个去试。写一行 `provider_rate_limited` |
| `engine_overloaded_error` | 换主模型,快的停 1 分钟,一次就停 |
| 欠费的 429、其他错误 | 照 P-60、P-61 |

## 4. 验收标准

- AC-1:按 3.1、3.2 限速
- AC-2:按 3.3 分先后,总给对话留着位置
- AC-3:按 3.4、3.5,排队不算时限,最多排 75 秒
- AC-4:按 3.6
- AC-5:排队时不写「没查成」,排到了就查

## 5. 测试要求

- `tests/cloud/provider-queue.test.ts`(AC-1 到 AC-5)
- `tests/cloud/startup-log.test.ts`、`tests/cloud/fast-chat-entry.test.ts`(AC-1,走线上入口)
- 本机真实 Postgres、100 人 5 秒内到:假模型同时只接 15 个、每分钟只接 100 次,假搜索每秒只接 3 次

## 6. 涉及文件与依赖

`src/cloud/{provider-queue,retry-after,patient-fetch,fast-chat,main,session,attempt-log}.ts`、`src/agent/{time-limit,loop}.ts`、`src/assistant/turns.ts`、`src/assistant/harness/call.ts`、`src/model/{busy,latency,openai-compatible}.ts`、`src/tools/kimi-search.ts`、`src/cli/{run,serve}.ts`、`src/pa/{check-steps,watch-view}.ts`、`src/server/{copy,handler}.ts`、`src/server/pages/{board,chat}.ts`。新依赖:无。

## 7. 非功能要求

100 人同时用,内存不超过 400 MB。日志没有正文、邀请码、访客编号。

## 8. 发布、回滚与线上核实判据

部署应用,不用改数据库。核实:启动日志 `cloud_config` 的 `limits` 和账号的限速对得上;平时没有 `provider_rate_limited`。

充值到 100 元以后,`LUMI_PROVIDER_CONCURRENCY` 可以改成 38,`LUMI_SEARCH_QPS` 改成 5;每分钟的次数不变。

回滚:退回上一个版本。

## 9. 完成定义

- 所有 AC 有对应测试且通过;pnpm lint、typecheck、test 通过

## 10. 开放问题

无
