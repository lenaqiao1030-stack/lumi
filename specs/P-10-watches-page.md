# P-10 追踪页：三组列表、停止与移除、详情页的正在追踪与追踪记录

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 4.3 节(N3、UC-04)、第 5.0.10 节(进度与失败用语),第 7.1 节演示第 4、7 步;技术文档 v4 第 3.2 节(Watch、Run)、4.1 节(watch_stop)、4.2 节(/watches)(本 spec 已写全所需信息)
- 依赖的前置 spec:P-20
- 推荐模型:grok-4.7

## 1. 背景与目标

用户本机核实 P-18 时发现：追踪卡上的「查看 ›」打开的 /watches 还是 P-04 留下的固定页面，只写「还没有在追踪的事」。本 spec 把追踪页和详情页里的追踪展示做出来，不调模型、不新增数据。

追踪真正去查、写追踪记录(Run)在 P-21。本 spec 合并后，每条追踪显示「还没查过」;P-21 合并后自动有内容。

服务演示第 4 步(追踪卡确认后，追踪页「你添加的」多一条)和第 7 步的展示部分(待办详情的追踪记录含无更新的那几次)。

已定的规则(写 spec 时确认):

- 追踪页三组：你添加的(进行中、不是自动添加的)、自动添加(进行中、自动添加的)、已结束(折叠，写结束原因)
- 每条追踪第二行只写一句「最近一次结果 · 关联」,不写频率和截止
- 每行「···」菜单：修改(带这条追踪进对话)、停止追踪(自动添加的叫「移除」),停止和移除 5 秒内可撤销
- 待办详情加只读的「正在追踪」和折叠的「追踪记录」;目标详情只显示「正在追踪 · N 项」;管理只在追踪页

## 2. 范围

做:

- `src/pa/watch-view.ts`(新):纯函数，分组、最近一次结果那句话、结束原因文案、追踪记录列表
- `src/server/pages/watches.ts`:按第 3.3 节重写
- `src/server/pages/todos.ts`:待办详情加「正在追踪」块
- `src/server/pages/goals.ts`:`renderGoalWatches` 按第 3.6 节实现
- `src/server/handler.ts`:GET /watches 读数据;新增 POST /watches/:id/stop
- `src/pa/worker.ts`:处理 `watch_stop`(和 P-18 的 `watch_remove` 共用一段代码)
- `src/server/copy.ts`:新文案

不做(明确写出):

- 追踪执行、写 Run、确认后马上查(P-21)
- 待确认卡(P-11);资料与「已写入面试速览」这类记录尾注(P-12)
- 修改追踪的弹窗(修改走对话);分页

## 3. 接口与数据结构

### 3.1 最近一次结果(`latestLine(runs, now)`)

取这条追踪 `createdAt` 最晚的一条 Run:

| 情况 | 文字 |
| --- | --- |
| 没有 Run | 还没查过 |
| status = failed | {日}：这次没查成，晚点我再去翻翻。 |
| outcome = no_change | {日}：翻了一圈，暂时没有新消息。 |
| 其他 | {日}：{body 去掉 `[sN]` 标记后的前 40 字} |

{日} 按 Run.createdAt 的本地日期：今天、昨天，否则「M月D日」。

### 3.2 结束原因(`endReasonText(endReason)`)

| endReason | 文字 |
| --- | --- |
| todo_done | 随待办完成结束 |
| todo_deleted | 随待办删除结束 |
| goal_ended | 随目标结束 |
| expired | 到期结束 |
| stopped | 你停止了 |
| removed | 你移除了 |

### 3.3 追踪页(GET /watches)

