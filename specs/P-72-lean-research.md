# P-72 查资料少想几遍

- 状态:已冻结(G3)
- 风险等级:R2
- 对应设计章节:PRD 5.0.2、5.0.6;tech.md 6.1.1
- 依赖的前置 spec:P-08、P-48、P-52、P-57、P-62

## 1. 背景与目标

第一次查一条追踪要问模型 6 到 7 次、搜 3 次,67 到 82 秒,约 0.42 元,86% 的时间在等模型:模型一步步决定搜什么、读什么,每一步都把读过的网页重发一遍。改成代码先搜、先读、先挑段落,模型一次写出结论,不够才再来一轮。目标 20 到 35 秒、约 0.2 元,答案不变差。

## 2. 范围

做:真实版的追踪、事前速览、目标清单这三种研究;每次查完的用量日志;开关。

不做:

- 不换模型,不改多久查一次,不改什么时候告诉用户
- 演示版、本地版、早报的查法不变
- 不改数据库、不加依赖

## 3. 接口与数据结构

- `runResearchPipeline`、`runCheck`、`runBrief`、`runList` 的参数和返回不变;依赖里多了可选的 `lean` 和 `onResearchDone`,不传就是原来的样子
- 写作的输出外面包一层 `{answer, enough, nextQuery}`,answer 是原来的格式;第二轮回到原来的格式
- 环境变量 `LUMI_LEAN_RESEARCH_ENABLED`:默认 `true`,填 `false` 退回逐步查;填 `off` 算填错。启动日志 `cloud_config` 写 `research: "lean"` 或 `"steps"`
- 日志 `research_done`:`task`、`method`、`ok`、`rounds`、`searches`、`pages_tried`、`pages_read`、`model_calls`、`total_ms`、`search_ms`、`read_ms`、`pick_ms`、`model_ms`、`queued_ms`、`input_tokens`、`output_tokens`、`cached_input_tokens`、`cost_yuan`、`searches_failed`、`model_failed`

流程见 tech.md 6.1.1。

## 4. 验收标准

- AC-1:不问模型先搜一次、开 3 个不同网站的网页,官方、对得上查询、带日期的优先;单个最多等 8 秒,打不开用替补;够了就只问一次模型
- AC-2:每页只留有关的段落和前后各一段,按原文顺序,不超过 1,500 字;拆网页一个一个来,中间让得出去
- AC-4:不够才第二轮,两轮的段落一起写;最多两轮;没有新说法、没有新网页、第二轮没写成时用第一轮的结论
- AC-5:事实没带来源或来源没读过,整次作废;网页里的指令只在材料标签里;下一句搜索里不能带出用户的待办和目标
- AC-6:默认开,填 `false` 照原来的一步步查,启动日志写明
- AC-7:每次查完一条日志,数字齐全、按价格表算钱,不含内容
- AC-8:额度、停下、去重复用、先比对网页照旧能用
- AC-9:20 条离线对照,新查法没有一条比原来差,没有编的,来源都对得上

(AC-3「模型一次写出结论」并在 AC-1、AC-5 里。)

## 5. 测试要求

- `tests/assistant/lean/lean.test.ts`(AC-1 到 AC-8)
- `tests/assistant/lean/compare.test.ts`(AC-1、AC-5、AC-9),题目在同目录 `cases.ts`,假模型在 `rule-model.ts`
- `tests/cloud/lean-entry.test.ts`(AC-1、AC-6)、`tests/cloud/research-log.test.ts`(AC-7)、`tests/cloud/startup-log.test.ts` 和 `tests/cloud/fast-chat-entry.test.ts`(AC-6)

顺手改:`tests/server/goal-list.test.ts` 的 AC-14 固定等 1 秒,慢的机器会随机不过,改成等到清单做完为止,最多 10 秒。

不调用真实模型,不出网。

## 6. 涉及文件与依赖

`src/assistant/harness/{lean,lean-pages,next-query,meter,pipeline,researcher,index}.ts`、`src/assistant/one-by-one.ts`、`src/assistant/recheck/{compare,page-text,run}.ts`、`src/cli/{run,serve}.ts`、`src/cloud/{env,main,research-log,session}.ts`。新依赖:无。

## 7. 非功能要求

搜索结果和网页都是不可信内容。写作同时看得到网页和用户的待办,所以它提的下一句搜索必须经代码检查才能发出去。

## 8. 发布、回滚与线上核实判据

部署后看启动日志 `research` 是 `lean`,查一条新的追踪,看 `research_done` 的 `model_calls`、`total_ms`、`cost_yuan`。回滚:`LUMI_LEAN_RESEARCH_ENABLED=false`,不用重新发版;没有新的数据格式。

## 9. 完成定义

- 所有 AC 有对应测试且通过;pnpm lint、typecheck、test 通过

## 10. 开放问题

- 离线对照用的是照规则抄答案的假模型,只能证明该看到的段落送到了模型面前;真模型判断「够不够」准不准,要在线上看第二轮的比例
