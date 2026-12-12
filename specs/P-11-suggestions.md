# P-11 Lumi 的建议：时间变化待确认、建议清理与注意力规则

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 5.3 节(A3)、第 6 节(注意力与信任规则),第 7.1 节演示第 6、7 步;技术文档 v4 第 3.2 节(Suggestion)、4.1 节(suggestion_act、date_change)、5.4 节(trim 到点)、5.5 节(注意力规则)、7.3 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-21
- 推荐模型:grok-4.7

## 1. 背景与目标

P-21 合并后，追踪会发现「作品集截止提前到 12月15日 12:00」这类时间变化，但只存在追踪记录里，你看不到，也不能一键改。本 spec 把它变成看板「Lumi 的建议」里的一张待确认卡：点「改日期」打开预填好新时间的改日期弹窗，确定后待办时间就改了;点「保持不变」卡片消失。另加「建议清理」:没定日期、放了很久没动的待办，问你一次要不要改日期、删除或保留。

服务演示第 6 步(看板只交回待确认、建议清理这几种东西，没有「加入待办」型建议)、第 7 步(点「改日期」→「确定」,待办时间已改)。不调模型：卡片上的句子来自 P-21 那次判断写好的追踪记录，或由模板生成。

已定的规则(写 spec 时确认):

- 一期只做两种：待确认 · 时间变更(time_change)、建议清理(trim)。待办过期 M、目标到期 N 以后再说;已备好(ready)随资料在 P-12 做
- 时间变更只针对挂在追踪上的一次性待办;目标的期限变化不出卡，只留在追踪记录里
- 动你的安排都要你点头：卡片只预填，改不改由你点「确定」
- 注意力：待确认每天最多 `decide.dailyMax`(10)张，超出的排到第二天;影响 `decide.urgentHours`(48)小时内安排的不受上限;同一条待办同时只保留一张待确认卡，新的替换旧的;建议清理同一条只问一次，不占每天的名额
- 待办行上不加「待确认」标签(原型 v73 去掉了),卡片只在「Lumi 的建议」里

## 2. 范围

做:

- `src/pa/attention.ts`(新):纯函数。时间变更草稿、名额与排队判断、建议清理候选、下周一的日期、看板上哪些卡可见
- `src/pa/timers.ts`:新增 trim 到点来源(每天一次)
- `src/pa/worker.ts`:check 的 job_done 写完 Run 后生成时间变更卡;trim 到点生成建议清理卡;`suggestion_act` 的 keep、retain;完成待办时收起它的卡
- `src/cli/serve.ts`:扫描器和演示快进加上 trim 到点来源
- `src/server/pages/board.ts`、`src/server/handler.ts`、`src/server/copy.ts`:看板「Lumi 的建议」区块;POST /suggestions/:id/keep、/retain

不做(明确写出):

- 待办过期 M、目标到期 N、已备好、「查看」按钮(以后再说 / P-12)
- 目标的时间变更卡;待办行的「待确认」标签;卡片上的「为什么」展开
- 改日期弹窗本身(P-05 已有 `?dialog=date:待办编号&d=&t=`)

## 3. 接口与数据结构

### 3.1 时间变更卡(time_change)

P-21 的 job_done(check)写完一条 status = ok、timeChange 非空的 Run 后:

1. 这条追踪的 todoId 指向你的 open 一次性待办才继续;否则不出卡
2. timeChange 的日期和时间与待办现在的完全相同 → 不出卡
3. 草稿 `{kind: "time_change", todoId, goalId: null, materialId: null, runId, headline: Run.body 去掉 [sN] 后的前 40 字, proposedDate: timeChange.date, proposedTime: timeChange.time}`
4. 这条待办已有 queued 或 shown 的 time_change 卡 → 旧卡改成 expired
5. 按 3.3 节决定 shown 还是 queued,写入 suggestions.json

### 3.2 建议清理卡(trim)

- 到点：新增 `trimSource`,每天在 `watch.checkAt`(默认 09:00)本地时间产生一次 `{kind: "trim", targetId: null}`;「不补」和演示快进沿用 P-07
- 候选：你的待办中 status = open、kind = once、date 为 null、trimAsked = false、lastTouchedAt 早于「现在 − trim.idleDays 天」的
- 每个候选生成 `{kind: "trim", todoId, runId: null, headline: 待办标题前 40 字, proposedDate: 下周一, proposedTime: null, status: "shown", shownAt: now}`,并把这条待办的 trimAsked 改成 true
- 下周一 = 今天之后的第一个周一(今天是周一就取 7 天后)

