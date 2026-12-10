# P-05 待办(不含 AI):看板待办区块、待办详情、编辑、删除与撤销

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 4 节 N2(UC-02、UC-03 的非提醒部分);技术文档 v4 第 5.2、5.6 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-04
- 推荐模型:grok-4.7

## 1. 背景与目标

待办是你要做的事,只由你添加(添加入口在对话里,P-09 做)。本 spec 做待办添加之后的一切非 AI 操作:在看板上看、勾选完成、拖不了就用菜单上移下移、编辑、删除,以及完成和删除后 5 秒内可以撤销。

产品规则(PRD 已定):

- 列表按你定的顺序排,新加的排最后,Lumi 不自动重排
- 每行只有标题和**一个**时间标签;没有时间就不显示
- 重复待办(如每小时起来活动)在行上只显示今天的进度 N/M,不能在行上勾选,「完成这次」在顶部提醒条上(P-07)
- 完成或删除待办时,挂在它上面的追踪一起结束;删除时它的资料一起删除
- 删除要在确认弹窗里点一次;完成不用确认;两者都能在 5 秒内撤销

本 spec 合并后还不能从界面新建待办,验收用第 8 节的演示数据。

## 2. 范围

做:

- `src/pa/todos.ts`、`src/pa/repeat.ts`、`src/pa/undo.ts`(纯函数与内存撤销登记表)
- 工作循环处理 `todo_done`、`todo_undo`、`todo_edit`、`todo_reorder`、`todo_delete`、`date_change`(只处理 target 为 todo 的)、`undo`
- 看板「待办」区块;待办详情页 `/todos/:id` 的标题区;弹窗 A、A2、A3(菜单)、B、C、D、T;底部提示条 E
- 演示数据 `demo/p05-data/`

不做(明确写出):

- 新建待办(P-09);目标的增改与页面(P-06);提醒到点、顶部提醒条、「完成这次」(P-07)
- 待办详情的「资料」「正在追踪」「追踪记录」三块(P-10、P-12);建议卡片(P-11)
- 拖动排序(没有脚本,用菜单上移下移代替)

## 3. 接口与数据结构

### 3.1 纯函数 `src/pa/todos.ts`

```ts
createTodo(file, input: { userId; title; kind; date; time; remind; repeat; goalId; sourceMessageId }, now, random?) → { file, todo }
completeTodo(file, todoId, now) → file          // open → done,写 doneAt、lastTouchedAt
undoDone(file, todoId, now) → file              // done → open,doneAt 置 null;order 不变
editTodo(file, todoId, fields, now) → file      // 改字段,写 lastTouchedAt;改完重新过 todoSchema
moveTodo(file, todoId, toIndex, now) → file     // 在 open 的待办里移动到第 toIndex 位,重排这些待办的 order 为 0..n-1
deleteTodo(file, todoId, now) → file            // open 或 done → deleted,写 deletedAt
setTodoDate(file, todoId, date, time, now) → file
timeLabel(todo, today: string, nowTime: string) → { text: string; tone: "soon" | "overdue" | "plain" } | null
```

- `createTodo`:order = 现有未删除待办的最大 order + 1(没有时为 0);status open;trimAsked false;lastTouchedAt = createdAt = now
- 各函数遇到不存在的编号或不允许的状态时抛 `TodoTransitionError`(工作循环把事件标 failed,错误写中文原因)
- **时间标签**(kind 为 once 且 date 非 null;today 与时间按演示时钟的本地时间):
  - date < today:`已过期 N 天`(N = 相差天数),tone overdue
  - date = today:`今天 HH:MM` 或 `今天`,tone soon
  - date = today + 1:`明天 HH:MM` 或 `明天`,tone soon
  - today + 2 到 today + 6:`周X HH:MM` 或 `周X`,tone plain
  - 更远:`M月D日`(不带时间),tone plain
  - date 为 null 或 kind 为 repeat:返回 null

### 3.2 重复待办 `src/pa/repeat.ts`

- `repeatSlots(repeat, date) → string[]`:date 不在 days 里(weekdays = 周一到周五,weekends = 周六周日)返回空数组;否则从 from 开始每 everyMinutes 一个时点,**小于** to 的都算(例:60 分钟、09:00–18:00 → 09:00…17:00 共 9 个)
- `repeatToday(todo, today) → { done: number; planned: number; state: "active" | "achieved" | "off" }`:done 取 repeatLog(日期不是今天时为 0);planned = 今天时点数;planned 为 0 是 off,done ≥ planned 是 achieved
- `nextRepeatStart(repeat, today) → { date; time }`:今天之后第一个有时点的日子和它的第一个时点(off 时显示用)
- `repeatSummary(repeat) → string`:`每 1 小时 · 09:00–18:00 · 工作日`(间隔写「每 30 分钟」「每 1 小时」「每 2 小时」;哪几天写「工作日」「每天」「周末」)

