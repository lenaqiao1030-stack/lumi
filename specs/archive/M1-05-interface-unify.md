# M1-05 卡片接口统一:建议任务与用户 ID

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:docs/design/lumi.md 第六章(suggested_tasks)、第十一章(Task 种类)、第十六章「接口统一」;AGENTS.md 第 6 节第 7 条(所有数据带 user_id)
- 依赖的前置 spec:M1-04
- 推荐模型:实现 grok-4.7(High),测试 composer-2.5

## 1. 背景与目标

2026-12-01 核对接口时发现两处与设计不统一:M1-04 的卡片字段 `next` 是自由文本,而设计里卡片的下一步是带任务种类的 `suggested_tasks`,到 M4 要变成可点的任务提示语;日报里没有 user_id,违反 AGENTS.md 硬约束第 7 条。本 spec 把 `next` 换成 `suggestedTasks`,并给日报加 `meta.userId`。项目负责人 12-01 拍板。

## 2. 范围

做:

- Card 去掉 `next`,新增可选 `suggestedTasks`
- Report 的 meta 新增 `userId`
- 写作提示词、终端打印随之调整

不做(明确写出):

- 任务参数(时间、频率等)与执行(M4 确认卡时再加)
- 卡片 ID 全局唯一、多领域、反馈事件(第 3 周及之后的 spec)
- 兼容读取旧报告

## 3. 接口与数据结构

### 3.1 Card

- 删除 `next`
- 新增 `suggestedTasks`:可选数组,0 到 2 项;每项 `{ kind, label }`
  - `kind`:`remind` / `digest` / `track` / `research` / `todo`(设计第十一章 Task 种类)
  - `label`:给人看的一句话,countChars 1 到 20,例如「持续追踪 BIS 新规执行」「读完原文给我 3 行摘要」
  - 同一张卡里 kind 不重复
- 对象仍为 strict,输入里出现 `next` 按未定义字段报错

### 3.2 Report

- `meta.userId`:字符串,1 到 64 个字符,只允许字母、数字、`-`、`_`
- `version` 仍为 2(v2 尚未对外,不升版本)

### 3.3 写入 userId

- 命令行读取环境变量 `LUMI_USER_ID`:未设置或去掉首尾空白后为空 → `me`;不合 3.2 的格式 → 配置错误,退出码 2,与其他配置错误同样处理
- 写作环节(`writeReport`)增加必填参数 `userId`,由它写入 `meta.userId`;模型输出里不需要、也不接受这个字段
- `--help` 增加 `LUMI_USER_ID` 一行

### 3.4 写作提示词

- `WRITER_SYSTEM_PROMPT` 里关于 next 的说明改为:suggestedTasks 可选,只在读者可能想让 Lumi 接着做某件事时给 1 到 2 个,kind 从五种里选、label 写成读者会点的短句;「不用你做什么」「不建议现在试用」这类建议写进正文,不放进 suggestedTasks
- 其余提示词与范文不变

### 3.5 终端打印

- 原来打印 `→ ` + next 的位置,改为每个建议任务一行:`→ ` + label
- 没有 suggestedTasks 时不打印

## 4. 验收标准

- AC-1:带 0、1、2 个合法 suggestedTasks 的卡通过校验;3 个、kind 不在五种之内、label 超过 20 字或为空、同卡 kind 重复,各自报错
- AC-2:卡片里出现 `next` 字段时按未定义字段报错
- AC-3:报告缺少 meta.userId 或格式不合法时报错
- AC-4:不设 LUMI_USER_ID 时报告的 meta.userId 为 `me`;设为 `lena-1` 时为 `lena-1`;设为含空格或中文的值时退出码 2 且不调用模型
- AC-5:writer 请求的系统提示词含 suggestedTasks 与五种 kind 的说明,不再出现 next
- AC-6:终端为每个建议任务打印一行 `→ ` + label;没有时不打印 `→`
- AC-7:`--help` 含 LUMI_USER_ID

## 5. 测试要求

- 全部使用假模型与注入依赖,禁止真实模型与网络;测试名以 AC 编号开头
- 授权修改的已有测试:只限因 `next` → `suggestedTasks` 与新增 userId 而失效的测试数据和断言(`tests/schemas/**`、`tests/daily/**`、`tests/cli/daily.test.ts`);不得删除其他测试、不得放宽断言;每处修改在回执列出

## 6. 涉及文件与依赖

允许新增或修改:`src/schemas/**`、`src/daily/**`、`src/cli/daily.ts`、`src/cli/run.ts`(只限读取 LUMI_USER_ID 与 --help)、`tests/schemas/**`、`tests/daily/**`、`tests/cli/**`。

允许新增的依赖:无。

明确禁止修改:`src/agent/`、`src/model/`、`src/tools/`、`src/cli/main.ts`、`src/cli/research.ts`、`.github/`、`.cursor/`、`AGENTS.md`、任何 `.env*`。

## 7. 非功能要求

- 约 300 行以内(测试另计)

## 8. 发布、回滚与线上核实判据

- 核实:这是第一份「派活方式:自动」的 R2,验证 AUTO-03:冻结后自动派出测试与实现两步,PR 出现 Claude 裁决与「可以合并」通知;合并后跑一次 `pnpm lumi daily`,报告里有 meta.userId,建议任务按新格式打印
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过;仅触及允许的文件;回执完整

## 10. 开放问题

- 无
