# P-28 从待办进对话建的追踪挂到这件待办;卡片确认前不说「已记下」

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 7.1 节演示第 2、6、7 步;specs/P-18-chat-more.md、specs/P-12-brief.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-27
- 推荐模型:grok-4.7

## 1. 背景与目标

12-19 用户本机真模型验收 PRD 7.1 演示 8 步,第 2、6、7 步没走通:

1. 说「下周三下午两点有 Anthropic 产品经理的二面」,模型给的复述卡 `watchQuery` 是 null,待办上没有追踪
2. 于是从这件待办进对话(`/chat?ctx=todo:<id>`)说「帮我盯着这次招聘和面试安排」,模型给了追踪卡,但确认后建出的是 `explicit` 追踪,`todoId` 为 null,没有挂到这件待办上
3. 待办没有挂着的追踪,P-12 的速览永远不会写,「已备好」卡也不会出(第 6、7 步)

另外,模型在用户点确认之前就在回复里说「已记为待办」「已把进展记到目标下」,与「加东西要你点头」的原则不符。

本 spec 修三件事:从待办入口确认的追踪卡挂到那件待办;提示词让面试这类事默认带追踪;提示词禁止在确认前说「已记下」。不改页面。

## 2. 范围

做:

- `src/pa/chat.ts`:`confirmWatchCard` 增加可选的「挂到哪件待办」参数
- `src/pa/worker.ts`:确认追踪卡时,找到这张卡对应的用户消息,入口是待办就把待办传给 `confirmWatchCard`
- `src/assistant/chat.ts`:改 `ROLE_PROMPT` 里的一行、加一行(见 3.3)

不做(明确写出):

- 改追踪卡、复述卡的页面显示
- 改 autoWatch(自动添加追踪)的规则
- 入口是目标时把追踪挂到目标(目标已有 withGoalWatch)
- 改 schema

## 3. 接口与数据结构

### 3.1 `confirmWatchCard`(`src/pa/chat.ts`)

签名增加最后一个可选参数:

```ts
export function confirmWatchCard(
  watches: WatchesFile,
  card: DraftWatch,
  userId: string,
  now: Date,
  random: () => number,
  watchRules: { checkAt: string; defaultDays: number },
  todo?: Todo | null,
): { watches: WatchesFile; resultIds: string[] };
```

- `todo` 为 null 或未传:行为与现在完全相同(`source: "explicit"`、`todoId: null`)
- `todo` 非 null,且 `todo.userId === userId`、`todo.status === "open"`、`todo.kind === "once"`:新追踪 `source: "with_todo"`、`todoId: todo.id`、`goalId: null`;`until` 取 `card.until`,为 null 时取 `todo.date`,`todo.date` 也为 null 时取默认天数(与现在相同的 `defaultUntil`)
- 其他情况(不是这个用户的、已完成、已删除、重复待办):按 `todo` 为 null 处理
- `reason`、`nextCheckAt` 与现在相同

### 3.2 确认时找入口(`src/pa/worker.ts`)

`card_confirm` 处理 `kind === "watch"` 的卡时:

1. 用这条 Lumi 消息的 `jobId` 找到 Job,再用 `job.messageId` 找到触发它的用户消息(与 `handleChatDone` 里 `source` 的找法相同)
2. 用户消息的 `context` 是 `{kind: "todo", id}` 时,读出这件待办(只取当前用户的),传给 `confirmWatchCard`;找不到 Job、找不到消息、入口不是待办、读不到待办时,传 null
3. 其余处理(写 watches、卡片标为 confirmed、`enqueueConfirmedWatch` 马上查一次)不变

### 3.3 提示词(`src/assistant/chat.ts` 的 `ROLE_PROMPT`)

