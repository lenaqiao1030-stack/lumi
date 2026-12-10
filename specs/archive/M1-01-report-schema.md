# M1-01 日报与卡片的数据结构和校验

- 状态:已冻结(G3)
- 风险等级:R1
- 对应设计章节:docs/design/lumi.md 第四章(单条卡片约束)、第五章(卡片)、第六章(数据结构)、第九章(校验 Hook)
- 依赖的前置 spec:无
- 推荐模型:grok-4.7

## 1. 背景与目标

M0 的回答是一段自由文本,无法校验字数,也无法确认每句话有来源。M1 的第一步是定义「一份日报长什么样」,并写一个纯代码的校验函数,给出具体到字段的中文错误信息。后面的写作环节(M1-02)把这些错误发回模型,让它重写。本 spec 不调用模型。

字段按项目负责人 2026-12-01 的拍板取最小集:结论式标题、可选高亮数字、1 到 3 个挂来源的要点、一句「与你相关」(没有个人说明时写「为什么重要」)、来源。

## 2. 范围

做:

- `src/schemas/report.ts`:Source、Highlight、Card、Report 的 zod schema 与类型
- `src/schemas/count.ts`:字数计数函数 `countChars`
- `src/schemas/validate.ts`:纯函数 `validateReport(input, ctx)`,返回通过后的 Report 或全部错误
- 卡片的 `confidence` 由代码按来源域名数计算,不由模型给出

不做(明确写出):

- 设计文档第六章里的 tier、event_id、why_signal、detail、suggested_tasks、cover、sections、empty_domains(到 M2 总编辑或之后再加)
- 数字核查(要点里的数字是否出现在原文中)
- 任何模型调用、文件读写、命令行改动

## 3. 接口与数据结构

### 3.1 countChars(text: string): number

- 每个汉字、全角标点算 1
- 连续的英文字母、数字,以及夹在它们中间的 `.` `-` `_`(例如 `OpenAI`、`GPT-5.5`、`3.7`、`111.50`)整体算 1
- 空白字符不算;其余每个字符(含 `$` `%` `+` 与半角标点)算 1
- 例:`OpenAI 发布 GPT-5.5` 计 4;`3.7 万 token` 计 3;`+17.1%` 计 3

### 3.2 Source

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| id | string | 报告内唯一,如 `s1`;1 到 20 个字符 |
| url | string | http 或 https 网址 |
| title | string | 1 到 200 个字符 |
| publisher | string | 可选,1 到 50 个字符 |

### 3.3 Highlight(可选)

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| value | string | 数值本身,如 `+17.1%`;countChars ≤ 8 |
| label | string | 说明,如 `首日涨幅`;countChars ≤ 12 |
| compareTo | string | 可选,对比基准,如 `较发行价 $83`;countChars ≤ 16 |

### 3.4 Card

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| id | string | 报告内唯一;1 到 20 个字符 |
| title | string | 结论式标题,countChars 1 到 20 |
| highlight | Highlight | 可选 |
| keyPoints | array | 1 到 3 条;每条 `{ text, sourceIds }`:text 的 countChars 1 到 25,sourceIds 至少 1 个 |
| relevance | string | 一句话:有个人说明时写「与你相关」,没有时写「为什么重要」;countChars 1 到 30 |
| sourceIds | string[] | 1 到 3 个,不重复,卡片引用的全部来源;每个 keyPoint 的 sourceIds 必须是它的子集 |
| confidence | `single_source` / `multi_source` | 输入里可省略;由 validateReport 计算并覆盖输入值:卡片来源网址的主机名(去掉开头的 `www.`)去重后为 1 个 → single_source,2 个及以上 → multi_source |

