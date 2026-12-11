# AUTO-08 规模门禁改为 1500 行

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:specs/AUTO-01-dispatch.md、specs/AUTO-03-r2-auto.md(本 spec 已写全所需信息)
- 依赖的前置 spec:specs/AUTO-07-dispatch-fresh-and-poll.md
- 推荐模型:grok-4.7

## 1. 背景与目标

裁决的规模门禁是「不计 tests/ 与 pnpm-lock.yaml,新增加删除超过 400 行就不通过」。12-10 到 12-11 合并的 6 份实现全部超过:P-03 约 1100、P-04 约 1100、P-05 约 1455、P-06 约 900、P-07 约 600、AUTO-06 计入后也被提过。每一次都转人工,每一次都破例放行。一个每次都响、每次都被放行的门禁不再起作用,只是让每份 PR 多一轮转人工。

第一性原理:门禁要防的是「一次改太多、审不过来、出错面大」。按 spec 切分的功能(一个页面块加它的数据和工作循环)实际就是 600 到 1500 行;再切到 400 行以下,会多出更多前后依赖和「拿到旧代码」的交接成本,今天的返工主要就来自交接。所以把上限改成 1500 行,超过才真正说明 spec 切得太大。

本 spec 把门禁上限、给 Cursor 的指令里的行数、AGENTS.md 与 spec 模板里的行数统一改为约 1500 行。

## 2. 范围

做:

- `SIZE_LIMIT` 从 400 改为 1500;计入规则不变(仍不计 `tests/**` 与 `pnpm-lock.yaml`)
- 裁决结论、转人工原因、PR 评论表格里出现的「400」改为「1500」
- 给 Cursor 的派活指令(R1 与 R2 两份模板)里的「约 400 行」改为「约 1500 行」
- AGENTS.md 第 79、93 行附近与 `specs/_template.md` 第 51 行附近的「约 400 行」改为「约 1500 行」

不做(明确写出):

- 不改计入规则、范围门禁、其他门禁
- 除第 3 节点名的两行派活模板外,不改已冻结或已归档的 spec 正文

## 3. 接口与数据结构

- `.github/scripts/auto-loop/adjudicate.ts`:`export const SIZE_LIMIT = 1500;`
- 所有写死「400」的提示文字改为引用 `SIZE_LIMIT`(例如 `变更行数超过 ${SIZE_LIMIT}`),不再出现字面「400」
- `logic.ts` 里两份派活模板的行数句子改为「约 1500 行」
- 派活模板同时写在 `specs/AUTO-01-dispatch.md` 第 3.7 节与 `specs/AUTO-03-r2-auto.md` 附录的代码块里,`tests/auto-loop` 会核对代码模板与这两处逐字一致。所以这两个代码块里含「约 400 行」的那一行(AUTO-01 第 119 行附近、AUTO-03 第 121 行附近)要同步改成「约 1500 行」,两份 spec 的其他内容一律不改

## 4. 验收标准

- AC-1:`sizeGate` 对计入 1500 行返回 pass,1501 行返回不通过;`tests/**` 与 `pnpm-lock.yaml` 仍不计入
- AC-2:规模不通过时,转人工原因与评论表格里写的是「超过 1500」
- AC-3:`.github/scripts/auto-loop/` 下除注释外不再出现与规模相关的字面「400」(其他含义的 400,例如 HTTP 400、文本截断 400 字,保持不变)
- AC-4:R1、R2 两份派活模板里的行数句子为「约 1500 行」,且与 specs/AUTO-01、AUTO-03 中对应代码块逐字一致(已有核对测试通过)
- AC-5:AGENTS.md 与 specs/_template.md 中原来的「约 400 行」改为「约 1500 行」,两文件其他内容不变
- AC-6:已有自动闭环测试全部通过;R2 在任何情况下仍不调用合并接口

## 5. 测试要求

- 测试名以 AC 编号开头,新测试放 `tests/auto-loop/auto-08-size-limit.test.ts`
- 已有测试只允许一种改动:断言了「400」行数门槛或含「400」行数提示文字的,把期望改为 1500;每一处在回执里逐条列出

## 6. 涉及文件与依赖

允许新增或修改:`.github/scripts/auto-loop/**`、`tests/auto-loop/**`、`AGENTS.md`(只限行数那两处)、`specs/_template.md`(只限行数那一处)、`specs/AUTO-01-dispatch.md` 与 `specs/AUTO-03-r2-auto.md`(只限派活模板代码块里含「约 400 行」的那一行)。

允许新增的依赖:无。

明确禁止修改:`src/`、`specs/` 下其他文件与上述两份 spec 的其他内容、`.github/workflows/`、`.github/scripts/kimi-review*.mjs`、`.github/kimi-review-prompt.md`、`.cursor/`、任何 `.env*`。

## 7. 非功能要求

- 只改数字与文字,不改门禁逻辑

## 8. 发布、回滚与线上核实判据

- 核实:下一份 600 到 1500 行的实现 PR,裁决评论的门禁表里「规模」为「通过」
- 回滚:还原本 PR

## 9. 完成定义

- 所有 AC 有测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过;仅触及允许的文件;回执完整

## 10. 开放问题

无。
