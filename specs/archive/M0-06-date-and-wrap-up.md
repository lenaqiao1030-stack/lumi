# M0-06 告诉模型今天的日期,撞到上限时收尾作答

- 状态:已冻结(G3)
- 风险等级:R1
- 对应设计章节:docs/design/lumi.md 第九章(预算上限:超限带着已有结果返回;截止时间驱动)、第十章(终止条件)、第十四章(M0)
- 依赖的前置 spec:M0-05
- 推荐模型:grok-4.7

## 1. 背景与目标

M0 第一次真实演示(2026-11-30)跑通了整条链路,但没有给出回答:

1. 模型不知道今天的日期,一直按训练数据猜的日期(2026-05-21)去搜,反复换关键词
2. 第 5 轮用完 16 次工具调用,按 `max_tool_calls` 停止;此时模型还没写回答,用户什么都拿不到

本 spec:命令行每次运行把当天日期写进系统提示;loop 在撞到轮数或工具调用上限时,增加一次不带工具的「收尾轮」,让模型只根据已有材料作答。

## 2. 范围

做:

- `runAgent` 新增可选参数 `wrapUp`;撞到 `max_turns` 或 `max_tool_calls` 时执行一次收尾轮
- 新事件 `wrap_up_started`
- 命令行:系统提示带当天日期;传入 `wrapUp`;收尾时的进度行

不做(明确写出):

- 调整默认预算(先看本 spec 合并后的第二次演示)
- `timeout`、`aborted`、`budget_exhausted`、`error` 时收尾(这些情况不该再花钱或已无法继续)
- 收尾轮失败后重试
- 改变 `RunStatus` 的取值或退出码规则

## 3. 接口与数据结构

### 3.1 loop

```ts
// runAgent 的参数新增:
wrapUp?: { instruction: string };   // 不传则行为与改动前完全一致

// RunResult 新增:
wrappedUp?: true;                   // 只有收尾轮成功拿到回答时才出现

// AgentEvent 新增一种(zod discriminated union 同步增加):
{ type: "wrap_up_started"; reason: "max_turns" | "max_tool_calls" }
```

收尾轮的规则:

1. 触发:传了 `wrapUp`,且这次运行本来要以 `max_turns` 或 `max_tool_calls` 结束
2. 不触发:已 abort 或超时、累计 token 已超过 `maxTotalTokens`(按 M0-03 的「超过」口径)。不触发时与改动前完全一致
3. 补齐未执行的工具调用:最后一条 assistant 消息里,没有对应 tool 消息的每个调用,按顺序补一条 tool 消息:`content` 为「未执行:已达到工具调用上限」,`trust` 为 `trusted`,`isError` 为 `true`(OpenAI 兼容接口要求每个工具调用都有对应结果)。这些补的消息不计入工具调用数,也不发 `tool_call_*` 事件
4. 追加一条 user 消息,内容为 `wrapUp.instruction`
5. 发 `wrap_up_started` 事件,然后调用一次模型:`tools` 为空数组,`signal` 与 system 不变。不发 `turn_started`,`turns` 不增加;照常发 `assistant_message` 并累加 usage
6. 结果:
   - 模型返回非空文本(即使同时带了工具调用,也只采用文本,工具调用忽略、不执行、不回填):`status` 保持原来的 `max_turns` 或 `max_tool_calls`,`finalText` 为该文本,`wrappedUp: true`
   - 模型只返回工具调用而文本为空、返回空文本、抛异常或被取消:`status` 保持原值,不设 `finalText` 与 `wrappedUp`,不向上抛
7. `run_finished` 仍是最后一个事件且只有一个,其中的 usage 包含收尾轮

### 3.2 命令行

