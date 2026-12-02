# AUTO-04 Kimi 只审实现代码

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:docs/design/lumi.md 第十五章「合并规则」与「下一步:自动闭环」;specs/AUTO-02-adjudicate.md
- 依赖的前置 spec:AUTO-03
- 推荐模型:实现 grok-4.7(High),测试 composer-2.5

## 1. 背景与目标

Kimi 审查在大 PR 上 600 秒超时:#37(2800 行)、#40(715 行)、#51(1160 行,其中测试 787 行)。超时后自动裁决先重跑 2 次,一个 PR 白等半小时以上,最后仍按「Kimi 不可用」处理、不能自动合并。测试代码通常占 diff 一半以上,而测试是否覆盖 AC、是否削弱断言,已由 CI 与 Claude 裁决(可读整个 PR)把关。项目负责人 2026-12-01 决定:送给 Kimi 的 diff 去掉测试文件,让送审内容变小。

## 2. 范围

做:

- `kimi-review.mjs` 送审 diff 时排除 `tests/` 下的文件,并在 `<excluded_files>` 里列出、说明原因
- PR 只改了 `tests/` 时照旧送审全部 diff(否则 Kimi 看到空 diff)
- `kimi-review-prompt.md` 相应调整:测试不在 diff 里,不评价测试质量,AC 依据写实现代码的文件与行号

不做(明确写出):

- 调整 Kimi 超时、模型或思考强度
- 文档类 PR 跳过 Kimi(不阻塞合并,保留)
- 改自动裁决的逻辑

## 3. 接口与数据结构

### 3.1 diff 过滤

- 现有 `pnpm-lock.yaml` 的排除保持不变
- 路径以 `tests/` 开头的文件从送审 diff 中去掉;但如果去掉后没有剩下任何文件的改动,就不去掉测试文件(整份照旧送审)
- `<excluded_files>` 分两类写清:「体积大已排除」(现有)与「测试文件未送审,由 CI 与 Claude 裁决核对」,各列出文件路径;都没有时写「无」
- 截断(120,000 字符)在过滤之后计算,与现在相同

### 3.2 提示词

`.github/kimi-review-prompt.md`:

- 第 2 条:判定「满足」的依据改为「实现代码的文件与行号」;测试名在 diff 里可见时也可以写
- 第 5 条(检查测试质量)改为:只在 diff 里含测试文件时检查;测试文件列在 excluded_files 时,不评价测试质量、不在「缺失或薄弱的测试」里要求补测试,该节写「测试未送审,由 CI 与 Claude 裁决核对」
- 其余条目与最后一行 `KIMI_BLOCKERS` 的格式不变

## 4. 验收标准

- AC-1:diff 同时含 `src/` 与 `tests/` 文件时,送审 diff 不含任何 `tests/` 文件,`<excluded_files>` 列出这些测试文件并注明原因
- AC-2:diff 只含 `tests/` 文件时,送审 diff 与过滤前相同
- AC-3:`pnpm-lock.yaml` 仍被排除;路径只是包含 tests 字样(如 `src/tests-util.ts`、`docs/tests.md`)的文件不被排除
- AC-4:提示词含 3.2 的两处改动;最后一行仍要求 `KIMI_BLOCKERS: <阻塞问题的数量>`
- AC-5:已有 Kimi 相关测试全部通过,安全前提(不检出、不执行 PR 代码,spec 取主分支版本)不变

## 5. 测试要求

- 全部使用注入或纯函数,禁止真实网络与真实 Kimi;测试名以 AC 编号开头
- 为便于测试,可把 diff 过滤抽成可导出的纯函数(放在同一文件或 `.github/scripts/` 下的新文件)
- 已有测试不得修改或删除

## 6. 涉及文件与依赖

允许新增或修改:`.github/scripts/kimi-review.mjs`、`.github/scripts/kimi-*.mjs`(新增的纯函数文件)、`.github/kimi-review-prompt.md`、`tests/auto-loop/**`。

允许新增的依赖:无。

明确禁止修改:`.github/workflows/**`、`.github/scripts/auto-loop/**`、`src/`、`specs/`、`.cursor/`、`AGENTS.md`、任何 `.env*`。

## 7. 非功能要求

- 约 150 行以内(测试另计)

## 8. 发布、回滚与线上核实判据

- 核实:合并后下一个含测试的实现 PR,Kimi 评论的「被排除文件」里列出测试文件,且在 600 秒内完成
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过;仅触及允许的文件;回执完整

## 10. 开放问题

- 无