### 3.3 注意力规则(`placeDecision(draft, suggestions, todo, now, rules)`)

- 只对待确认类(本 spec 里只有 time_change)生效;trim 一律 shown
- 紧急：待办现在的时间和建议的新时间中较早的那个，距现在不超过 `decide.urgentHours` 小时 → shown(没有时间按当天 00:00 算)
- 否则数「今天已用的名额」= 待确认类中 status = shown 且 shownAt 是今天的条数 + status = queued 且 queuedFor 是今天的条数;小于 `decide.dailyMax` → shown,shownAt = now;否则 → queued,queuedFor = 明天

### 3.4 看板上可见的卡(`visibleSuggestions`)

- 你的建议中：status = shown,或 status = queued 且 queuedFor 不晚于今天;并且它的待办仍是 open
- 排序：time_change 在前，trim 在后;同类按 createdAt 新的在上
- 没有可见的卡时，整个「Lumi 的建议」区块不显示

### 3.5 卡片(按钮与文字写死在 copy.ts)

| 卡 | 第一行 | 第二行 | 第三行 | 按钮 |
| --- | --- | --- | --- | --- |
| 时间变更 | 「待确认 · {待办标题}」 | headline | 「来源：{Run.sources 第一个的 title}」(没有来源就不显示) | 主「改日期」:链接 `/?dialog=date:待办编号&d=proposedDate&t=proposedTime`(没有时间就不带 t);次「保持不变」:POST /suggestions/编号/keep |
| 建议清理 | 「建议清理」 | 待办标题 | 「{N} 天没动」,N = 今天与 lastTouchedAt 相差的整天数 | 主「改日期」:链接 `/?dialog=date:待办编号&d=proposedDate`;次「删除」:链接 `/?dialog=delete:待办编号`(P-05 的删除确认);次「保留」:POST /suggestions/编号/retain |

- 改日期弹窗点「确定」后,P-05 已有的 `resolveDateSuggestions` 把这条待办的 time_change、trim 卡标为 resolved / changed,卡片消失
- 删除待办后,P-05 已有的 `expireSuggestions` 把卡收起

### 3.6 按钮事件

- `POST /suggestions/:id/keep`、`/retain`(nonce、CSRF 同 P-04)→ `suggestion_act {suggestionId, action}`,跳回 ret(默认 /)
- 工作循环：你的 queued 或 shown 建议 → `status: resolved, resolution: kept / retained, resolvedAt: now`;已处理或不存在的 → 事件标为完成、不改数据;keep 只对 time_change、retain 只对 trim 生效，不配对时不改数据
- 其余 action(done、delete、achieve、end、view)本 spec 不处理：事件标为完成、不改数据
- 完成待办(todo_done)时，把这条待办 queued、shown 的建议改成 expired,并放进同一个撤销快照(撤销完成时一起恢复)

## 4. 验收标准

每条都必须可测试，编号唯一，测试名以编号开头。追踪结果用注入的假 `runCheck`。

**时间变更卡**

- AC-1:假 runCheck 返回 relevant + timeChange(和待办现在的时间不同)→ job_done 后 suggestions.json 多 1 条 time_change,todoId、runId、proposedDate、proposedTime 正确,headline 是 body 去掉 [sN] 后的文字
- AC-2:timeChange 和待办现在的时间相同、追踪没挂待办、挂的待办已完成或是重复待办 → 都不出卡
- AC-3:同一条待办再来一次时间变化 → 旧卡变 expired,只有新卡可见
- AC-4:Run 是 no_change、weak 或 failed → 不出卡

**注意力**

- AC-5:今天已有 10 张 shown 的待确认卡时，再来一张不紧急的 → status = queued,queuedFor = 明天;第二天它出现在看板上
- AC-6:同样已满 10 张，再来一张影响 30 小时内安排的 → 直接 shown
- AC-7:`placeDecision` 对 rules.json 里改成 2 的 dailyMax 生效
- AC-8:trim 卡不占名额：今天已有 10 张待确认卡时，建议清理照样 shown