- `CliDeps` 新增 `now: () => Date`;`main.ts` 传入 `() => new Date()`
- 系统提示在 M0-05 的常量后追加一行:`今天是 YYYY-MM-DD(星期X)。搜索时以这个日期为准,不要用你训练数据里的日期。`。日期按运行机器的本地时区计算,星期用中文「一」到「日」
- 调用 `runAgent` 时传 `wrapUp.instruction` 为常量:`已达到本次运行的工具调用或轮数上限,不能再调用工具。请只根据上面已经取得的材料,用中文给出你能给出的最好回答,每个结论后附来源链接,并在开头用一句话说明资料可能不完整。`
- 进度行:`wrap_up_started` 输出 `收尾:不再调用工具,用已有材料作答`
- `wrappedUp` 为真时,stderr 的原因行改为 `达到<上限名>,以下是根据已有材料的回答`(上限名:max_turns 为「最大轮数」,max_tool_calls 为「工具调用上限」);退出码规则不变

## 4. 验收标准

- AC-1:不传 `wrapUp` 时,所有状态下的行为、消息与事件序列与改动前一致(M0-01 到 M0-05 的已有测试不改即通过;唯一例外是第 6 节允许的、只为给 `CliDeps` 补上 `now` 而改的 `tests/cli/run.test.ts`)
- AC-2:传了 `wrapUp` 且撞到 `max_tool_calls`:超限未执行的调用各补一条 3.1 第 3 步的 tool 消息,顺序正确;收尾请求的 `tools` 为空、最后一条消息是 instruction;返回 `status: "max_tool_calls"`、`finalText`、`wrappedUp: true`
- AC-3:撞到 `max_turns` 时同样收尾,`turns` 等于 `maxTurns`(不因收尾轮增加)
- AC-4:超时、外部取消、`budget_exhausted`、`error` 时不收尾:不发 `wrap_up_started`,不多调模型
- AC-5:收尾轮同时返回非空文本和工具调用时,采用文本、不执行工具;只返回工具调用(文本为空)、空文本、抛异常时:`status` 保持原值,无 `finalText` 与 `wrappedUp`,不抛异常;收尾轮进行中被取消时同样处理
- AC-6:事件序列:`wrap_up_started`(带正确 reason)在收尾的 `assistant_message` 之前;`run_finished` 仍是最后且唯一,usage 含收尾轮;补齐的 tool 消息不产生 `tool_call_*` 事件
- AC-7:命令行系统提示包含注入时钟对应的日期与中文星期(测试覆盖跨时区边界不在本 spec 内,只需用注入的固定时间断言);日期以外的系统提示内容与 M0-05 一致
- AC-8:命令行传入 3.2 的 instruction;收尾时 stderr 依次出现收尾进度行与「以下是根据已有材料的回答」原因行,回答写到 stdout,退出码仍按 M0-05 规则
- AC-9:`agentEventSchema` 能校验 `wrap_up_started`,拒绝非法 reason

## 5. 测试要求

- 使用 `FakeModelClient`、假工具、注入的时钟,禁止真实模型与网络
- 测试放在 `tests/agent/loop-wrap-up.test.ts`、`tests/cli/wrap-up.test.ts`,测试名以 AC 编号开头

## 6. 涉及文件与依赖

允许新增或修改:

- `src/agent/loop.ts`、`src/agent/types.ts`、`src/agent/events.ts`、`src/agent/index.ts`
- `src/cli/run.ts`、`src/cli/output.ts`、`src/cli/main.ts`
- `tests/agent/loop-wrap-up.test.ts`、`tests/cli/wrap-up.test.ts`
- `tests/cli/run.test.ts`(只限给 `CliDeps` 补上 `now` 参数,不得改动断言)

允许新增的依赖:无。

明确禁止修改:`.github/`、`.cursor/`、`AGENTS.md`、`src/model/`、`src/tools/`、任何 `.env*`、除上面列出之外的已有测试。

## 7. 非功能要求

- 收尾轮最多一次,不循环
- 收尾不放宽任何预算:超时、取消、token 超限时一律不收尾

## 8. 发布、回滚与线上核实判据

- 核实:合并后按操作手册「M0 演示」再跑一次同一个问题,预期搜索围绕今天的日期,且无论是否撞到上限都有回答;把记录文件交给 Claude,据此决定是否调整默认预算
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过
- 变更约 400 行以内,仅触及允许的文件;超出时在回执写明行数,不拆分
- 回执完整

## 10. 开放问题

- 无