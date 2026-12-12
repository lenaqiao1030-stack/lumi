# P-18 对话进阶：追踪卡、修改卡、进展卡、自动添加追踪、带上下文进入

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 4.2(UC-02 备选流 1a)、4.3、5.1、5.2 节，第 7.1 节演示第 2、4、8 步;技术文档 v4 第 5.3、7.1 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-09
- 推荐模型:grok-4.7

## 1. 背景与目标

P-09 的对话只能建目标和一次性待办。本 spec 补齐 PRD 5.1 剩下的对话能力，让演示第 2、4、8 步能走:

- 第 2 步：确认面试待办时,Lumi 顺手自动添加一条竞品追踪并说明原因，你可以一键移除
- 第 4 步:「OpenAI 发布会定了日期就告诉我」→ 追踪卡 → 开始追踪
- 第 8 步：面试待办打勾后底部问「怎么样了？」,你说「一面过了，二面 12月18日」→ 进展确认卡 → 目标情况多一条进展，看板多一条「Northwind 二面」

另外两件:「改到周四」「这条追踪改成盯发布会日期」这类一句话改安排 → 修改确认卡;从待办、目标详情、追踪页进对话时带上这件事(P-10 追踪页的「修改」就是带着这条追踪进对话)。

已定的规则(写 spec 时确认):

- 仍是 P-09 的一次助理调用，只扩大输出 schema;新卡片照旧要你点主按钮才生效
- 修改卡上的「改前」由代码从当前数据取，不用模型写的;只能改 P-05 / P-06 编辑弹窗能改的字段
- 自动添加追踪是唯一不用你点头就生效的写入(PRD 红线「可以默默看」):过三道闸(上限、类别、重复),对话里单独一条告知 +「移除」
- 带上下文进入只支持待办、目标、追踪三种;新闻和资料在 P-13、P-12
- 「怎么样了？」只在完成挂在进行中目标下的待办后出现，可跳过

## 2. 范围

做:

- `src/schemas/chat.ts`:输出 schema 加 watch / edit / progress 三种卡和 autoWatch 字段
- `src/pa/chat.ts`:装配输入时带入口对象;三种新卡的确认处理;自动添加三道闸
- `src/pa/worker.ts`:`card_confirm` 新三种卡;`job_done`(chat)处理 autoWatch;新事件处理 `watch_remove`(带 5 秒撤销)
- `src/assistant/chat.ts`:提示词加新规则;入口对象进 `entry` 块
- `src/server/pages/chat.ts`、`src/server/pages/parts.ts`、`src/server/handler.ts`、`src/server/copy.ts`:新卡片、上下文条、`?ctx=`、「怎么样了？」条、POST /watches/:id/remove

不做(明确写出):

- `watch_stop`、追踪页、追踪执行与「确认后马上查」(P-10)
- 新闻、资料入口(P-12、P-13);记忆(P-19)
- 卡片上改字段;对话建重复待办;修改重复待办的重复规则

## 3. 接口与数据结构

### 3.1 输出 schema(在 P-09 基础上扩展)

```ts
const draftWatchSchema = z.strictObject({
  kind: z.literal("watch"),
  query: z.string().min(1).max(80),
  until: dateSchema.nullable(),
});
const editConfirmSchema = z.strictObject({
  kind: z.literal("edit"),
  target: z.enum(["todo", "goal", "watch"]),
  id: z.string(),
  changes: z.strictObject({                 // 至少一项
    title: z.string().min(1).max(60).optional(),
    date: dateSchema.nullable().optional(), // 待办
    time: clockTimeSchema.nullable().optional(),
    remind: remindEnum.optional(),
    goalId: z.string().nullable().optional(),
    deadline: dateSchema.nullable().optional(), // 目标
    query: z.string().min(1).max(80).optional(), // 追踪
    until: dateSchema.nullable().optional(),     // 追踪
  }),
});
const progressConfirmSchema = z.strictObject({
  kind: z.literal("progress"),
  goalId: z.string(),
  contextAdd: z.strictObject({ label: z.string().min(1).max(6), text: z.string().min(1).max(60) }),
  youDo: z.array(z.strictObject({
    title: z.string().min(1).max(60), date: dateSchema.nullable(), time: clockTimeSchema.nullable(),
    remind: remindEnum,
  })).max(3),
});
const autoWatchSchema = z.strictObject({
  query: z.string().min(1).max(80),
  reason: z.string().min(1).max(30),
  todoId: z.string().nullable(),
  goalId: z.string().nullable(),
  category: z.enum(["work", "study", "health", "money", "relationship", "other"]),
});
// chatOutputSchema:intent 加 "watch" | "edit" | "progress";card 加上面三种;新增 autoWatch: autoWatchSchema.nullable()
// refine:intent 与 card.kind 一一对应(goal/todo/watch/edit/progress),answer / refuse 时 card 为 null
```