- 把这一行:

  `能替用户盯的外部信息，例如公司招聘页或发布会日期，写进 watchQuery 或 withGoalWatch。健康、钱、感情相关不写。`

  替换为(字符逐字照抄):

  `能替用户盯的外部信息，例如公司招聘页或发布会日期，写进 watchQuery 或 withGoalWatch。面试、考试、交材料、拜访这类和外部机构有关、有日期的待办，watchQuery 默认要填，写清机构和事情；只有纯个人的事（喝水、读书、健身）才填 null。健康、钱、感情相关不写。`

- 在 `ROLE_PROMPT` 数组最后加一行(字符逐字照抄):

  `卡片要用户点确认才生效：给出卡片时，reply 里不要说「已记下」「已加入」「已记为待办」「已记到目标」「已开始追踪」，改说确认后会怎样，例如「确认后我就记下」。`

## 4. 验收标准

每条都必须可测试,编号唯一,测试名以编号开头。

- AC-1:`confirmWatchCard` 传入当前用户 open、once 的待办,`card.until` 为 null、待办日期 2026-12-23 → 新追踪 `source = "with_todo"`、`todoId` = 该待办编号、`goalId = null`、`until = "2026-12-23"`
- AC-2:同 AC-1,但 `card.until = "2027-01-10"` → `until = "2027-01-10"`;待办日期为 null 且 `card.until` 为 null → `until` 等于默认天数算出的日期
- AC-3:`confirmWatchCard` 传入已完成的待办、重复待办、别的用户的待办、null、不传 → 新追踪 `source = "explicit"`、`todoId = null`(五种各一条断言)
- AC-4:工作循环:用户消息带 `context: {kind: "todo", id}`(open、once 的待办),模型输出追踪卡,确认后 watches 里新追踪 `source = "with_todo"`、`todoId` 为该待办;卡片状态 confirmed;入队了一次马上检查(与现有确认追踪卡相同)
- AC-5:工作循环:用户消息不带 context、或 context 是目标 / 新闻 / 追踪 → 确认后新追踪 `source = "explicit"`、`todoId = null`
- AC-6:工作循环:用户消息带 todo context,但确认前这件待办已被标记完成 → 新追踪 `source = "explicit"`、`todoId = null`
- AC-7:挂到待办的追踪满足 P-12 速览到点条件:待办日期为今天起 2 天内、追踪 active、还没有速览时,`briefSource` 在 `watch.checkAt` 为这件待办产生到点(用现有 P-12 的纯函数断言,不跑模型)
- AC-8:`ROLE_PROMPT` 含 3.3 节第一行的新文字、不再含被替换的旧文字;最后一行等于 3.3 节第二行
- AC-9:已有测试不改、全部通过

## 5. 测试要求

- 单元与工作循环测试:新增 `tests/pa/watch-link-todo.test.ts`(AC-1 至 AC-7)、`tests/assistant/chat-prompt-confirm.test.ts`(AC-8);需要的夹具放 `tests/helpers/**`
- 授权修改的已有测试:无。如果有已有测试因 3.3 节提示词逐字断言而失败,只允许把那条断言里的旧文字换成 3.3 节的新文字,并在回执里逐条列出
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/pa/chat.ts`(只改 `confirmWatchCard`)
- `src/pa/worker.ts`(只改 `card_confirm` 的追踪卡分支,可加一个小函数找入口)
- `src/assistant/chat.ts`(只改 `ROLE_PROMPT`)
- 测试:`tests/pa/watch-link-todo.test.ts`、`tests/assistant/chat-prompt-confirm.test.ts`、`tests/helpers/**`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/schemas/**`、`src/server/**`、`src/assistant/harness/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 源码改动预计约 60 行,测试另计

## 8. 发布、回滚与线上核实判据

- 用户本机真模型(Claude 用内置浏览器操作):新建一件「12月23日 Anthropic 产品经理二面」的待办;复述卡应带「我会追踪」一行(模型行为,不强制);若没带,从待办详情的气泡进对话说「帮我盯着这次招聘和面试安排」,确认追踪卡后,待办详情出现「正在追踪」;`/demo` 快进到面试前 2 天的 09:00 后,看板出「已备好」卡,待办详情有速览;回复里不再在确认前说「已记下」
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
