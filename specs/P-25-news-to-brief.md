# P-25 带新闻问 Lumi,有用的写进速览

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 4.4 节(UC-05 备选流 1a)、第 5.5 节(A5 不能做:和你有关的内容经 A1 你同意后进资料)、第 7.1 节演示第 5 步;specs/P-18-chat-more.md 第 3.2 节(带上下文进入)、specs/P-12-brief.md(速览)(本 spec 已写全所需信息)
- 依赖的前置 spec:P-13
- 推荐模型:grok-4.7

## 1. 背景与目标

演示第 5 步:打开早报里的一条新闻,点气泡问「这对面试有没有用」;对话自动带上这条新闻,Lumi 的回答写进面试速览,待办数量不变。P-13 做了新闻抽屉;本 spec 做后半:带新闻进对话,以及「写进速览」确认卡。

用户 12-15 定(按 Claude 建议):

- 写进速览要你点头:Lumi 出一张「写进速览」卡,你点「写进速览」才写;不新建待办
- 来源由代码从这条新闻带过去,模型不写网址
- 从对话写进的内容单独存在速览的「补充」里;追踪查到新消息重写速览时,「补充」保留不丢
- 待办还没有速览时也能写:先建一份只有「补充」的速览;P-12 到点写速览时照常写「最近两周」,并照常出「已备好」卡
- 演示用当天真实新闻,不一定和虚构的 Northwind 有关;问「对面试有没有用」照样走这条流程

## 2. 范围

做:

- 带新闻进对话:抽屉打开时气泡带上这条新闻;`/chat?ctx=news:…` 显示上下文条;对话输入里带上新闻
- 对话输出新增 `note` 意图与「写进速览」卡;确认后写进速览的「补充」
- 速览内容加 `notes`;P-12 的到点条件与重写规则相应调整;待办详情显示「补充」

不做(明确写出):

- 资料(material)、追踪(watch)作为对话入口;目标下的清单写进
- 从新闻新建待办、追踪;改早报写作
- 卡片上改字段;一次写进多件待办

## 3. 接口与数据结构

### 3.1 数据(`src/schemas/pa.ts`、`src/schemas/chat.ts`)

```ts
// 速览内容:recent 允许为空,新增 notes(新的在前)
const briefContentSchema = z.strictObject({
  type: z.literal("brief"),
  recent: z.array(recentItem).max(6),            // 原来 .min(1).max(6)
  questions: z.array(questionItem).max(5),
  notes: z.array(z.strictObject({ text: textOf(1, 60), sourceIds: z.array(z.string()) })).max(10).default([]),
});
// refine:recent.length + notes.length ≥ 1

const noteCardSchema = z.strictObject({
  kind: z.literal("note"),
  todoId: z.string(),
  text: z.string().min(1).max(60),               // 一句话,不写 [sN]
});
// chatOutputSchema:intent 加 "note";card 加 noteCardSchema;refine intent = note ⇔ card.kind = note
```

旧数据没有 `notes` 时按 `[]` 读入。

### 3.2 带新闻进对话

- 新闻上下文编号 `news:<reportId>:<cardId>`:reportId 符合现有 `REPORT_ID`,cardId 为 1–20 位字母、数字、`_`、`-`;报告读得到且这张卡存在才算合格
- P-13 的抽屉打开时(看板、`/news/<id>`),气泡文字为「关于「{新闻标题}」，」「有事随时问我。」,链接 `/chat?ctx=news:<reportId>:<cardId>`
- `GET /chat?ctx=news:…` 合格时显示上下文条「关于「{新闻标题}」」+「×」;POST /chat 带合格 ctx 时 `chat_send.context = {kind: "news", id: "<reportId>:<cardId>"}`;其余沿用 P-18 3.2
- 对话输入:worker 的 ctx 加可选 `readReport`(serve 注入,与 handler 用的同一个函数);`buildChatInput` 对 news 上下文生成 `entry = {label: "新闻", text: "{标题}：{正文去掉 [sN] 后的前 400 字}", untrusted: true}`;读不到时 entry 为 null
- `ChatEntry` 加 `untrusted: boolean`(待办、目标、追踪为 false);`runChat` 把它原样交给 `buildContext`(新闻是网页内容,按不可信资料装进 `<material trust="untrusted">`)

### 3.3 提示词(`src/assistant/chat.ts`)

在现有规则后加一条:

> 入口是新闻、用户想知道它和某件待办的关系,并且你判断这条新闻对那件待办值得留着备用时:intent 填 note,text 用一句话写这条新闻对那件事有什么用(不超过 60 字,不写来源编号),todoId 只能用待办列表里的编号。不要因为新闻新建待办或追踪。

### 3.4 job_done(chat)对 note 卡的代码修正

note 卡只在以下都满足时保留,否则卡片为 null、回复照常:

- 你这条消息的 context 是合格的新闻上下文
- todoId 是你的、open、kind = once 的待办

保留时卡片 data 存 `{todoId, text, newsId}`,newsId 取自你这条消息的 context(不取模型输出)。

### 3.5 确认「写进速览」(card_confirm)

1. 重新检查:待办仍是你的 open 一次性待办、新闻仍读得到;否则数据不变,卡片仍 pending
2. 来源 = 这张新闻卡正文里引用、且在报告 sources 里存在的来源(与 P-13 来源数规则相同),按 sN 顺序
3. 这件待办已有速览:来源追加到 Material.sources 末尾,编号接着现有最大的 sN 往后排;notes 最前面加 `{text, sourceIds: 新编号}`;超过 10 条删掉最旧的一条;updatedAt = 现在
4. 还没有速览:新建 Material `{todoId, goalId: null, type: "brief", title: "速览", content: {type: "brief", recent: [], questions: [], notes: [这一条]}, sources: 新编号 s1…}`;不出「已备好」卡
5. 卡片 confirmed,resultIds = [速览编号];todos.json 不变
6. card_decline:卡片 declined,数据不变

### 3.6 P-12 的调整(`src/pa/material.ts`、`src/pa/worker.ts`)

- 到点条件「还没有速览」改为「还没有速览,或速览的 recent 为空」
- job_done(material)写速览时:
  - 已有速览且 recent 为空 → 当作第一次写好:写入 recent、questions,保留 notes,出「已备好」卡(与 P-12 第一次相同)
  - 已有速览且 recent 不空 → 照旧只替换,不出卡,保留 notes
  - 保留 notes 时来源重排:新研究的来源在前(s1…sK),notes 引用的旧来源接在后面重新编号,notes 的 sourceIds 跟着改;notes 不再引用的旧来源丢掉

### 3.7 页面

**对话页 note 卡**

| 状态 | 显示 |
| --- | --- |
| pending | 「写进「{待办标题}」的速览」/ text / 「来源：{新闻标题}」/ 主按钮「写进速览」、次按钮「不用」 |
| confirmed | 「已写进速览」+ 指向 `/todos/<待办编号>` 的「查看 ›」 |
| declined | 「没有写进」 |

**待办详情「资料」块**(P-12)

- 速览存在就显示(包括只有 notes 时)
- 「最近两周」只在 recent 不空时显示;「值得准备的」规则不变
- 新小标题「补充」:notes 不空时显示,每条一行 text,后面接来源角标 `[sN]` 链到下面的来源;放在「值得准备的」之后、来源行之前

## 4. 验收标准

每条都必须可测试,编号唯一,测试名以编号开头。模型一律用假模型或注入的假 `runChat`、`runBrief`。

**数据**

- AC-1:没有 notes 字段的旧速览能读入,notes 为 [];recent 为空且 notes 为空的速览不合格;recent 为空、notes 一条的合格
- AC-2:`chatOutputSchema` 接受 intent = note 配 note 卡;intent 与卡不配对时不合格;text 超过 60 字不合格

**带新闻进对话**

- AC-3:`/?news=<存在的卡片>` 页面的气泡文字为「关于「新闻标题」，」并链到 `/chat?ctx=news:<reportId>:<卡片编号>`;不带 news 参数时气泡是默认文字
- AC-4:`GET /chat?ctx=news:<合格>` 显示「关于「新闻标题」」上下文条;报告不存在、卡片不存在、格式不对(如 `news:x`)时不显示
- AC-5:带合格新闻 ctx 的 POST /chat,入队的 chat_send.context 为 `{kind: "news", id: "<reportId>:<卡片编号>"}`
- AC-6:`buildChatInput` 对新闻上下文生成 label「新闻」、text 含标题和去掉 [sN] 的正文(不超过 400 字)、untrusted = true;待办、目标、追踪的 entry untrusted = false
- AC-7:`runChat` 发出的请求里,新闻入口在 `<material trust="untrusted"` 标签里;system 含「note」和「不要因为新闻新建待办」

**写进速览卡**