### 3.2 带上下文进入

- `GET /chat?ctx=todo:t_x` / `goal:g_x` / `watch:w_x`:对象存在且属于你时，页面顶部显示上下文条「关于「标题或追踪内容」」+「×」(链到 /chat);表单带隐藏字段 `ctx`。对象不存在或格式不对时当作没有上下文
- `POST /chat` 的 `ctx` 合格时 `chat_send.context = {kind, id}`;提交后跳回 `/chat?ctx=原值`(这样上下文在你点 × 之前一直保留)
- 你的 Message 存 `context`;`buildChatInput` 加字段 `entry: {label, text} | null`:
  - 待办:label「待办」,text =「编号 t_x「标题」日期时间，所属目标「标题」」
  - 目标:label「目标」,text =「编号 g_x「标题」期限 …」
  - 追踪:label「追踪」,text =「编号 w_x「追踪内容」关联待办或目标的标题」
- `runChat` 把 entry 传给 `buildContext` 的 `entry`(`untrusted: false`)

### 3.3 新卡片的确认(`card_confirm`)

| 卡 | 确认时做什么 | resultIds |
| --- | --- | --- |
| watch | 新建 Watch `{query, source: "explicit", todoId: null, goalId: null, reason: null, until: 卡上 until ?? 今天 + watch.defaultDays 天, nextCheckAt: 下一个 checkAt}` | [追踪编号] |
| edit | 目标对象此刻仍可编辑(待办 open、目标 active、追踪 active)时，待办和目标按 `todo_edit` / `goal_edit` 事件现有的处理逻辑(同一段代码)写入 changes,追踪直接改 query、until;只允许该对象在编辑弹窗里能改的字段(一次性待办:title、date、time、remind、goalId;重复待办:title、goalId;目标:title ≤40 字、deadline;追踪:query、until),含不允许的字段或对象已不可编辑时不改数据，卡片保持 pending | [对象编号] |
| progress | 目标仍 active 时:context 末尾加一条 `{新 k_ 编号, label, text, sourceMessageId: 卡片消息, updatedAt: now}`(已满 20 条先删最早一条);youDo 每条按 P-09 复述卡的规则建一次性待办，goalId = 这个目标;目标已结束则不改数据、卡片保持 pending | [新待办编号…] |

job_done 时的代码修正(在 P-09 的基础上加):

- edit 卡：卡片 data 里额外存 `from`(由代码按 id 从当前数据取出 changes 涉及字段的现值);id 不属于你或对象不可编辑 → 这张卡丢掉，只留回复文字
- progress 卡:goalId 不是你的 active 目标 → 卡丢掉;youDo 每条按 P-09 的 date / time / remind 修正规则处理

### 3.4 自动添加追踪

job_done(chat)成功且 `autoWatch` 非空时，在写完 Lumi 回复之后:

1. 三道闸(纯函数，写在 `src/pa/chat.ts`):你 active 的 `source = auto` 追踪已有 `watch.autoMax` 条 → 不加;`category` 在 `watch.blockedCategories` 里 → 不加;已有 active 追踪的 query 与它去掉首尾空白、不分大小写后相同 → 不加。被挡下的只往 stderr 写一行 JSON 日志(含原因),不告诉你
2. 通过后:todoId 不是你的 open 待办就置 null;goalId 不是你的 active 目标就置 null;两个都有时只留 todoId。新建 Watch `{query, source: "auto", todoId, goalId, reason, until: 今天 + watch.defaultDays 天, nextCheckAt: 下一个 checkAt}`
3. 再写一条 Lumi 消息:text =「我会顺便追踪这件事。」,card = `{kind: "auto_watch", status: "confirmed", data: {query, reason}, resultIds: [追踪编号]}`

### 3.5 移除自动添加的追踪

- `POST /watches/:id/remove`(nonce、CSRF 同 P-04)→ 事件 `watch_remove {watchId}`,跳回原页并带撤销提示
- 工作循环:你的 active 追踪 → `status: ended, endReason: "removed", endedAt: now`,留撤销快照(沿用 P-05 的撤销机制，提示文字「已移除「query」」);已结束或不存在 → 事件标为完成、不改数据

### 3.6 「怎么样了？」

