# P-24 追踪不卡住:下次检查时间顺延,追踪页能看全文和来源

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 4.3 节(N3、UC-04)、第 8 节「Lumi 不在线时错过的到点一律不补」;技术文档 v4 第 3.2 节(Watch、Run)、4.2 节(/watches)(本 spec 已写全所需信息)
- 依赖的前置 spec:P-12
- 推荐模型:grok-4.7

## 1. 背景与目标

用户 12-13 本机核实 P-21 时发现两个问题:

1. **追踪会永远卡住**。用户数据里「企业代理或模型平台方向的 AI 产品经理招聘」这条追踪的 nextCheckAt 停在 2026-12-12T17:00Z,演示时钟已到 12-22,页面一直写「还没查过」。原因:扫描器只取 (游标, 现在] 窗口里的到点,启动时游标 = 现在(P-07 定的「不补」)。Lumi 不在线时错过了 09:00,这条追踪的 nextCheckAt 就落在游标之前,之后再也不会被选中。笔记本合盖过夜就会触发,不只是旧数据。反方向也有:演示快进后点「回到现在」,nextCheckAt 留在 10 天后,真实时间里要 10 天后才查。
2. **单独添加的追踪看不到完整结果和来源**。追踪页每条只显示一行、截到 40 字且没有省略号(看起来像坏了);完整内容和来源链接只在待办详情的「追踪记录」里。不挂待办的追踪(你单独添加的、挂目标的)在哪里都看不到全文。

目标:错过的到点不补,但下次检查时间要顺延到下一个检查时刻;追踪页每条都能展开看自己的追踪记录。不调模型、不新增数据字段。

服务演示第 4 步(追踪页能看到查到了什么)和第 7 步(追踪记录),以及自用两周时追踪不失灵。

已定的规则(写 spec 时确认):

- 顺延不补:落在游标之前的 nextCheckAt 改成下一个 `watch.checkAt`(默认 09:00),不建 Job、不写 Run
- 追踪页每条加折叠的「追踪记录」,内容和待办详情的那一块相同
- 一行摘要超过 40 字时末尾加「…」

## 2. 范围

做:

- worker 新增「整理下次检查时间」:把进行中追踪的 nextCheckAt 收回到合法区间
- 在 worker 启动时、以及演示时钟三个动作(plus_day、next_due、reset)之后各执行一次
- 追踪页「你添加的」「自动添加」每条加折叠的「追踪记录」(最多 10 条,有记录才显示)
- `latestLine` 截断时加「…」

不做(明确写出):

- 补查错过的检查(仍然不补)
- 已结束追踪的记录展示(已结束分组保持一行)
- 改检查频率、改 checkAt 配置、改 P-21 的失败重试规则
- 资料抽屉、追踪记录分页、样式调整(留给 P-15)

## 3. 接口与数据结构

### 3.1 整理下次检查时间

新增纯函数(放在 `src/pa/watch-view.ts` 之外的 `src/pa/watch-schedule.ts`,不引用模型、网络、环境变量):

```ts
// 返回需要改 nextCheckAt 的追踪(只返回有变化的),不改入参
export function normalizeNextChecks(input: {
  watches: readonly Watch[];
  userId: string;
  now: Date;          // 当前时钟(含演示偏移)
  cursorMs: number;   // 扫描游标;启动时等于 now
  checkAt: string;    // rules.watch.checkAt,如 "09:00"
}): Array<{ id: string; nextCheckAt: string }>;
```

规则(只看 `userId` 本人、`status === "active"`、`nextCheckAt !== null` 的追踪):

- 记 `next = nextWatchCheck(now, checkAt)`(P-09 已有函数,下一个 checkAt 时刻)
- nextCheckAt 无法解析,或 `≤ cursorMs`(落在游标之前,永远不会被扫到):改成 `next`
- nextCheckAt `> next + 24 小时`(演示「回到现在」后留在未来很远):改成 `next`
- 其余不动。包括 P-21 第一次失败后排的「现在 + 60 分钟」重试时间:它在游标之后、早于 next,保持不变

worker 里新增 `rollWatchSchedule(cursorMs)`:读 watches,调用 `normalizeNextChecks`,有变化才写回;不建 Job、不写 Run、不写事件。

调用时机:

- `start()`:在 `settleStaleJobs()` 之后,`cursorMs = 当前时钟`
- `handleClock` 的 reset、plus_day、next_due 三个分支末尾,`cursorMs = 刚设置的游标`

### 3.2 追踪页的追踪记录