### 3.3 撤销 `src/pa/undo.ts`

```ts
interface UndoEntry { id: string; text: string; expiresAt: number; restore: RestoreItem[] }
type RestoreItem = { store: "todos" | "watches" | "materials" | "suggestions" | "goals" | "memory"; before: unknown | null; id: string };
createUndoRegistry(): {
  record(entry: UndoEntry): void;           // 同编号覆盖
  isActive(id, nowMs): { text: string } | null;
  take(id, nowMs): UndoEntry | null;        // 取出并删除;过期返回 null
}
```

- 登记表只在内存里,服务重启后清空
- 恢复时按 RestoreItem 逐个对象替换回改动前的样子(before 为 null 表示改动前不存在,恢复时删掉);不整份覆盖文件
- 有效期 = `rules.undo.seconds` 秒,按演示时钟计

### 3.4 工作循环

| 事件 | 处理 |
| --- | --- |
| `todo_done` | `completeTodo`;这条待办 active 的追踪全部结束(endReason todo_done);登记撤销「已完成「<标题>」」(恢复待办与这些追踪) |
| `todo_undo` | `undoDone`(不恢复已结束的追踪;要恢复请用 5 秒撤销) |
| `todo_edit` | `editTodo`;只允许 3.5 节弹窗里有的字段;goalId 必须是 active 目标或 null |
| `todo_reorder` | `moveTodo` |
| `todo_delete` | `deleteTodo`;active 追踪结束(todo_deleted);它的资料删除;它的建议中 queued / shown 的改为 expired;登记撤销「已删除「<标题>」」(恢复以上全部) |
| `date_change`(target todo) | `setTodoDate`;它的 time_change、overdue、trim 建议中 queued / shown 的改为 resolved,resolution changed |
| `undo` | `take` 到就恢复;过期或不存在时标 done,不做事 |

处理函数生成 undoId(P-03 的 `newId("u")`)放进 todo_done、todo_delete 的 payload,跳回时带 `?undo=<编号>`。

### 3.5 页面

**看板「待办」区块**(填 P-04 的占位):

- 标题「待办」
- open 的待办按 order 排;每行:
  - 一次性待办:一个完成按钮(表单 `POST /todos/:id/done`,`aria-label="标记完成「<标题>」"`)、标题(链接 `/todos/:id`)、Lumi 光点(这条待办有 active 追踪或有资料时显示;`<span class="lumi-dot" title="Lumi 在帮这件事" aria-label="Lumi 在帮这件事"></span>`)、时间标签(按 tone 用 `label-soon`、`label-overdue`、`label-plain` 类名)、菜单 A
  - 重复待办:进度 `N/M`、标题(链接)、光点规则同上;achieved 时标题后灰字「今天已达成」;off 时进度为 `0/M`(M 取下一个提醒日的时点数)、灰字「今天不提醒 · <周X HH:MM> 开始」;没有完成按钮;菜单 A2
- 菜单 A / A2:「编辑」(链接 `?dialog=edit:<id>`,A2 打开 C)、「上移」「下移」(表单 `POST /todos/:id/reorder`,第一条没有上移、最后一条没有下移)、「删除」(链接 `?dialog=delete:<id>`,红字放最后)
- 列表末尾链接「+ 添加待办」(`/chat`)
- 今天完成的(doneAt 是今天)放在折叠块 `<details><summary>今天已完成 · N</summary>`,每条一个已勾选的按钮(表单 `POST /todos/:id/undo-done`,`aria-label="取消完成「<标题>」"`)与标题;更早完成的不显示
- 没有 open 的待办时,标题下一行「还没有待办。」,然后「+ 添加待办」

**待办详情 `/todos/:id`**(status 为 deleted 或不存在时 404):

- `<title>`「<标题> · 详情」;顶部「← 看板」
- 标题,右侧菜单 A3「编辑」「删除」
- 一行灰字元信息:一次性 = 完整时间(`12月16日 周三 10:00`,没有时间时只到日期,没有日期时省略)+ 目标链接(`· <目标标题>`,链到 `/goals/:id`;没有目标时省略);重复 = `repeatSummary` + 目标链接;done 的待办在最前面加「已完成 ·」
- 气泡带上下文:`关于「<标题>」，`,ctx `todo:<id>`
- 本 spec 之后的区块(资料、正在追踪、追踪记录)由后续 spec 加在标题区下面

**弹窗**(都用 P-04 的 `dialog()`;字段名写在输入框上方;按钮第一个是主按钮):

