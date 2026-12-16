# P-26 演示前修补:对话按写入顺序、模型出错写进 trace、提示正在用默认接口地址

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 5.0.8 节(追溯)、第 7.1 节演示;specs/P-09-chat-core.md、specs/P-16-probe-error-detail.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-24
- 推荐模型:grok-4.7

## 1. 背景与目标

12-16 用户本机核实时碰到三件事,都会在演示和自用里再出现:

1. **对话顺序乱**。对话页按消息的 createdAt 排序,而 createdAt 用的是演示时钟。快进到 12-25 时发的消息、「回到现在」后再发的消息,时间倒过来了,旧消息沉到最底下
2. **对话失败查不到原因**。对话请求模型时报错(当时是 401),trace 里只有一行 context,没有错误原文;只能去 events.json 里翻
3. **接口地址没导出就静默用默认值**。终端里设了 `LUMI_LLM_BASE_URL` 但没 export,Lumi 悄悄用了默认的 api.moonshot.ai,结果一直 401,排查了半小时

本 spec 修这三件,不加功能。

## 2. 范围

做:

- `src/server/pages/chat.ts`:对话按写入顺序显示
- `src/assistant/harness/call.ts`:请求模型出错时写一行 trace
- `src/cli/run.ts`、`src/cli/serve.ts`、`src/cli/probe.ts`、`src/cli/daily.ts`:没设置接口地址时打印一行提示

不做(明确写出):

- 改演示时钟、改消息的 createdAt
- 改重试、超时规则;改模型接口
- 把地址写进任何文件

## 3. 接口与数据结构

### 3.1 对话顺序(`src/server/pages/chat.ts`)

- 对话页显示 `messages.json` 里你的消息时,按它们在文件里的先后顺序(工作循环是唯一写入者,追加顺序就是发生顺序),取最后 50 条;不再按 createdAt 排序
- 其余显示不变

### 3.2 模型出错写 trace(`src/assistant/harness/call.ts`)

- 请求模型抛错(model_error)或超时(timeout)时,在返回失败之前写一行 trace:`{type: "model_call", role, task, attempt, durationMs, usage: 0, ok: false, output: 错误说明}`
- 错误说明 = `describeError(error)` 或「已超时」,经 `clipChars` 截到 500 字;模型客户端的错误文字里已经去掉了密钥,这里不再加工
- 中止(aborted)不写

### 3.3 默认地址提示(`src/cli/run.ts` 等)

- `src/cli/run.ts` 新增 `defaultUrlNotes(env): string[]`:`LUMI_LLM_BASE_URL` 没设置(undefined 或去掉空白后为空)时返回一行「没有设置 LUMI_LLM_BASE_URL,正在用默认地址 https://api.moonshot.ai/v1。」;`LUMI_SEARCH_BASE_URL` 同理,一行「没有设置 LUMI_SEARCH_BASE_URL,正在用默认地址 https://api.moonshot.ai/v1。」;都设置了返回空数组
- `pnpm lumi serve`、`pnpm lumi probe`、`pnpm lumi daily` 启动时(读完配置之后、开始干活之前)把这些行逐行打印到 stderr;环境变量缺密钥导致启动失败时照旧只打印原来的错误

## 4. 验收标准

每条都必须可测试,编号唯一,测试名以编号开头。不调真实模型。

- AC-1:messages.json 里先有一条 createdAt 为 12-25 的消息、后有一条 createdAt 为 12-16 的消息,对话页里 12-25 那条在前、12-16 那条在后
- AC-2:超过 50 条时只显示文件里最后 50 条
- AC-3:假模型的 complete 抛出「模型接口返回 401: …」时,runAssistant 返回 model_error,trace 里多一行 type = model_call、ok = false、output 含「401」
- AC-4:假模型超时时,trace 多一行 ok = false、output 为「已超时」;中止时不多这一行
- AC-5:错误说明超过 500 字时被截到 500 字
- AC-6:defaultUrlNotes 在两个地址都没设置时返回两行(文字按 3.3);只设置了 LUMI_LLM_BASE_URL 时只返回搜索那一行;都设置时返回空数组;设置为空格时当作没设置
- AC-7:serve、probe、daily 在环境变量齐全、但没设置 LUMI_LLM_BASE_URL 时,stderr 含「没有设置 LUMI_LLM_BASE_URL」;设置了就不含(用注入的 env 与 stderr 测)

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/server/chat-order.test.ts`、`tests/assistant/harness/call-error-trace.test.ts`、`tests/cli/default-url-notes.test.ts`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试:断言对话页按 createdAt 排序的断言(如有,在 `tests/server/chat.test.ts`),改成本 spec AC-1;断言 runAssistant 失败时 trace 只有 context 一行的断言(如有,在 `tests/assistant/harness/call.test.ts`);其余已有测试不改
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/server/pages/chat.ts`(只改排序)、`src/assistant/harness/call.ts`(只加出错时的 trace)、`src/cli/run.ts`(只加 defaultUrlNotes)、`src/cli/serve.ts`、`src/cli/probe.ts`、`src/cli/daily.ts`(只加打印提示)
- 测试:`tests/server/chat-order.test.ts`、`tests/assistant/harness/call-error-trace.test.ts`、`tests/cli/default-url-notes.test.ts`、`tests/helpers/**`;授权修改的已有测试所在文件 `tests/server/chat.test.ts`、`tests/assistant/harness/call.test.ts`(只改第 5 节说的断言)

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/schemas/**`、`src/pa/**`、`src/model/**`、`src/agent/**`、`src/tools/**`、`src/daily/**`、`src/assistant/` 下除 harness/call.ts 外的文件、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 提示只打印地址变量名和默认地址,不打印任何密钥
- 改动预计源码约 40 行

## 8. 发布、回滚与线上核实判据

- 云端:Claude 用演示数据造 AC-1 的两条消息,浏览器打开对话页确认顺序
- 用户本机:新开一个终端,只粘贴两把密钥、不设地址(或临时 `unset LUMI_LLM_BASE_URL`),执行 `pnpm lumi serve`,预期终端多一行「没有设置 LUMI_LLM_BASE_URL,正在用默认地址…」
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