- 标题「追踪」+ 小问号(沿用 `COPY.watchesHint`)
- 「你添加的」:你的 active 追踪中 source ≠ auto 的;「自动添加」:source = auto 的;都按 createdAt 新的在上。某组为空就不显示这一组
- 每行：第一行 query;自动添加的后面加标签「原因：reason」。第二行 = `latestLine`,有关联时接「 · 」+ 链接(todoId → /todos/编号，文字是待办标题;goalId → /goals/编号，文字是目标标题;关联对象不存在或已删除就不加链接)
- 每行一个「···」菜单(沿用 P-05 待办菜单的 `details.menu` 写法):
  - 「修改」:链接 `/chat?ctx=watch:编号`
  - source ≠ auto:「停止追踪」(POST /watches/编号/stop);source = auto:「移除」(POST /watches/编号/remove,P-18 已有)
- 「已结束 · N」:折叠，N 为你已结束追踪的条数;每行「query · 结束原因」,按 endedAt 新的在上
- 你一条追踪都没有时，只显示「还没有在追踪的事。」(沿用 `COPY.watchesEmpty`)

### 3.4 停止追踪

- `POST /watches/:id/stop`(nonce、CSRF 同 P-04)→ 事件 `watch_stop {watchId, undoId}`(schema 已有),跳回 ret 并带撤销提示，写法同 P-18 的 remove
- 工作循环：你的 active 追踪 → `status: ended, endReason: "stopped", endedAt: now`,留撤销快照，提示文字「已停止「query」」;已结束或不存在 → 事件标为完成、不改数据
- 停止和移除除了 endReason 和提示文字，其余完全一样;两者用同一个函数

### 3.5 待办详情的「正在追踪」

- 这件待办有 active 追踪，或者它的追踪(todoId = 这件待办，不论状态)有 Run 时才显示这一块
- 标题「正在追踪」,右侧链接「在追踪中管理 →」指向 /watches
- 每条 active 追踪一行：query,自动添加的后面加标签「自动添加」;第二行 `latestLine`(不加关联链接)
- 折叠「追踪记录」:这些追踪的全部 Run,按 createdAt 新的在上，最多 30 条。每条：
  - 第一行「M月D日 HH:MM · {query 前 20 字}」+ 标签:relevant「相关」、weak「可能有关」、no_change「无更新」、failed「没查成」
  - 第二行:failed 写「这次没查成，晚点我再去翻翻。」;no_change 不写;其他写 body 原文
  - 有来源时第三行：每个来源「sN · 标题」,标题链接到 url(只接受 http、https;新窗口打开，带 rel="noopener noreferrer")
- 没有 Lumi 参与的待办(没有追踪、没有 Run)页面不变

### 3.6 目标详情的「正在追踪」

- `renderGoalWatches`:你的 active 追踪中 goalId = 这个目标的有 N 条(不论来源),N ≥ 1 时显示「正在追踪 · N 项」+ 链接「在追踪中管理 →」;N = 0 不显示

### 3.7 文案

新增文案全部写死在 `src/server/copy.ts`:你添加的、自动添加、原因：、已结束 · N、修改、停止追踪、移除、已停止「…」、还没查过、今天、昨天、正在追踪、在追踪中管理 →、追踪记录、相关、可能有关、无更新、没查成，以及第 3.1、3.2 节两张表里的句子。

## 4. 验收标准

每条都必须可测试，编号唯一，测试名以编号开头。

**纯函数**

- AC-1:`latestLine` 按第 3.1 节表格的四种情况生成文字;取的是 createdAt 最晚的一条;body 里的 `[s1]`、`[s2]` 被去掉，超过 40 字截断
- AC-2:{日} 对今天、昨天、更早三种日期分别写「今天」「昨天」「12月10日」(用注入的 now)
- AC-3:`endReasonText` 对六种 endReason 输出第 3.2 节的文字

**追踪页**