- AC-8:假 `runChat` 返回 note 卡、消息带合格新闻上下文、todoId 是 open 一次性待办 → 多一条 Lumi 消息,card.kind = note、pending,data.newsId 等于消息上下文编号
- AC-9:消息没有新闻上下文、todoId 不存在、已完成或是重复待办时 → 回复照常写入,card 为 null
- AC-10:确认 note 卡(待办已有速览、已有 s1–s3):notes 最前面多一条,sourceIds 为 s4 起的新编号,对应来源的 url 与新闻卡引用的来源一致;recent、questions 不变;todos.json 不变;卡片 confirmed、resultIds = [速览编号]
- AC-11:已有 10 条 notes 时再确认一条,最旧的被删,仍为 10 条
- AC-12:待办还没有速览时确认 → 新建一份速览,recent 为空、notes 一条、sources 为 s1 起;不新增 ready 卡
- AC-13:确认前待办已完成或新闻读不到 → 数据不变,卡片仍 pending;card_decline → declined,数据不变
- AC-14:同一张卡确认两次只写一次

**P-12 的调整**

- AC-15:只有 notes、recent 为空的速览,在到点窗口内仍会产生 brief 到点;recent 不空的不产生
- AC-16:对 recent 为空的速览写好 brief 后:recent、questions 写入,notes 原样保留,出一张 ready 卡
- AC-17:对 recent 不空的速览重写后:notes 保留;新研究来源为 s1…sK,notes 的来源接在后面重新编号且 sourceIds 跟着改,链接仍指向原来的 url;不出卡

**页面**

- AC-18:对话页 note 卡在 pending、confirmed、declined 下按 3.7 表显示
- AC-19:待办详情:只有 notes 时显示「资料」块和「补充」,不显示「最近两周」;notes 的角标链到对应来源;text 里的 `<script>` 被转义
- AC-20:copy.ts 新增文案通过 P-04 的扫描测试;页面仍不含 `<script`

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/pa/chat-note.test.ts`、`tests/pa/worker-note.test.ts`、`tests/pa/material-notes.test.ts`、`tests/server/chat-news.test.ts`、`tests/assistant/chat-note.test.ts`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试:P-18 AC-3 中「`ctx=news:x` 不显示上下文条」的断言(改为本 spec AC-4 的说法);断言速览 recent 至少 1 条的 schema 断言;断言 ChatEntry 只有 label、text 两个字段的断言;其余已有测试不改
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/schemas/pa.ts`(只改 briefContentSchema)、`src/schemas/chat.ts`
- `src/assistant/chat.ts`
- `src/pa/chat.ts`、`src/pa/material.ts`、`src/pa/worker.ts`
- `src/cli/serve.ts`(只给 worker 注入 readReport)
- `src/server/handler.ts`、`src/server/pages/chat.ts`、`src/server/pages/todos.ts`、`src/server/pages/board.ts`、`src/server/pages/news.ts`、`src/server/pages/news-drawer.ts`、`src/server/copy.ts`
- 第 5 节列出的新增测试与授权修改的已有测试

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/daily/**`、`src/assistant/harness/**`、`src/assistant/material.ts`、`src/assistant/check.ts`、`src/agent/**`、`src/model/**`、`src/tools/**`、`src/page/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 新闻正文按不可信资料进模型;模型只能决定「写不写、写哪件待办、写一句什么」,来源与网址由代码带
- 页面仍然没有脚本
- 改动预计源码约 450 行

## 8. 发布、回滚与线上核实判据

合并后用户本机核实(需要和 `pnpm lumi daily` 一样的环境变量;先有一期早报和一件带追踪的一次性待办,如「下周三 10:00 Northwind 面试」):

1. 打开 http://127.0.0.1:4173/ ,点早报里一条新闻打开抽屉;右下角气泡变成「关于「新闻标题」，」
2. 点气泡:对话页顶部有「关于「新闻标题」」;输入「这条对我周三的面试有没有用」发送
3. 预期:Lumi 回答,并出一张「写进「…面试」的速览」卡,有一句话和「来源：新闻标题」
4. 点「写进速览」→「已写进速览」→ 点「查看 ›」:待办详情「资料」里有「补充」,那一句后面的角标链到新闻的原文
5. 看板的待办数量没有变化

回滚:revert 本 PR;旧版本读到带 notes 的速览会校验失败,回滚前用 Claude 给的命令去掉 notes 字段。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内,仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无
