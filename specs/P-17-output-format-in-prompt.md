# P-17 一次调用把输出格式告诉模型

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 5.0.4 节(输出契约);specs/P-08-ai-harness.md 第 3.1 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-16
- 推荐模型:grok-4.7

## 1. 背景与目标

12-12 用户本机跑 `pnpm lumi probe "Anthropic 招聘 产品经理"`。研究员读到 3 个网页，写作第一次返回了一段内容正确、带 `[s1]`–`[s3]` 的纯文字，被判「不是合法 JSON」;修复重试时模型只能猜字段名，返回 `{"summary": …}`,schema 要的是 `body`,最终 `invalid_output`。

原因是 P-08 的 `runAssistant` / `runWriter` 只用 schema 校验，从不把 schema 告诉模型。P-09(对话)、P-10(追踪)、P-12(资料)的输出字段更多，每份 spec 各自在提示词里手写格式容易漏、也会和 schema 不一致。输出契约归底座管：本 spec 让一次调用自动把 schema 生成的 JSON Schema 放进系统提示。

已定的规则(写 spec 时确认):

- 格式说明由代码从调用方传入的 zod schema 生成，不靠调用方手写
- 只改一次调用(`runAssistant`、`runWriter`);研究员不受影响
- `writer.timeoutSec = 180`、`writer.maxTokens = 100000` 保持不变(12-12 probe 实测：写作每次 17–26 秒、约 2000–3000 token)

## 2. 范围

做:

- `src/assistant/harness/call.ts`:发给模型的 system = `ctx.system` + 格式说明;修复消息末尾加一句提醒

不做(明确写出):

- 不改 `buildContext` 的输出和 trace 的 context 记录(格式说明不算上下文块)
- 不改 probe 的提示词和 schema、研究员、来源核对
- 不用模型接口的 `response_format` / 结构化输出参数

## 3. 接口与数据结构

### 3.1 格式说明

`call.ts` 内新增(可导出供测试):

```ts
function formatInstruction(schema: ZodType): string | null;
```

- 用 `z.toJSONSchema(schema, { io: "output" })` 生成 JSON Schema,`JSON.stringify` 成一行
- 返回:`"输出格式:只输出一个 JSON 对象，不要输出 JSON 以外的文字。这个对象必须符合下面的 JSON Schema,字段名必须完全一致:\n"` + 那一行 JSON Schema
- 生成时抛异常(schema 里有不能表示成 JSON Schema 的类型)返回 `null`,不抛出

### 3.2 一次调用

- 每次模型请求的 `system` = `ctx.system` + `"\n\n"` + `formatInstruction(schema)`;返回 `null` 时 `system` = `ctx.system`,其余照旧
- 同一次调用的所有请求(第一次和修复重试)`system` 完全相同
- 修复消息仍以「上一次输出有以下问题，请整份重写，只输出 JSON:」开头、逐行列出错误;`formatInstruction` 不为 `null` 时，最后再加一行「字段名和类型以系统提示里的 JSON Schema 为准。」

## 4. 验收标准

每条都必须可测试，编号唯一，测试名以编号开头。全部用假模型。

- AC-1:`runWriter` 传 `z.strictObject({ body: z.string().min(1).max(120) })` 时，第一次请求的 `system` 以 `ctx.system` 开头，并含「只输出一个 JSON 对象」、`"body"`、`"maxLength":120`、`"additionalProperties":false`
- AC-2:`runAssistant` 同样带格式说明(换一个 schema,如含 `reply` 字段，断言 `"reply"` 出现在 `system` 里)
- AC-3:第一次不合格、第二次合格时，两次请求的 `system` 完全相同;第二次请求最后一条 user 消息以「上一次输出有以下问题」开头，并含「以系统提示里的 JSON Schema 为准」
- AC-4:schema 为 `z.strictObject({ at: z.date() })`(无法表示成 JSON Schema)时调用不抛异常;请求的 `system` 与 `ctx.system` 完全相同;修复消息里没有「以系统提示里的 JSON Schema 为准」
- AC-5:trace 的 context 记录与 `buildContext` 返回的 blocks 一致(格式说明不进 blocks);model_call 记录里没有格式说明原文
- AC-6:P-08 与 P-16 的已有测试全部照常通过

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/assistant/harness/call-format.test.ts`;沿用 `tests/helpers/fake-model.ts`
- 本 spec 只在发给模型的 system 末尾追加内容、在修复消息末尾加一行，不改变已有断言的含义;**不授权修改任何已有测试**
- 评测集：不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 修改 `src/assistant/harness/call.ts`
- 新增 `tests/assistant/harness/call-format.test.ts`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/assistant/harness/` 下除 `call.ts` 以外的文件、`src/agent/**`、`src/model/**`、`src/tools/**`、`src/pa/**`、`src/server/**`、`src/schemas/**`、`src/cli/**`、已有测试与 `tests/helpers/`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 成本：每次请求多几百字的格式说明，可接受
- 隐私:trace 仍不记提示词原文(AC-5)

## 8. 发布、回滚与线上核实判据

- 无线上环境。合并后用户本机在仓库目录执行 `git pull`,再执行 `pnpm lumi probe "Anthropic 招聘 产品经理"`:预期依次出现「检索:已读 N 个网页」「写作」「核对来源」,最后打印一句带 `[s1]` 的总结、来源列表和 trace 路径，退出码 0。若失败，把三行输出贴给 Claude
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内(预计 40 行左右),仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无。