- AC-4:有 explicit、with_todo、with_goal、auto 各一条 active 追踪时，前三条在「你添加的」,auto 那条在「自动添加」且带「原因：reason」
- AC-5:with_todo 追踪那行有指向 /todos/编号 的链接、文字是待办标题;待办已删除时没有这个链接
- AC-6:每行菜单有指向 `/chat?ctx=watch:编号` 的「修改」;非自动添加的有提交到 /watches/编号/stop 的「停止追踪」,自动添加的有提交到 /watches/编号/remove 的「移除」
- AC-7:有 2 条已结束追踪时显示「已结束 · 2」,每行写对应的结束原因;没有进行中的追踪时，「你添加的」「自动添加」两组都不显示
- AC-8:你一条追踪都没有时显示「还没有在追踪的事。」;别人的追踪不显示
- AC-9:query、reason、待办标题里的 `<script>` 等字符被转义;页面不加脚本

**停止**

- AC-10:POST /watches/<active 追踪>/stop → 追踪 ended、endReason = stopped;303 跳回带撤销提示「已停止「query」」;5 秒内撤销后追踪恢复 active
- AC-11:停止已结束或不存在的追踪：数据不变;缺 nonce 返回 400,CSRF 不对返回 403
- AC-12:P-18 的移除行为不变(P-18 AC-18、AC-19 原样通过)

**详情页**

- AC-13:待办有 1 条 active 追踪、3 条 Run(relevant、no_change、failed)时，详情页有「正在追踪」「在追踪中管理 →」;追踪记录按时间新的在上，三条的标签分别是「相关」「无更新」「没查成」,relevant 那条显示 body 和来源链接
- AC-14:来源 url 不是 http、https 的不生成链接
- AC-15:追踪记录超过 30 条时只显示最新 30 条
- AC-16:没有追踪也没有 Run 的待办，详情页不出现「正在追踪」
- AC-17:目标有 2 条 active 追踪时，目标详情显示「正在追踪 · 2 项」和「在追踪中管理 →」;没有时不显示

**文案**

- AC-18:copy.ts 新增文案通过 P-04 的扫描测试(全角标点、无「稍等」等词)

## 5. 测试要求

- 单元测试：新增 `tests/pa/watch-view.test.ts`、`tests/server/watches-page.test.ts`、`tests/pa/worker-watch-stop.test.ts`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试：断言 /watches 页面固定只有「还没有在追踪的事」的断言(改为：没有追踪时才显示);`renderGoalWatches()` 无参数调用的断言;其余已有测试不改
- 评测集：不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 新增 `src/pa/watch-view.ts`
- 修改 `src/pa/index.ts`、`src/pa/worker.ts`(只加 watch_stop,与 watch_remove 共用函数)、`src/server/handler.ts`、`src/server/pages/watches.ts`、`src/server/pages/todos.ts`、`src/server/pages/goals.ts`、`src/server/copy.ts`
- 第 5 节列出的新测试与授权修改的已有测试

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/schemas/**`、`src/assistant/**`、`src/agent/**`、`src/model/**`、`src/tools/**`、`src/pa/timers.ts`、`src/pa/chat.ts`、`src/cli/**`、`src/server/pages/` 下除 watches.ts、todos.ts、goals.ts 以外的文件、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 信任：停止、移除都有撤销;管理只在追踪页，详情页只读
- 安全：所有文字转义;来源链接只接受 http、https;页面不加脚本
- 样式用最朴素的默认样式，不照原型的 CSS

## 8. 发布、回滚与线上核实判据

合并后用户本机核实(先有 P-18 里建的「OpenAI 发布会日期」追踪):

1. `git pull`,`pnpm lumi serve`,打开 http://127.0.0.1:4173/watches
2. 预期：「你添加的」里有「OpenAI 发布会日期」,第二行「还没查过」
3. 点这一行的「···」→「停止追踪」:预期底部出现「已停止「OpenAI 发布会日期」」和「撤销」;点「撤销」后这条回到「你添加的」
4. 打开挂着追踪的待办详情(比如 Northwind 面试):预期有「正在追踪」块和「在追踪中管理 →」

回滚:revert 本 PR;没有新增数据。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内(源码粗估 400 行),仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无。