- 把 `src/server/pages/todos.ts` 里的 `recordHtml`、`sourceHtml` 移到新文件 `src/server/pages/watch-records.ts` 并导出,待办详情改为从这里引用(输出不变)
- `watchRow` 在菜单之后追加:该追踪本人的 Run 经 `listWatchRecords([watch], runs, 10)` 得到的记录;为空时不输出;不为空时输出 `<details><summary>追踪记录</summary><ul>…</ul></details>`(文案用已有的 `COPY.watchLog`)
- 来源链接规则沿用 P-10 AC-14:只有 http、https 生成链接,新窗口打开,带 `rel="noopener noreferrer"`

### 3.3 省略号

`latestLine` 里正文(去掉 [sN] 之后)超过 40 字时,取前 40 字再加「…」;不超过时不加。

## 4. 验收标准

**整理下次检查时间**

- AC-1:`normalizeNextChecks` 对 nextCheckAt 早于游标的进行中追踪返回 `next`(下一个 checkAt);now 在 checkAt 之前时是当天的 checkAt,之后是第二天的
- AC-2:nextCheckAt 晚于 `next + 24 小时` 的追踪返回 `next`
- AC-3:nextCheckAt 在 (游标, next + 24 小时] 之内的不返回,包括「现在 + 60 分钟」的重试时间
- AC-4:已结束、nextCheckAt 为 null、别人的追踪不返回;nextCheckAt 不是合法时间的返回 `next`
- AC-5:worker `start()` 时,数据里 nextCheckAt 早于当前时钟的进行中追踪被改成下一个 checkAt;不新增 Job、Run、事件
- AC-6:演示「回到现在」(reset)后,nextCheckAt 在 10 天后的追踪被改成真实时间的下一个 checkAt
- AC-7:演示 plus_day、next_due 之后执行一次整理:到点已派发的追踪不受影响(随后由 P-21 的到点处理改成下一个 checkAt),没派发且落在游标之前的被顺延
- AC-8:整理后这条追踪能被扫描器在下一个 checkAt 选中并建 check Job(端到端:造一条 nextCheckAt 在过去的追踪 → start → 快进到下一个 09:00 → 出现 check Job)

**追踪页**

- AC-9:有 Run 的进行中追踪,在追踪页这一行下出现折叠的「追踪记录」,按时间倒序,最多 10 条,每条显示时间、结果标签、正文和来源
- AC-10:没有 Run 的追踪不输出「追踪记录」
- AC-11:来源 url 是 http、https 时生成新窗口链接并带 `rel="noopener noreferrer"`;其他协议只显示转义后的标题
- AC-12:正文、来源标题里的 `<script>` 等被转义,页面不含脚本
- AC-13:待办详情的「追踪记录」输出与改动前一致(移动函数后回归)

**省略号**

- AC-14:去掉 [sN] 后正文超过 40 字时,`latestLine` 返回前 40 字加「…」;正好 40 字或更短时不加

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/pa/watch-schedule.test.ts`、`tests/pa/worker-watch-schedule.test.ts`、`tests/server/watches-records.test.ts`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试:`tests/pa/watch-view.test.ts` 里 AC-1 对 40 字截断结果的断言(改为带「…」);其余已有测试不改
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 新增 `src/pa/watch-schedule.ts`、`src/server/pages/watch-records.ts`
- 修改 `src/pa/worker.ts`(只加 rollWatchSchedule 及其两处调用)、`src/pa/index.ts`、`src/pa/watch-view.ts`(只改 latestLine 的省略号)、`src/server/pages/watches.ts`、`src/server/pages/todos.ts`(只把两个函数移出去并改成引用)
- 第 5 节列出的新测试与授权修改的已有测试

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/schemas/**`、`src/assistant/**`、`src/agent/**`、`src/model/**`、`src/tools/**`、`src/pa/timers.ts`、`src/pa/chat.ts`、`src/pa/check.ts`、`src/cli/**`、`src/server/pages/` 下除 watches.ts、todos.ts、watch-records.ts 以外的文件、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`、`vitest.config.ts`

## 7. 非功能要求

- 不调模型、不联网;整理是一次读写 watches.json,追踪 100 条以内耗时可忽略
- 样式用最朴素的默认样式,不要照原型的 CSS

## 8. 发布、回滚与线上核实判据

合并后用户本机核实:

1. `git pull`,`pnpm lumi serve`(会顺带整理一次)
2. 打开 http://127.0.0.1:4173/demo ,点「回到现在」
3. 打开 http://127.0.0.1:4173/watches :预期「企业代理或模型平台方向的 AI 产品经理招聘」不再永远卡在「还没查过」——在 /demo 点「跳到下一个到点」后,约 1–3 分钟这一行变成「今天:…」
4. 「Anthropic 官方招聘页产品经理岗位更新」这一行下有「追踪记录」,点开能看到完整的一句话和来源链接,点链接在新窗口打开原网页
5. 一行摘要超过 40 字时末尾有「…」

回滚:revert 本 PR;只改过 nextCheckAt,留着不影响旧版本。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内(源码粗估 150 行),仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无。