**建议清理**

- AC-9:有一条 9 天没动、没定日期的一次性待办 → trim 到点后生成 1 张 trim 卡,proposedDate 是下周一，待办的 trimAsked 变成 true
- AC-10:有日期的、重复待办、已经问过的(trimAsked = true)、6 天没动的 → 都不生成
- AC-11:下周一：周三取 5 天后，周一取 7 天后，周日取 1 天后
- AC-12:`trimSource` 每天只在 checkAt 产生一次到点;演示快进跨两天产生两次

**看板与按钮**

- AC-13:看板「Lumi 的建议」按 3.5 节显示时间变更卡：第一行「待确认 · 待办标题」、headline、「来源：…」、「改日期」链接带 d 和 t、「保持不变」表单
- AC-14:按 3.5 节显示建议清理卡：「建议清理」、标题、「9 天没动」、「改日期」链接 d 为下周一、「删除」链接到删除确认、「保留」表单
- AC-15:没有可见的卡时，页面上没有「Lumi 的建议」
- AC-16:POST /suggestions/<time_change>/keep → resolved、kept,看板上不再显示;对 trim 卡发 keep 不改数据
- AC-17:POST /suggestions/<trim>/retain → resolved、retained;之后的 trim 到点不再为这条待办出卡
- AC-18:点「改日期」打开的弹窗里日期、时间已预填;确定后待办时间改为新值，卡片消失(resolution = changed)
- AC-19:完成待办 → 它的卡变 expired;5 秒内撤销完成 → 卡恢复
- AC-20:缺 nonce 返回 400,CSRF 不对返回 403;别人的建议不显示、不能处理

**红线与文案**

- AC-21:所有建议的生成路径都不新建 Todo,也不改待办的日期和时间(只有你点「确定」的 date_change 会改)
- AC-22:headline、待办标题、来源标题里的特殊字符被转义;页面不加脚本
- AC-23:copy.ts 新增文案通过 P-04 的扫描测试

## 5. 测试要求

- 单元测试：新增 `tests/pa/attention.test.ts`、`tests/pa/worker-suggestions.test.ts`、`tests/server/suggestions.test.ts`、`tests/pa/timers-trim.test.ts`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试：断言 `renderSuggestions()` 返回空字符串的断言;断言 `timer_due` 的 trim 到点「只标完成、不做事」的断言;断言 `suggestion_act` 暂不支持的断言;断言 serve 扫描器来源列表的断言;其余已有测试不改
- 评测集：不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 新增 `src/pa/attention.ts`
- 修改 `src/pa/timers.ts`、`src/pa/worker.ts`、`src/pa/index.ts`、`src/cli/serve.ts`(只加 trim 到点来源)、`src/server/pages/board.ts`、`src/server/handler.ts`、`src/server/copy.ts`
- 第 5 节列出的新测试与授权修改的已有测试

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/schemas/**`、`src/assistant/**`、`src/agent/**`、`src/model/**`、`src/tools/**`、`src/pa/chat.ts`、`src/pa/check.ts`、`src/pa/todos.ts`、`src/server/pages/` 下除 board.ts 以外的文件、`src/cli/` 下除 serve.ts 以外的文件、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 红线：建议只预填，改安排要你点「确定」(AC-21)
- 注意力：待确认有每天上限，紧急的例外;建议清理同一条只问一次
- 安全：文字全部转义;页面不加脚本;样式用最朴素的默认样式

## 8. 发布、回滚与线上核实判据

合并后用户本机核实:

1. `git pull`,`pnpm lumi serve`,打开 http://127.0.0.1:4173/demo ,点「跳到下一个到点」直到走过一个 09:00
2. 如果有没定日期、7 天以上没动的待办(演示数据里的「整理 RAG 论文笔记」),打开看板：预期「Lumi 的建议」里有「建议清理」卡，写着「N 天没动」
3. 点「保留」:预期卡片消失，之后不再出现
4. 时间变更卡要等 P-21 的追踪真的查到时间变化才会出现;Claude 验收时用假数据实测，你本机不用专门造

回滚:revert 本 PR;suggestions.json 里的卡是合法数据，留着不影响旧版本。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内(源码粗估 450 行),仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无。
