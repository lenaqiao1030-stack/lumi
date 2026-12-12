# P-16 失败时显示错误原文:probe 终端与 trace

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 5.0.8 节;specs/P-08-ai-harness.md 第 3.5–3.7 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-08
- 推荐模型:grok-4.7

## 1. 背景与目标

12-11 用户本机跑了两次 `pnpm lumi probe "Northwind 招聘 产品经理"`,两次都是研究员请求模型时出错(第一次在第 1 轮，第二次在第 4 轮)。终端只打印「检索失败了,没有查完。」,trace 的 result 记录只有 `reason: "research_failed"`。错误原文其实已经在 `PipelineResult.detail` 里(研究员把 runAgent 的 `result.error` 放进 `Research.detail`),但没有打印，也没有写进 trace,所以无法判断是限流、密钥还是请求格式的问题。

之后的对话(P-09)、追踪(P-10)、资料(P-12)都建在这套底座上。模型一出错就看不到原因，排查只能靠猜。本 spec 只做一件事：失败时把错误原文打印到终端，并写进 trace 的 result 记录。

已定的规则(写 spec 时确认):

- 错误原文去掉换行、截到 500 字;probe 照旧把密钥换成 `***`
- 成功时不显示也不记录错误原文(result 记录里的 `detail` 为 null)

## 2. 范围

做:

- `runResearchPipeline` 写 result 记录时加 `detail` 字段
- `pnpm lumi probe` 失败时多打印一行 `原因:<错误原文>`

不做(明确写出):

- 不改研究员的上限、提示词和「只搜不读」的行为(要等真实查询的数据)
- 不改 M0 的 `run_finished` 事件，不改 `runAgent`
- 不改 `runAssistant`、`runWriter` 单独调用时的 trace(它们不写 result 记录)
- 不加模型接口出错时的自动重试

## 3. 接口与数据结构

### 3.1 trace 的 result 记录

`src/assistant/harness/trace.ts` 的 result 记录加一个字段:

```ts
| { type: "result"; task: string; ok: boolean; reason: string | null; detail: string | null;
    durationMs: number; usage: Usage; pagesRead: number }
```

- 失败时 `detail` = `PipelineResult.detail` 经过 `cleanDetail` 处理后的文字;成功时为 `null`
- `cleanDetail(text)`:把所有换行(`\r`、`\n`)换成一个空格，去掉首尾空白，按字符(`Array.from`)截到 500 字;处理后为空时用 `"无详情"`
- `cleanDetail` 写在 `trace.ts` 并导出，供 probe 复用

### 3.2 probe 终端输出

`src/cli/probe.ts` 失败分支的输出依次是三行:

1. 原有的失败说明(`FAILURE_TEXT[reason]`,不变)
2. `原因:` + `cleanDetail(result.detail)`
3. 原有的 `trace:runs/<runId>.jsonl`(不变)

三行都经过现有的 `redact`(密钥换成 `***`)。退出码仍是 1。成功分支的输出不变。

## 4. 验收标准

每条都必须可测试，编号唯一，测试名以编号开头。全部用假模型、假搜索、假 fetch。

- AC-1:研究员第 2 轮模型请求抛出 `new Error("HTTP 429: rate limited")` 时,probe 退出码 1,stdout 依次含「检索失败了,没有查完。」、`原因:` 开头且含 `HTTP 429: rate limited` 的一行、`trace:runs/probe-` 开头的一行
- AC-2:同一次运行的 trace 里,result 记录 `ok` 为 false、`reason` 为 `research_failed`、`detail` 含 `HTTP 429: rate limited`
- AC-3:错误原文含模型密钥(假密钥字符串)时,stdout 与 trace 里都找不到它，而能找到 `***`
- AC-4:错误原文含换行且超过 500 字时,`cleanDetail` 的结果不含 `\n` 与 `\r`,长度为 500 字;stdout 的「原因」那一行和 trace 的 detail 都是这个结果
- AC-5:写作返回引用不存在的来源时,stdout 含 `原因:` 开头且含 `unknownIds` 的一行,trace 的 detail 也含 `unknownIds`
- AC-6:成功运行时 stdout 不含 `原因:`,trace 的 result 记录 `detail` 为 null
- AC-7:`cleanDetail("")` 与 `cleanDetail("\n\n")` 返回 `"无详情"`

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/cli/probe-detail.test.ts`、`tests/assistant/harness/trace-detail.test.ts`;沿用现有 `tests/helpers/` 的假模型与假搜索
- 本 spec 只在失败输出与 trace 记录里加内容，不改变已有断言的含义;**不授权修改任何已有测试**
- 评测集：不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 修改 `src/assistant/harness/trace.ts`、`src/assistant/harness/pipeline.ts`、`src/cli/probe.ts`
- 新增 `tests/cli/probe-detail.test.ts`、`tests/assistant/harness/trace-detail.test.ts`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/agent/**`、`src/model/**`、`src/tools/**`、`src/pa/**`、`src/server/**`、`src/schemas/**`、`src/assistant/harness/` 下除上述两个以外的文件、`src/cli/run.ts`、已有测试与 `tests/helpers/`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 隐私:probe 的密钥脱敏不变(AC-3);detail 是错误信息，不含提示词原文
- 可靠：失败时也一定写 result 记录(沿用 P-08)

## 8. 发布、回滚与线上核实判据

- 无线上环境。合并后用户本机在仓库目录执行 `git pull`,再执行 `pnpm lumi probe "Anthropic 招聘 产品经理"`:成功时输出和以前一样;失败时第二行是「原因:…」,把三行贴给 Claude 判断原因
- 回滚:revert 本 PR;trace 只多一个字段，没有数据格式迁移

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内(预计 30 行左右),仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无。
