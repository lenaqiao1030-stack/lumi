# M0-07 命令行的总时长上限放宽到 5 分钟

- 状态:已冻结(G3)
- 风险等级:R1
- 对应设计章节:docs/design/lumi.md 第九章(预算上限)、第十四章(M0)
- 依赖的前置 spec:M0-06
- 推荐模型:grok-4.7

## 1. 背景与目标

M0-06 合并后的第二次真实演示(2026-11-30):日期正确,第 4 轮用完 16 次工具调用后触发了收尾轮,但收尾的模型调用刚开始就撞到 2 分钟总时长上限(用时 120.004 秒),按「超时不收尾」被掐断,仍然没有回答。token 只用了约 1.5 万(上限 5 万)。瓶颈是时长:思考模型每次调用十几秒,加上 13 次搜索、3 次读网页。

本 spec 只把命令行这一层的总时长上限改为 5 分钟;引擎默认值不变。

## 2. 范围

做:

- `src/cli/run.ts` 调用 `runAgent` 时,`limits` 为 M0-03 默认值,但 `maxDurationMs` 改为 `300_000`;`maxTurns` 仍取默认值

不做(明确写出):

- 修改 `src/agent/` 下的任何默认值或上限
- 调整轮数、工具调用数、token 上限
- 为收尾轮预留时间(先看本次修改后的演示数据)
- 新增命令行参数或环境变量

## 3. 接口与数据结构

- `src/cli/run.ts` 中定义并导出常量 `CLI_LIMITS`:`{ ...DEFAULT_LIMITS, maxDurationMs: 300_000 }`,调用 `runAgent` 时 `limits` 传它
- 其余不变

## 4. 验收标准

- AC-1:`runAgent` 收到的 `limits` 中 `maxDurationMs` 为 `300_000`,其余三项等于 `DEFAULT_LIMITS` 对应值;`run_started` 事件里的 limits 同样如此
- AC-2:`DEFAULT_LIMITS` 本身不变(`maxDurationMs` 仍为 `120_000`)

## 5. 测试要求

- 使用已有的假模型与注入依赖,禁止真实模型与网络;测试名以 AC 编号开头
- 授权修改的已有断言(只限这两处,其余已有测试不改):`tests/cli/run.test.ts` 中断言 `run_started` 的 limits 的那条测试里,`maxDurationMs: 120_000` 改为 `300_000`,`toEqual(DEFAULT_LIMITS)` 改为 `toEqual(CLI_LIMITS)`

## 6. 涉及文件与依赖

允许新增或修改:

- `src/cli/run.ts`
- `tests/cli/run.test.ts`(只限第 5 节授权的两处,另可新增测试)
- `tests/cli/limits.test.ts`(新增,可选)

允许新增的依赖:无。

明确禁止修改:`src/agent/`、`src/model/`、`src/tools/`、`.github/`、`.cursor/`、`AGENTS.md`、任何 `.env*`、除上面列出之外的已有测试。

## 7. 非功能要求

- 单次运行最坏花费随时长上限提高,但轮数、工具调用数、token 上限不变,花费仍有上限

## 8. 发布、回滚与线上核实判据

- 核实:合并后按操作手册「M0 演示」再跑同一个问题,预期有回答(撞上限时经收尾轮给出);把记录文件交给 Claude
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过
- 仅触及允许的文件;回执完整

## 10. 开放问题

- 无
