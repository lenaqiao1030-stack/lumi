# P-06 目标(不含 AI):看板目标、目标详情、编辑、达成与结束

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 4 节 N1(UC-01 的非对话部分);技术文档 v4 第 5.1 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-05
- 推荐模型:grok-4.7

## 1. 背景与目标

目标是你这一阶段想达成的结果(如「拿到 AI 产品经理 offer」),下面挂你要做的待办、Lumi 整理的资料和正在追踪的事。目标只由你在对话里确认创建(P-09)。本 spec 做创建之后的非 AI 部分:看板上的目标行、目标详情页、编辑目标与「Lumi 了解的情况」、标记达成、结束目标、改期限。

产品规则(PRD 已定):

- 不设同时进行的目标数量上限
- 目标结束(达成或放弃)后,随目标的追踪停止,挂在下面的待办保留
- 「Lumi 了解的情况」只来自你说过并确认过的话;你可以在编辑弹窗里直接改
- 不做进度百分比、目标拆解、目标周报

## 2. 范围

做:

- `src/pa/goals.ts`(纯函数)
- 工作循环处理 `goal_edit`、`goal_achieve`、`goal_abandon`、`date_change`(target 为 goal)
- 看板「目标」区块;目标详情页 `/goals/:id`;弹窗 K(菜单)、L、P、O;T 复用 P-05
- 演示数据补一个已结束的目标

不做(明确写出):

- 新建目标、对话里的进展确认(P-09);目标到期待确认卡 N(P-11)
- 目标详情里「资料」「正在追踪」两块的内容(P-10、P-12);本 spec 只留位置
- 撤销达成或结束(PRD 没有这条;结束目标要先在弹窗 P 里确认,标记达成直接生效)

## 3. 接口与数据结构

### 3.1 纯函数 `src/pa/goals.ts`

```ts
createGoal(file, input: { userId; title; deadline; context: { label; text; sourceMessageId }[]; sourceMessageId }, now, random?) → { file, goal }
editGoal(file, goalId, fields: { title?; deadline?; context? }, now) → file
achieveGoal(file, goalId, now) → file      // active → achieved,写 endedAt
abandonGoal(file, goalId, now) → file      // active → abandoned,写 endedAt
setGoalDeadline(file, goalId, date, now) → file
goalStats(goal, todos, materials, today) → { days: number; doneTodos: number; materials: number }
parseContextLines(text: string) → { ok: true; items: { label; text }[] } | { ok: false; line: number; reason: string }
```

- 不存在或不是 active 的目标调用 edit / achieve / abandon / setDeadline 时抛 `GoalTransitionError`
- `editGoal` 改 context 时:label 和 text 都和原来某条相同的条目保留原 id、sourceMessageId、updatedAt;其余算新条目,id 新生成,sourceMessageId 为 null,updatedAt 为 now
- `goalStats`:days = 从 createdAt 到 endedAt(没有时到 today)的天数,至少 1;doneTodos = goalId 为它、status done 的待办数;materials = goalId 为它、或挂在它的待办上的资料数
- `parseContextLines`:按行拆,空行跳过;每行用第一个全角「：」或半角「:」分成 label 和 text;没有冒号的行 label 记为「情况」;label 超过 6 字、text 为空或超过 60 字、超过 20 行时返回 ok false(line 从 1 开始)

### 3.2 工作循环

| 事件 | 处理 |
| --- | --- |
| `goal_edit` | `editGoal` |
| `goal_achieve` | `achieveGoal`;source 为 with_goal 且 goalId 为它的 active 追踪全部结束(goal_ended);它的 goal_due 建议中 queued / shown 的改为 resolved / achieved |
| `goal_abandon` | `abandonGoal`;追踪同上;goal_due 建议改为 resolved / ended |
| `date_change`(target goal) | `setGoalDeadline`(time 忽略);它的 goal_due 建议改为 resolved / changed |

挂在目标下的待办都不动。

### 3.3 页面

**看板「目标」区块**(填 P-04 的占位,放在待办区块上面):