- `POST /todos/:id/done` 处理完后，如果这条待办挂在你的 active 目标下，跳回地址在原有 `undo` 参数之外再加 `ask=待办编号`
- 任意页面带 `ask=t_x` 且该待办已完成、所属目标仍 active 时，在页面底部(撤销提示旁)显示一条:「怎么样了？」+ 单行输入框 + 主按钮「发送」+ 次按钮「跳过」(链接，去掉 ask 参数回原页)
- 「发送」提交到 `POST /chat`,`ctx = goal:所属目标编号`,之后照 3.2 跳到对话页

### 3.7 对话页上的新卡片(按钮与文字写死在 copy.ts)

| 卡片 | 正文 | pending 按钮 | 确认后 | 暂不后 |
| --- | --- | --- | --- | --- |
| 追踪卡 | 「追踪」query;「到期」until(没有写默认天数后的日期) | 主「开始追踪」、次「暂不」 | 「已开始追踪」+「查看 ›」链到 /watches | 「没有开始」 |
| 修改确认卡 | 「修改」对象标题;每个字段一行「字段名:改前 → 改后」(空值写「无」) | 主「确认」、次「保持不变」 | 「已修改」+「查看 ›」链到对象详情 | 「保持不变」 |
| 进展确认卡 | 「记下进展」label:text;有 youDo 时「你要做」每条标题 + 时间 | 主「记下」、次「暂不」 | 「已记下」+「查看 ›」链到目标详情 | 「没有记下」 |
| 自动添加告知 | 「自动添加追踪」query;「原因」reason | 追踪仍 active 时次「移除」(POST /watches/编号/remove) | — | — |

自动添加告知的追踪已结束时只显示「已移除」。

### 3.8 提示词新增规则(`src/assistant/chat.ts`)

在 P-09 的 8 条之外加(各一句):

1. 用户要求盯一件外部的事、有变化告诉他 → intent=watch,出追踪卡
2. 用户要改已有待办或目标的时间、标题、提醒、所属目标，或改一条追踪盯的内容和截止日期 → intent=edit,出修改确认卡，id 只能用列表或入口对象里的编号，只写要改的字段
3. 用户说一件挂在目标下的事做完了、进展如何 → intent=progress,出进展确认卡;youDo 只写用户明确说出的下一步
4. 对话里出现和用户目标或待办有关、值得定期看看的外部动态，而用户没有要求时，可以填 autoWatch,写一句原因;健康、钱、感情相关不填;不确定就不填
5. 有「入口对象」时，用户说的「这个」「它」指的就是它

## 4. 验收标准

每条都必须可测试，编号唯一，测试名以编号开头。模型一律用假模型或注入的假 `runChat`。

**schema 与提示词**

- AC-1:`chatOutputSchema` 接受 intent=watch / edit / progress 配对应卡;intent 与卡不配对时不合格;edit 的 changes 为空对象不合格;autoWatch 为 null 或合格对象都可
- AC-2:`runChat` 的 system 含「追踪卡」「修改确认卡」「进展确认卡」「autoWatch」四个词;有入口对象时 user 里含入口对象的编号和标题

**带上下文**

- AC-3:`GET /chat?ctx=todo:<你的待办>` 显示「关于「待办标题」」和指向 /chat 的「×」,表单含隐藏字段 ctx;`ctx=todo:t_不存在`、`ctx=abc`、`ctx=news:x` 都不显示上下文条
- AC-4:带合格 ctx 的 POST /chat 入队的 chat_send.context 为 `{kind, id}`,303 跳到 `/chat?ctx=原值`;不合格的 ctx 按没有上下文处理
- AC-5:`buildChatInput` 对待办、目标、追踪三种 context 生成 3.2 规定的 entry;你的 Message 存下 context

**新卡片**

- AC-6:确认追踪卡：新建 1 条 explicit 追踪,until 为卡上日期;卡上 until 为 null 时为今天 + defaultDays;resultIds = [追踪编号]
- AC-7:修改卡 job_done 时卡片 data 里的 from 是当前数据的值，而不是模型写的(模型输出里放一个假的 from 字段会让 schema 不合格;断言 from 来自 todos.json)
- AC-8:确认修改卡(待办 date、time):待办被改，lastTouchedAt 更新，效果与同样字段的 todo_edit 事件一致;卡片 confirmed
- AC-26:确认追踪的修改卡(query、until):追踪的 query、until 被改，其余字段不变;追踪已结束时数据不变
- AC-9:修改卡含该对象不能改的字段(如给重复待办改 date)或对象已完成 / 已删除时，确认后数据不变，卡片仍 pending
- AC-10:修改卡的 id 不是你的对象 → job_done 时不出卡，只写回复
- AC-11:确认进展卡:goal.context 多一条(sourceMessageId = 卡片消息);youDo 两条 → 新建两条 once 待办,goalId = 这个目标;resultIds 为这两条待办编号
- AC-12:目标已有 20 条情况时确认进展卡，最早一条被删、新的一条在末尾，总数仍为 20
- AC-13:进展卡的目标在确认前已结束 → 确认后数据不变