### 3.5 Report

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| id | string | `<date>-<domain>` |
| date | string | YYYY-MM-DD |
| domain | `ai` | 本期只有 AI |
| status | `complete` / `degraded` / `failed` | |
| summary | string | 一句话总览,countChars 1 到 40;没有卡片时写明今天没有值得看的 |
| cards | Card[] | 0 到 5 张 |
| sources | Source[] | 所有卡片引用的来源,不多不少 |
| meta | object | `personalized: boolean`(relevance 是否按个人说明写);`degradations: string[]`;`stats: { searches, fetches, candidates, inputTokens, outputTokens, durationMs }`,均为非负整数 |

导出 `Report`、`Card`、`Source`、`Highlight` 类型与对应 schema;对象不允许出现未定义的字段(strict)。

### 3.6 validateReport(input: unknown, ctx: { allowedUrls: ReadonlySet<string> })

- 返回 `{ ok: true; report: Report }` 或 `{ ok: false; errors: string[] }`;任何输入都不抛异常
- 先用 zod 解析;结构错误转成中文错误信息(含字段路径)
- 结构通过后做以下检查,全部错误一次列出,不在第一个错误处停:
  - 卡片 id、来源 id 各自不重复
  - 卡片与要点引用的来源都能在 sources 里找到;要点的来源是所在卡片来源的子集
  - sources 里没有未被任何卡片引用的来源
  - 每个来源的 url 在 `ctx.allowedUrls` 里(本次运行实际搜到或读到的网址)。比较前两边都去掉 `#` 片段和末尾的 `/`
  - 3.1 到 3.5 的全部字数上限
- 错误信息写明位置、原因、实际值与上限,例如:`cards[1].title 有 26 字,上限 20`、`cards[0].keyPoints[2] 引用的 s9 不在 sources 里`、`sources[3].url 不是本次搜到或读到的网址`
- 通过时按 3.4 计算并写入每张卡的 confidence

## 4. 验收标准

- AC-1:一份字段齐全且合规的报告通过校验;confidence 按主机名计算:同一主机的两个网址为 single_source,`www.a.com` 与 `a.com` 视为同一主机,两个不同主机为 multi_source;输入里写错的 confidence 被覆盖
- AC-2:countChars 按 3.1 计数,3.1 的三个例子结果正确;纯中文按字数计
- AC-3:title、highlight 三项、要点、relevance、summary 各自超出上限 1 字时报错,错误含位置、实际字数与上限;恰好等于上限时通过
- AC-4:引用不存在的来源、要点来源不是卡片来源的子集、来源未被引用、卡片或来源 id 重复,各自报出对应错误
- AC-5:来源网址不在 allowedUrls 时报错;只差末尾 `/` 或 `#` 片段的网址视为同一网址
- AC-6:同时存在多个错误时一次全部列出
- AC-7:结构错误(缺字段、类型错、多出未定义字段、卡片多于 5 张、要点多于 3 条、来源多于 3 个)转成中文错误信息,不抛异常;传入 null、字符串等非对象也不抛异常
- AC-8:cards 为空、sources 为空且 summary 合规时通过
- AC-9:没有 highlight 的卡片通过;有 highlight 但缺 value 或 label 时报错

## 5. 测试要求

- 纯函数测试,无模型、无网络;测试名以 AC 编号开头

## 6. 涉及文件与依赖

允许新增:`src/schemas/report.ts`、`src/schemas/count.ts`、`src/schemas/validate.ts`、`src/schemas/index.ts`、`tests/schemas/**`。

允许新增的依赖:无(zod 已有)。

明确禁止修改:`src/agent/`、`src/model/`、`src/tools/`、`src/cli/`、`.github/`、`.cursor/`、`AGENTS.md`、任何 `.env*`、已有测试。

## 7. 非功能要求

- 校验是确定性代码,不用模型
- 约 400 行以内(测试另计);超出时在回执写明行数

## 8. 发布、回滚与线上核实判据

- 没有线上行为变化,合并即可;回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过
- 仅触及允许的文件;回执完整

## 10. 开放问题

- 无
