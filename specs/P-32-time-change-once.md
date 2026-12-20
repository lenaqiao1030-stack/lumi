# P-32 同一个改期只问一次:你点过「保持不变」后不再出同一张卡

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 6 节(注意力与信任)、第 5.3 节(待确认卡);specs/P-11-suggestions.md 第 3 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-11
- 推荐模型:grok-4.7

## 1. 背景与目标

12-20 Claude 静态核查加临时测试(未提交)发现:追踪判断只拿本次网页资料和待办时间做比较,不知道上一次查到什么、你决定过什么。官网一直写着同一个时间、而你的待办时间不同(比如官网截止周三、你计划周五投递)时:

1. **点了「保持不变」,第二天又问一次**:每次检查都得到同一个 timeChange,`addTimeChange` 照样新建一张 time_change 卡。你拒绝过的事会每天再问
2. **不点按钮时每次换一张新卡**:旧卡作废、新卡 createdAt 更新,看起来像一条新消息,还多占当天的待确认名额

目标:同一件待办、同一个新时间,只问一次。只改出卡规则,不改模型、不改追踪记录(Run)。

服务演示里的待确认卡(P-11,演示第 7 步前后)和自用两周的「不重复打扰」。

已定的规则(写 spec 时确认):

- 判断「问过」= 这件待办已有一张 time_change 卡,proposedDate 和 proposedTime 都相同(null 等于 null),状态不是 expired(queued、shown、resolved 都算,resolved 不论 resolution)
- 问过就什么都不做:不建新卡、不把旧卡作废
- 新时间不同时照旧(旧卡作废、建新卡);旧卡因「换了新时间」或「待办完成」作废后,这个时间再出现可以再问
- 追踪记录、速览重写、页面都不变

## 2. 范围

做:

- `src/pa/attention.ts`:新增纯函数 `alreadyAskedTimeChange`
- `src/pa/worker.ts`:`addTimeChange` 在读出建议之后、作废旧卡之前调用它,问过就直接返回

不做(明确写出):

- 把上一次追踪结果传给判断模型,区分「刚变」和「一直如此」(以后再说)
- 判断模型拿到今天日期(以后再说)
- outcome 为 relevant 时每次重写速览的次数控制(以后再说)
- 卡片文案、按钮、页面

## 3. 接口与数据结构

### 3.1 `alreadyAskedTimeChange`(`src/pa/attention.ts`)

```ts
export function alreadyAskedTimeChange(
  suggestions: readonly Suggestion[],
  userId: string,
  todoId: string,
  proposedDate: string | null,
  proposedTime: string | null,
): boolean;
```

有任意一条满足以下全部条件时返回 true,否则 false:`userId` 相同、`kind === "time_change"`、`todoId` 相同、`proposedDate` 相同、`proposedTime` 相同、`status !== "expired"`。不改入参。

### 3.2 `addTimeChange`(`src/pa/worker.ts`)

在 `buildTimeChangeDraft` 得到 draft、读出 suggestions 之后,先调用 `alreadyAskedTimeChange(file.items, ctx.userId, todo.id, draft.proposedDate, draft.proposedTime)`;为 true 时直接返回,不写 suggestions.json。其余逻辑不变。

## 4. 验收标准

每条都必须可测试,编号唯一,测试名以编号开头。模型一律用注入的假 `runCheck`。

- AC-1:`alreadyAskedTimeChange`:同待办同时间、状态 shown / queued / resolved(kept、changed 各一)时返回 true;状态 expired 时 false;时间不同(日期不同、时间不同、一个 null 一个非 null)时 false;别人的、别的待办的、kind 不是 time_change 的都 false
- AC-2:假 runCheck 每次都返回同一个 timeChange(与待办时间不同),连查 3 次:suggestions 里只有 1 张 time_change 卡,状态 shown,id 和 createdAt 与第一次相同;runs 里有 3 条 Run
- AC-3:第一次出卡后发 `suggestion_act {action: "keep"}`,卡变 resolved / kept;再查一次(同一个 timeChange):不新增卡,看板(visibleSuggestions)上没有这件待办的卡
- AC-4:先出 12-16 的卡,再查得 12-18:旧卡 expired,新卡 12-18 shown(与 P-11 AC-3 相同);再查回 12-16:12-18 那张 expired,新建一张 12-16 的卡 shown
- AC-5:出卡后完成待办,卡变 expired;撤销完成后卡恢复(P-11 AC-19 不变);恢复后再查同一个 timeChange 不新增卡
- AC-6:问过而不出卡时,当天待确认名额不变(用 placeDecision 的计数断言:第二次检查后今天 shown 的 decision 卡仍是 1 张)

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/pa/time-change-once.test.ts`,可用 `tests/helpers/watch-check-harness.ts` 的 `bootWatchCheck`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试:无(Claude 云端试改后,已有 1136 条测试全部通过)
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/pa/attention.ts`(只加 3.1 的函数)、`src/pa/worker.ts`(只改 `addTimeChange` 与 import)
- `tests/pa/time-change-once.test.ts`、`tests/helpers/**`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/assistant/**`、`src/schemas/**`、`src/server/**`、`src/pa/` 下除上述两个外的文件、已有测试、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 不调模型,不加数据字段,不改 suggestions.json 结构
- 改动预计源码约 20 行、测试约 150 行

## 8. 发布、回滚与线上核实判据

- 云端:Claude 用演示数据造一件待办(时间 12-20)和一条追踪,注入假 runCheck 每次返回 12-16;/demo 跳到下一个到点两次,看板只有一张待确认卡;点「保持不变」后再跳一次,看板没有卡,待办详情的追踪记录多一条
- 用户本机:不需要额外核实
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