**自动添加**

- AC-14:job_done 带合格 autoWatch → 新建 source=auto 追踪(reason、until = 今天 + defaultDays、nextCheckAt = 下一个 checkAt);多一条 Lumi 消息「我会顺便追踪这件事。」,card.kind = auto_watch、resultIds = [追踪编号]
- AC-15:三道闸各一例：已有 autoMax 条 active auto 追踪;category = health;query 与已有 active 追踪仅大小写和首尾空白不同 → 都不新建追踪、不多告知消息
- AC-16:autoWatch 的 todoId 不是 open 待办时存成 null;todoId、goalId 都有效时只留 todoId
- AC-17:P-09 AC-18 的断言改为：除 card_confirm 和合格的 autoWatch 外，没有任何路径新建 Goal、Todo、Watch;autoWatch 永远不新建 Goal 和 Todo

**移除与撤销**

- AC-18:POST /watches/<auto 追踪>/remove → 追踪 ended、endReason = removed;跳回页面带撤销提示「已移除「query」」;5 秒内撤销后追踪恢复 active
- AC-19:移除已结束或不存在的追踪：数据不变
- AC-20:自动添加告知在追踪 active 时显示「移除」按钮，结束后显示「已移除」、没有按钮

**怎么样了**

- AC-21:完成一条挂在 active 目标下的待办后，跳回地址含 `ask=待办编号`;没有目标的待办不含
- AC-22:带 ask 的页面显示「怎么样了？」、输入框、「发送」(表单提交到 /chat,ctx = goal:目标编号)、「跳过」(链接去掉 ask);待办未完成或目标已结束时不显示
- AC-23:从「怎么样了？」发送的消息,chat_send.context = `{kind: "goal", id}`

**页面与文案**

- AC-24:四种新卡片在 pending / confirmed / declined 下的正文与按钮按 3.7 表显示
- AC-25:copy.ts 新增文案通过 P-04 的扫描测试(全角标点、无「稍等」等词)

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/pa/chat-more.test.ts`、`tests/pa/worker-chat-more.test.ts`、`tests/server/chat-more.test.ts`、`tests/assistant/chat-more.test.ts`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试:P-09 的 AC-18 那一个断言(改成本 spec AC-17 的说法);`tests/server/` 里断言 `POST /todos/:id/done` 跳回地址完全相等的断言(允许多出 `ask` 参数);其余已有测试不改
- 评测集：不适用(P-14)

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 修改 `src/schemas/chat.ts`、`src/pa/chat.ts`、`src/pa/index.ts`、`src/pa/worker.ts`、`src/assistant/chat.ts`、`src/server/handler.ts`、`src/server/pages/chat.ts`、`src/server/pages/parts.ts`、`src/server/copy.ts`
- 第 5 节列出的新测试与授权修改的已有测试

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/schemas/pa.ts`、`src/assistant/harness/**`、`src/agent/**`、`src/model/**`、`src/tools/**`、`src/pa/todos.ts`、`src/pa/goals.ts`、`src/server/pages/` 下除 chat.ts、parts.ts 以外的文件、`src/cli/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 红线：待办、目标只由你点确认创建;自动添加只建追踪，且过三道闸(AC-15、AC-17)
- 信任：修改卡的「改前」来自数据(AC-7);自动添加有告知、可移除、可撤销
- 安全：上下文条、卡片文字全部转义;页面不加脚本

## 8. 发布、回滚与线上核实判据

合并后用户本机核实(先有 P-09 里建的目标和面试待办):

1. `git pull`,`pnpm lumi serve`,打开 http://127.0.0.1:4173/chat
2. 说「OpenAI 发布会定了日期就告诉我」:预期出追踪卡，点「开始追踪」后出现「已开始追踪」
3. 说「Northwind 面试改到周四上午 10 点」:预期出修改确认卡，显示「日期：原日期 → 周四的日期」,点「确认」后看板上这条待办时间变了
4. 打开面试待办详情，点右下角气泡：对话页顶部显示「关于「Northwind 面试」」
5. 回看板勾选面试待办：底部出现「怎么样了？」,输入「一面过了，二面 12月18日」发送;预期出进展确认卡，点「记下」后目标详情多一条情况、看板多一条二面待办
6. 若某次回复后出现「我会顺便追踪这件事。」,点「移除」后出现撤销提示

回滚:revert 本 PR;新增的追踪和情况条目都是合法数据，留着不影响旧版本。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内(源码粗估 650 行),仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无。