| 弹窗 | 地址 | 内容 |
| --- | --- | --- |
| B 编辑待办 | `?dialog=edit:<id>`(一次性) | 标题「编辑待办」;字段「标题」(`maxlength=60`,required)、「日期」(`type=date`)、「时间（选填）」(`type=time`)、「提醒」四选一「当天 08:00」「提前 1 小时」「前一天 20:00」「不提醒」、「目标」单选(每个 active 目标一项 + 「不关联目标」);按钮「保存」「取消」;`POST /todos/:id/edit` |
| C 编辑重复待办 | `?dialog=edit:<id>`(重复) | 标题「编辑重复待办」;「标题」、「间隔」三选一「每 30 分钟」「每 1 小时」「每 2 小时」、「从」「到」(`type=time`)、「哪几天」三选一「工作日」「每天」「周末」、一行灰字「每天提醒 N 次，做满 N 次即今天已达成。」(按当前保存的值算;哪几天为周末时 N 取周六的时点数)、「目标」;按钮「保存」「取消」 |
| D 删除确认 | `?dialog=delete:<id>` | 标题「删除「<标题>」？」;说明一行按情况:有追踪也有资料「这件事的 N 项追踪会一起停止，<资料标题，多份时写「N 份资料」>也会删除。」;只有追踪「这件事的 N 项追踪会一起停止。」;只有资料「<资料标题>也会删除。」;都没有则不显示说明;按钮「删除」(危险)「取消」;`POST /todos/:id/delete` |
| T 改日期 | `?dialog=date:<id>`,可带 `&d=YYYY-MM-DD&t=HH:MM` 预填 | 标题「改日期 · <标题>」;「日期」(required)、「时间（选填）」;预填 d / t,没有就填待办现在的值;按钮「确定」「取消」;`POST /todos/:id/date` |
| E 提示条 | `?undo=<编号>` | 文字为登记时的 text;「撤销」 |

**校验**:B、C、T 提交时在处理函数里先校验,不合格不入队,返回 400 并重新显示同一个弹窗,保留填写的值,错误写在对应输入框下面:标题为空「标题不能为空」;标题超过 60 字「标题最多 60 个字」;有时间没日期「填了时间就要填日期」;「从」不早于「到」「结束时间要晚于开始时间」;日期格式不对「日期不对」。

| 路由 | 事件 |
| --- | --- |
| `POST /todos/:id/done` | todo_done(带 undoId) |
| `POST /todos/:id/undo-done` | todo_undo |
| `POST /todos/:id/edit` | todo_edit |
| `POST /todos/:id/reorder`(字段 dir = up / down) | todo_reorder(处理函数按当前顺序换算 toIndex) |
| `POST /todos/:id/delete` | todo_delete(带 undoId) |
| `POST /todos/:id/date` | date_change |
| `POST /undo/:id` | undo |

各 POST 都跳回 `ret`(看板上的表单 ret 为 `/`,详情页上的为 `/todos/:id`;删除后从详情页跳 `/`),完成和删除跳回时带 `?undo=`。

### 3.6 演示数据 `demo/p05-data/`

`goals.json`(1 个 active 目标「拿到 AI 产品经理 offer」,期限 2026-12-31)和 `todos.json`(5 条:「Northwind 面试」2026-12-16 10:00 挂目标、「修改简历第二版」2026-12-15 无时间挂目标、「提交面试作品集」2026-12-16 09:00 挂目标、「起来活动、喝水」重复每 1 小时 09:00–18:00 工作日、「整理 RAG 论文笔记」无日期)。userId 为 `me`。两份文件都必须能通过 P-03 的 schema(测试检查)。

## 4. 验收标准

