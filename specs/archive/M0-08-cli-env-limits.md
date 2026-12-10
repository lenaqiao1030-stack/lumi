# M0-08 命令行的运行上限改为可用环境变量配置

- 状态:已冻结(G3)
- 风险等级:R1
- 对应设计章节:docs/design/lumi.md 第九章(预算上限)、第十四章(M0)
- 依赖的前置 spec:M0-07
- 推荐模型:grok-4.7

## 1. 背景与目标

第三次真实演示(2026-11-30):时长够了(121 秒,上限 300 秒),第 5 轮用完 16 次工具调用,但累计 token 约 5.5 万已超过 5 万上限,按 M0-06「token 超限不收尾」没有收尾,仍无回答。原因:每轮都把之前的内容重新发给模型,输入 token 逐轮累加(本次 5 轮输入依次约 0.4k、3.7k、11.8k、16.6k、19.3k)。

这已是第二次为调一个上限专门写 spec。本 spec 把四个运行上限改为可用环境变量覆盖,并把命令行的 token 默认值提到 20 万。以后调上限只需设环境变量。引擎(`src/agent/`)的默认值与封顶不变。

## 2. 范围

做:

- 四个可选环境变量,覆盖命令行的运行上限
- 命令行默认值:轮数 8、工具调用 16、token 200000、时长 300 秒
- 非法值按配置错误处理;`--help` 列出这四个变量

不做(明确写出):

- 修改 `src/agent/` 下的任何默认值、封顶或校验逻辑
- 收尾轮预留时间或 token(先看本次修改后的演示数据)
- 从文件读取配置

## 3. 接口与数据结构

### 3.1 环境变量

| 变量 | 对应上限 | 命令行默认 | 单位 |
| --- | --- | --- | --- |
| `LUMI_MAX_TURNS` | `maxTurns` | 8 | 轮 |
| `LUMI_MAX_TOOL_CALLS` | `maxToolCalls` | 16 | 次 |
| `LUMI_MAX_TOTAL_TOKENS` | `maxTotalTokens` | 200000 | token |
| `LUMI_MAX_DURATION_SECONDS` | `maxDurationMs` | 300 | 秒(内部乘以 1000) |

- 未设置或去掉首尾空白后为空:用命令行默认
- 设置了:必须是由数字组成的十进制正整数(去掉首尾空白后匹配 `^[0-9]+$` 且大于 0),换算后再交给引擎的 `parseLimits` 校验封顶(`LIMIT_CAPS`);任一不合法 → stderr 写 `配置错误: <变量名> 必须是 1 到 <封顶> 之间的整数`(时长的封顶按秒写),退出码 2,不调用模型、不发请求
- 有多个变量不合法时,一次列出全部

### 3.2 代码

- `src/cli/run.ts` 中 `CLI_LIMITS` 改为命令行默认值:`{ maxTurns: 8, maxToolCalls: 16, maxTotalTokens: 200_000, maxDurationMs: 300_000 }`(保留导出名)
- 新增并导出纯函数 `readLimits(env): { ok: true; limits: Limits } | { ok: false; message: string }`,按 3.1 计算本次运行的上限
- 调用 `runAgent` 时,`maxTurns` 与 `limits` 都用 `readLimits` 的结果
- `--help` 的环境变量说明增加四行,写明默认值与单位

## 4. 验收标准

- AC-1:四个变量都不设时,`runAgent` 收到的上限等于 3.2 的 `CLI_LIMITS`,`run_started` 事件中的 limits 同样如此
- AC-2:每个变量单独设置时只覆盖对应一项;`LUMI_MAX_DURATION_SECONDS=600` 得到 `maxDurationMs: 600000`;首尾空白被忽略
- AC-3:非法值(`0`、`-1`、`1.5`、`abc`、`1e3`、超过封顶)按 3.1 报配置错误,退出码 2,不调用模型、不发任何请求;多个非法时 stderr 一次列出全部变量名
- AC-4:`--help` 输出包含四个变量名及默认值
- AC-5:`DEFAULT_LIMITS` 与 `LIMIT_CAPS` 不变(`maxTotalTokens` 仍为 50000)

## 5. 测试要求

- 使用已有的假模型与注入依赖,禁止真实模型与网络;测试名以 AC 编号开头
- 授权修改的已有断言(只限以下几处,其余已有测试不改):
  - `tests/cli/limits.test.ts` 中断言 `CLI_LIMITS` 内容的那条测试:`maxTotalTokens` 的期望改为 `200_000`
  - `tests/cli/limits.test.ts` 中断言 `run_started` 的 `maxTotalTokens` 等于 `DEFAULT_LIMITS.maxTotalTokens` 的那一行:期望改为 `200_000`
  - `tests/cli/run.test.ts` 中断言 `run_started` limits 的那条测试:`maxTotalTokens: 50_000` 改为 `200_000`
  - 上述文件中因此不再使用的 import 可以删除
- 对 `tests/cli/limits.test.ts` 中断言 `DEFAULT_LIMITS` 本身不变的测试不得修改

## 6. 涉及文件与依赖

允许新增或修改:

- `src/cli/run.ts`
- `tests/cli/limits.test.ts`、`tests/cli/run.test.ts`(只限第 5 节授权的修改,另可新增测试)
- `tests/cli/env-limits.test.ts`(新增)

允许新增的依赖:无。

明确禁止修改:`src/agent/`、`src/model/`、`src/tools/`、`.github/`、`.cursor/`、`AGENTS.md`、任何 `.env*`、除上面列出之外的已有测试。

## 7. 非功能要求

- 单次运行的最坏花费仍受四个上限约束;任何上限都不能被设为 0 或关掉
- 环境变量的值不进入日志与记录文件之外的任何输出(记录文件里的 `run_started` 本来就记录实际上限)

## 8. 发布、回滚与线上核实判据

- 核实:合并后按操作手册「M0 演示」再跑同一个问题,不设新变量,预期撞上限时出现收尾行并给出回答;把记录文件交给 Claude
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过
- 仅触及允许的文件;回执完整

## 10. 开放问题

- 无