- 没有任何目标时整块不显示
- 每个 active 目标一行,整行是一个链接到 `/goals/:id`:灰字「目标」、标题、期限(`12月31日前`;没有期限不显示)、行末「›」;按 createdAt 排
- 有已结束的目标时,下面一个折叠块 `<details><summary>已结束的目标 · N</summary>`,每条「标题」+ 灰字「<M月D日> 达成」或「<M月D日> 结束」,也链到详情页

**目标详情 `/goals/:id`**(不存在 404):

- `<title>`「<标题> · 目标」;顶部「← 看板」
- 标题;一行灰字:active 时为期限(`12月31日前`,没有期限则省略这一行);已达成为「<M月D日> 达成」;已放弃为「<M月D日> 结束」
- active 时标题右侧菜单 K:「编辑」(`?dialog=edit:<id>`)、「标记达成」(菜单里的表单按钮,点了直接 `POST /goals/:id/achieve`,不再确认)、「结束目标」(`?dialog=end:<id>`,红字放最后);已结束的目标没有菜单
- 「Lumi 了解的情况」+ 小问号「Lumi 对这个目标知道的背景，只来自你说过并确认过的话。」+ 右侧链接「编辑」(打开 L;已结束的目标没有);每条一行:灰字 label + text;没有条目时一行灰字「还没有。」
- 「待办」:挂在这个目标下的 open 待办,行样式与看板相同(复用 P-05 的行渲染,菜单与按钮相同,ret 为本页);下面折叠块「已完成 · N」列出这个目标下所有 done 的待办(只有标题,不写日期);一条都没有时这一块不显示
- 「资料」「正在追踪」两块由 P-12、P-10 加,本 spec 在待办块后面留两个返回空字符串的占位函数
- 气泡上下文:第一行「关于这个目标，」,ctx `goal:<id>`

**弹窗**:

| 弹窗 | 地址 | 内容 |
| --- | --- | --- |
| L 编辑目标 | `?dialog=edit:<id>` | 标题「编辑目标」;字段「目标」(`maxlength=40`,required)、「期限（选填）」(`type=date`)、「Lumi 了解的情况（一行一条）」(多行文本,预填每条「label：text」);按钮「保存」「取消」;`POST /goals/:id/edit` |
| P 结束目标确认 | `?dialog=end:<id>` | 标题「结束这个目标？」;说明「「<标题>」会移到「已结束的目标」。随它的 N 项追踪会停止，挂在下面的 M 件待办保留。」(N 为 0 时去掉「随它的…停止，」;M 为 0 时去掉「挂在下面的…保留」并以句号结尾);按钮「结束目标」(危险)「取消」;`POST /goals/:id/abandon` |
| O 目标达成 | 达成后跳回 `/goals/:id?dialog=achieved:<id>` | 标题「目标达成」;目标标题;三个数各一列:「<days> 天」/「用时」、「<doneTodos> 件」/「完成的待办」、「<materials> 份」/「Lumi 准备的资料」;按钮「设新目标」(链接 `/chat`)「关闭」(链接本页) |
| T 改日期 | `?dialog=date:<id>` | 复用 P-05 的 T:标题「改日期 · <标题>」,只有「日期」一个字段;`POST /goals/:id/date` |

**校验**:L 与 T 在处理函数里先校验,不合格返回 400 并保留弹窗与填写的值,错误写在输入框下:「目标不能为空」「目标最多 40 个字」「第 N 行：<reason>」(reason 为「标签最多 6 个字」「内容不能为空」「内容最多 60 个字」「最多 20 条」)、「日期不对」。

| 路由 | 事件 | 跳回 |
| --- | --- | --- |
| `POST /goals/:id/edit` | goal_edit | `/goals/:id` |
| `POST /goals/:id/achieve` | goal_achieve | `/goals/:id?dialog=achieved:<id>` |
| `POST /goals/:id/abandon` | goal_abandon | `/goals/:id` |
| `POST /goals/:id/date` | date_change | ret |

### 3.4 演示数据