- AC-1:`timeLabel` 在今天为 2026-12-14(周一)时:12-14 10:00 →「今天 10:00」soon;12-15 无时间 →「明天」soon;12-16 09:00 →「周三 09:00」plain;12-28 →「12月28日」plain;12-12 →「已过期 2 天」overdue;无日期或重复 → null
- AC-2:`repeatSlots` 60 分钟 09:00–18:00 工作日在周一得 9 个时点,在周六得 0 个;30 分钟 09:00–10:00 得 09:00、09:30
- AC-3:`repeatToday` 的 active / achieved / off 三种状态;repeatLog 日期不是今天时 done 为 0;off 时看板显示「今天不提醒 · 周一 09:00 开始」(周六打开)
- AC-4:`createTodo` 的 order 为最大值 + 1;`moveTodo` 把第 3 条移到第 0 位后 open 待办的 order 为 0..n-1 且顺序正确
- AC-5:看板只列 open 待办并按 order 排;一次性行有完成按钮、标题链接、时间标签;重复行显示 N/M、没有完成按钮;有 active 追踪或资料的待办有光点,没有的没有
- AC-6:菜单 A 第一条没有「上移」、最后一条没有「下移」;「删除」在最后;重复待办的「编辑」打开 C
- AC-7:没有 open 待办时显示「还没有待办。」与「+ 添加待办」;今天完成的待办在「今天已完成 · N」里,昨天完成的不显示
- AC-8:`todo_done` 后待办为 done,挂在它上面的 active 追踪变为 ended / todo_done;5 秒内 `undo` 后待办与追踪都恢复原样;6 秒后 `undo` 不做事
- AC-9:`todo_delete` 后待办为 deleted、追踪 ended / todo_deleted、资料被删、它的 shown 建议变 expired;5 秒内 `undo` 全部恢复
- AC-10:完成与删除的 POST 跳回地址带 `?undo=`,页面显示「已完成「X」」/「已删除「X」」与「撤销」;撤销过期后同一地址不再显示提示条
- AC-11:D 的说明四种情况文字正确(含多份资料写「N 份资料」)
- AC-12:B 提交空标题返回 400,弹窗仍在,输入框下显示「标题不能为空」,其他填写的值保留,收件箱没有新事件;有时间没日期、超长标题同理
- AC-13:C 显示「每天提醒 9 次，做满 9 次即今天已达成。」(60 分钟 09:00–18:00);提交「从」晚于「到」返回 400「结束时间要晚于开始时间」
- AC-14:`todo_edit` 把 goalId 设为已结束的目标时事件 failed;设为 null 成功;编辑后 lastTouchedAt 更新
- AC-15:T 带 `&d=2026-12-15&t=12:00` 时预填这两个值;不带时预填待办现在的值;`date_change` 后该待办的 shown 的 time_change 建议变 resolved / changed
- AC-16:待办详情:元信息「12月16日 周三 10:00 · 拿到 AI 产品经理 offer」,目标名链到目标详情;重复待办显示「每 1 小时 · 09:00–18:00 · 工作日」;deleted 或不存在的编号 404;气泡文字「关于「<标题>」，」
- AC-17:`demo/p05-data/` 的两份文件通过 schema 校验
- AC-18:标题含 `<script>` 的待办在看板、详情、弹窗里都被转义;所有新 POST 都受 P-02 的 Host、Origin、csrf 检查和 P-04 的 nonce 去重

## 5. 测试要求

- 单元测试(禁止真实模型、网络与真实端口):`tests/pa/todos.test.ts`、`tests/pa/repeat.test.ts`、`tests/pa/undo.test.ts`、`tests/pa/worker.test.ts`(只加测试)、`tests/server/**`(只加测试);时间一律用注入的时钟
- 测试名以 AC 编号开头;已有测试不得修改或删除

## 6. 涉及文件与依赖

允许新增或修改的文件:`src/pa/todos.ts`、`src/pa/repeat.ts`、`src/pa/undo.ts`(新增)、`src/pa/index.ts`(只加导出)、`src/pa/worker.ts`、`src/server/**`、`src/cli/serve.ts`(只限把撤销登记表接进来)、`demo/p05-data/**`(新增)、第 5 节的测试文件

允许新增的依赖:无

明确禁止修改的文件:`src/schemas/`、`src/store/`、`src/pa/` 中其他已有文件、`src/page/`、`src/daily/`、`src/agent/`、`src/tools/`、`src/model/`、`src/eval/`、`evals/`、`.github/`、`.cursor/`、`specs/`、`AGENTS.md`、`docs/`、任何 `.env*`

## 7. 非功能要求

- src/pa 里的新文件不引用模型、不发网络请求(边界测试覆盖)
- 约 450 行(测试另计);超过 500 行时把弹窗 C 与重复待办的展示拆到下一份,并在回执里说明

## 8. 发布、回滚与线上核实判据

- 发布:合并后在终端依次执行
  1. `mkdir -p data && cp demo/p05-data/goals.json demo/p05-data/todos.json data/`
  2. `pnpm lumi serve`
  3. 浏览器打开 `http://127.0.0.1:4173`:看到 5 条待办;勾选「修改简历第二版」,底部出现「已完成「修改简历第二版」」和「撤销」;点开「Northwind 面试」看到详情页;在菜单里删除「整理 RAG 论文笔记」,确认弹窗后它消失
- 核实:Claude 在自己的环境里拉 PR 分支,用演示数据逐页截图检查
- 回滚:revert 本 PR;`data/todos.json` 与 `data/goals.json` 可以直接删除

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围
- 回执完整

## 10. 开放问题

- 无