`demo/p05-data/goals.json` 增加一个已达成的目标「完成 AI 产品经理作品集」(endedAt 2026-12-08),并为 active 目标加两条 context:「方向：AI 产品经理，偏企业代理和模型平台」「城市：上海、杭州，或远程」。允许修改 P-05 新增的这个文件。

## 4. 验收标准

- AC-1:`goalStats` 对 createdAt 12-01、endedAt 12-23 的目标得 days 22(同一天创建和达成得 1);doneTodos 只数 done 的;materials 包括挂在它的待办上的资料
- AC-2:`parseContextLines("方向：A\n\n城市:B\n随便写")` 得三条,label 依次为「方向」「城市」「情况」;7 字 label、61 字内容、21 行各返回对应的 line 与 reason
- AC-3:`editGoal` 保存未改的 context 条目时 id 与 updatedAt 不变,新改的条目 id 是新的
- AC-4:没有目标时看板没有目标区块;有 1 个 active 和 1 个达成的目标时,显示一行「目标 · 标题 · 12月31日前 ›」与「已结束的目标 · 1」,折叠块里写「12月8日 达成」
- AC-5:目标详情:active 目标有菜单 K 三项且「结束目标」在最后,「标记达成」是直接提交的表单按钮(没有确认弹窗);已结束目标没有菜单、没有「编辑」链接,灰字写「<日期> 达成」
- AC-6:目标详情的待办块只列这个目标下的 open 待办,「已完成 · N」数对;没有任何待办时不显示这一块
- AC-7:`goal_achieve` 后目标 achieved,随目标的 active 追踪变 ended / goal_ended,挂在下面的待办不变;跳回地址带 `?dialog=achieved:`,O 弹窗三个数正确
- AC-8:`goal_abandon` 后目标 abandoned;P 弹窗说明在 N、M 为 0 与非 0 时文字正确
- AC-9:对已结束的目标发 goal_edit、goal_achieve、date_change 时事件 failed,数据不变
- AC-10:L 提交空目标或不合法的情况行返回 400,错误写在对应输入框下,收件箱没有新事件
- AC-11:`date_change`(goal)改 deadline,它 shown 的 goal_due 建议变 resolved / changed
- AC-12:目标标题与情况里的 `<script>` 在看板、详情、弹窗里被转义;新 POST 受 Host、Origin、csrf 检查与 nonce 去重
- AC-13:演示数据通过 schema 校验

## 5. 测试要求

- 单元测试(禁止真实模型、网络与真实端口):`tests/pa/goals.test.ts`、`tests/pa/worker.test.ts`(只加测试)、`tests/server/**`(只加测试)
- 测试名以 AC 编号开头;已有测试不得修改或删除

## 6. 涉及文件与依赖

允许新增或修改的文件:`src/pa/goals.ts`(新增)、`src/pa/index.ts`(只加导出)、`src/pa/worker.ts`、`src/server/**`、`demo/p05-data/goals.json`、第 5 节的测试文件

允许新增的依赖:无

明确禁止修改的文件:`src/schemas/`、`src/store/`、`src/pa/` 中其他已有文件、`src/page/`、`src/daily/`、`src/agent/`、`src/tools/`、`src/model/`、`src/eval/`、`evals/`、`.github/`、`.cursor/`、`specs/`、`AGENTS.md`、`docs/`、任何 `.env*`

## 7. 非功能要求

- 约 350 行(测试另计)

## 8. 发布、回滚与线上核实判据

- 发布:合并后在终端执行 `cp demo/p05-data/goals.json data/`,再 `pnpm lumi serve`,打开 `http://127.0.0.1:4173`:看板最上面是目标行;点进去看到「Lumi 了解的情况」两条和三件待办;菜单里点「标记达成」,出现「目标达成」弹窗
- 核实:Claude 在自己的环境里拉 PR 分支,用演示数据截图检查
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围
- 回执完整

## 10. 开放问题

- 无(12-10 项目负责人定:「标记达成」不加确认弹窗,点了直接达成并弹 O)
