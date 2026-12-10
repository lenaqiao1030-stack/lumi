# P-03 数据模型 v4 与规则配置

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi 技术文档 v4 第 3 节「数据模型」、第 4.1 节「事件」、第 9 节「rules.json」(本 spec 已写全所需信息)
- 依赖的前置 spec:P-02
- 推荐模型:grok-4.7

## 1. 背景与目标

PRD v1 的业务对象是目标、待办、追踪、资料、建议、记忆,P-01 的「任务(task)」模型已经不适用。本 spec 只换数据层:用 zod 定义 v4 的全部对象和事件,删掉 P-01 的任务模块,再加一个读 `data/rules.json` 的函数,让后面每份 spec 的数字都从配置来。不做任何页面和事件处理。

已定的决定:

- 撤销快照只放内存,不进数据模型(技术文档 3.1)
- 「Lumi 了解的情况」存在目标对象里,不单独成文件
- 能由时间推出的状态(已过期、到期、时间标签)不存
- 早报对象 `briefingSchema` 本 spec 不改,P-13 再改

## 2. 范围

做:

- 重写 `src/schemas/pa.ts`:第 3.1–3.4 节的对象、集合文件、事件
- `src/pa/ids.ts`:编号前缀扩充;`nextFactId` 适配新的记忆文件
- 新增 `src/pa/rules.ts`:规则的默认值与宽松解析(第 3.5 节)
- `src/store/index.ts`:只改 `StoreName` 联合类型
- 删除 `src/pa/tasks.ts` 及其测试;`src/pa/index.ts` 去掉相关导出、加新导出
- 让 `src/pa/worker.ts` 在新事件类型下照常处理 `generate_briefing` 与 `job_done`(briefing),行为不变

不做(明确写出):

- 任何事件处理、页面、路由(P-04 起)
- 卡片内容的具体字段(P-09)、长任务结果的具体字段(P-08 起);本 spec 只定外壳
- 改 `src/schemas/report.ts`、`briefingSchema`、`runDaily`

## 3. 接口与数据结构

通用:

- 时间一律 UTC ISO 字符串(沿用 P-01 的 `isoSchema`);日期 `YYYY-MM-DD`(沿用 report.ts 的 `dateSchema`);钟点 `HH:MM`(00:00–23:59)
- 字数按 `Array.from(text).length` 计(沿用 P-01 的 `textOf`)
- 每个对象都有 `id` 与 `userId`(沿用 `userIdSchema`),全部 `z.strictObject`
- 集合文件统一为 `{ version: 1, items: [...] }`(沿用 `collectionOf`)

### 3.1 编号

| 对象 | 规则 | 生成 |
| --- | --- | --- |
| 目标 | `g_` + 12 位 `[a-z0-9]` | `newId("g")` |
| 待办 | `t_` + 12 位 | `newId("t")` |
| 追踪 | `w_` + 12 位 | `newId("w")` |
| 追踪记录 | `r_` + 12 位 | `newId("r")` |
| 资料 | `m_` + 12 位 | `newId("m")` |
| 建议 | `s_` + 12 位 | `newId("s")` |
| 顶部提醒 | `n_` + 12 位 | `newId("n")` |
| 消息 | `c_` + 12 位 | `newId("c")` |
| 长任务 | `j_` + 12 位 | `newId("j")` |
| 目标情况条目 | `k_` + 12 位 | `newId("k")` |
| 撤销 | `u_` + 12 位 | `newId("u")` |
| 事件 | `e_` + 12 位(不变) | `newId("e")` |
| 早报 | 不变 | `newBriefingId` |
| 记忆条目 | `m1`、`m2`…(不变) | `nextFactId` |

`newId` 的前缀参数改为上表的联合类型;资料 `m_` 与记忆 `m1` 的正则互不重叠。

### 3.2 业务对象

**目标 `goalSchema`**:`title` 1–40 字;`deadline` 日期或 null;`status` `active | achieved | abandoned`;`context` 数组(最多 20 条),每条 `{ id: k_, label: 1–6 字, text: 1–60 字, sourceMessageId: c_ 或 null, updatedAt }`;`endedAt` 时间或 null;`sourceMessageId` c_ 或 null;`createdAt`。约束:status 为 active 时 endedAt 必须为 null,否则必须非 null。

**待办 `todoSchema`**:`title` 1–60 字;`kind` `once | repeat`;`date` 日期或 null;`time` 钟点或 null;`remind` `same_day_0800 | hour_before | prev_day_2000 | none`;`repeat` 为 null 或 `{ everyMinutes: 30 | 60 | 120, from: 钟点, to: 钟点, days: weekdays | everyday | weekends }`;`repeatLog` 为 null 或 `{ date, count: ≥0 整数 }`;`goalId` g_ 或 null;`order` 整数;`status` `open | done | deleted`;`doneAt`、`deletedAt` 时间或 null;`lastTouchedAt`;`trimAsked` 布尔;`sourceMessageId` c_ 或 null;`createdAt`。约束:

- kind 为 once:repeat 与 repeatLog 为 null;time 非 null 时 date 必须非 null
- kind 为 repeat:repeat 非 null,date、time 为 null,remind 为 none,`from` < `to`
- status 为 done 时 doneAt 非 null;为 deleted 时 deletedAt 非 null

**追踪 `watchSchema`**:`query` 1–80 字;`source` `with_todo | explicit | with_goal | auto`;`todoId` t_ 或 null;`goalId` g_ 或 null;`reason` 1–30 字或 null;`until` 日期或 null;`nextCheckAt` 时间或 null;`status` `active | ended`;`endReason` `todo_done | todo_deleted | goal_ended | expired | stopped | removed` 或 null;`endedAt` 时间或 null;`createdAt`。约束:todoId 与 goalId 至多一个非 null;source 为 with_todo 时 todoId 非 null,with_goal 时 goalId 非 null;source 为 auto 时 reason 非 null,否则 reason 为 null;status 为 ended 时 endReason 与 endedAt 非 null,active 时两者为 null。

**追踪记录 `runSchema`**:`watchId` w_;`scheduledFor`;`status` `ok | failed`;`outcome` `no_change | weak | relevant` 或 null(failed 时为 null);`timeChange` null 或 `{ date, time: 钟点或 null }`;`body` 1–80 字或 null;`sources` 数组(沿用 report.ts 的 `sourceSchema`);`retryOf` r_ 或 null;`jobId` j_ 或 null;`createdAt`。

**资料 `materialSchema`**:`todoId` t_ 或 null;`goalId` g_ 或 null(恰好一个非 null);`type` `brief | list`;`title` 1–40 字;`content` 按 type 区分:

- brief:`{ type: "brief", recent: { text: 1–60 字, sourceIds: string[], needsDecision: boolean }[](1–6 条), questions: { text: 1–40 字 }[](0–5 条) }`
- list:`{ type: "list", items: { title: 1–60 字, meta: 0–40 字, sourceId: string }[](0–10 条) }`

另有 `sources`(sourceSchema 数组)、`updatedAt`、`createdAt`。约束:content.type 等于 type。

**建议 `suggestionSchema`**:`kind` `time_change | overdue | goal_due | ready | trim`;`todoId` t_ 或 null;`goalId` g_ 或 null;`materialId` m_ 或 null;`runId` r_ 或 null;`headline` 1–40 字;`proposedDate` 日期或 null;`proposedTime` 钟点或 null;`status` `queued | shown | resolved | expired`;`queuedFor` 日期或 null;`resolution` `changed | kept | done | deleted | achieved | ended | viewed | retained` 或 null;`createdAt`;`shownAt`、`resolvedAt` 时间或 null。约束:queued 时 queuedFor 非 null;resolved 时 resolution 与 resolvedAt 非 null。

**顶部提醒 `noticeSchema`**(取代 P-01 的同名对象):`kind` `remind | repeat`;`todoId` t_;`scheduledFor`;`title` 1–60 字;`createdAt`;`dismissedAt` 时间或 null。

**消息 `messageSchema`**:`role` `user | lumi`;`text` 1–500 字;`context` null 或 `{ kind: todo | goal | news | material | watch, id: 1–80 字 }`;`card` null 或 `{ kind: 1–20 字, status: pending | confirmed | declined, data: unknown, resultIds: string[] }`(data 的具体形状由 P-09 定);`jobId` j_ 或 null;`createdAt`。

**长任务 `jobSchema`**:`kind` `chat | check | material | briefing`;`status` `running | done | failed`;`progress` `{ stage: search | write | verify | done | failed, pagesRead: ≥0 整数 }`;`messageId` c_ 或 null;`targetId` 1–80 字或 null(追踪、待办或目标编号);`attempt` 1 或 2;`startedAt`;`endedAt` 时间或 null;`tokens` ≥0 整数。

**记忆文件 `memoryFileSchema`**(取代 P-01 的同名对象):`{ version: 1, nextFactNumber: ≥1 整数, aboutYou: { text: 0–300 字, savedAt: 时间或 null }, items: memoryFact[] }`;`memoryFactSchema` = `{ id: m1…, userId, text: 1–60 字, kind: fact | preference | correction, source: { messageId: c_ 或 null, at }, createdAt, updatedAt }`;items 最多 100 条(schema 上限取 100,运行时上限读规则)。

**设置文件 `settingsFileSchema`**:`{ version: 1, briefing: { domain: "ai", time: 钟点, interests: 0–500 字, relatedFirst: boolean }, onboardedAt: 时间或 null }`;默认值 `defaultSettings()` = time `08:00`、interests 空、relatedFirst true、onboardedAt null。

**不变**:`briefingSchema`、`clockFileSchema`、`clockStateSchema`、`cardRefSchema`。

集合文件:`goalsFileSchema`、`todosFileSchema`、`watchesFileSchema`、`runsFileSchema`、`materialsFileSchema`、`suggestionsFileSchema`、`noticesFileSchema`、`messagesFileSchema`、`jobsFileSchema`、`briefingsFileSchema`、`eventsFileSchema`。所有对象和文件都导出 `type X = z.infer<...>`。

删除:`taskSchema`、`paKindSchema`、`checkOutcomeSchema`(P-01 版)、`tasksFileSchema` 及其类型。

### 3.3 事件

事件外壳不变(`id, userId, dedupeKey, status, createdAt, processedAt, error?, type, payload`)。`eventSchema` 整体替换为下表(P-01 的 delegate_card、delegate_text、confirm、reject、not_interested 删除):

| type | payload |
| --- | --- |
| chat_send | `{ text: 1–500 字, context: 同消息的 context 或 null }` |
| card_confirm | `{ messageId: c_, edits: null 或 { title?, date?, time?, remind?, query?, until? } }`(各字段类型同对象定义,date / time 可为 null) |
| card_decline | `{ messageId: c_ }` |
| todo_done、todo_delete | `{ todoId: t_, undoId: u_ 或 null }` |
| todo_undo | `{ todoId: t_ }` |
| repeat_tick | `{ todoId: t_, noticeId: n_ 或 null }` |
| todo_edit | `{ todoId, fields: { title?, date?, time?, remind?, repeat?, goalId? } }`(fields 至少一个键) |
| todo_reorder | `{ todoId, toIndex: ≥0 整数 }` |
| date_change | `{ target: { kind: "todo", id: t_ } 或 { kind: "goal", id: g_ }, date, time: 钟点或 null }` |
| goal_edit | `{ goalId, fields: { title?, deadline?, context?: { label, text }[] } }`(fields 至少一个键) |
| goal_achieve、goal_abandon | `{ goalId: g_ }` |
| suggestion_act | `{ suggestionId: s_, action: keep | done | delete | achieve | end | view | retain }` |
| watch_stop、watch_remove | `{ watchId: w_, undoId: u_ 或 null }` |
| notice_dismiss | `{ noticeId: n_ }` |
| undo | `{ undoId: u_ }` |
| memory_edit | `{ action: "set_about", text: 0–300 字 }` 或 `{ action: "delete_fact", factId: m1… }` |
| settings_save | `{ briefing: { time, interests, relatedFirst } }` |
| generate_briefing | `{}`(不变) |
| clock | `{ action: plus_day | next_due | reset }`(不变) |
| timer_due | `{ kind: remind | repeat | watch | brief | list | briefing | trim | overdue | goal_due, targetId: 1–80 字或 null, scheduledFor }` |
| job_progress | `{ jobId: j_, stage: search | write | verify, pagesRead: ≥0 整数 }` |
| job_done | `{ job: "briefing", reportId, error? }`(不变)或 `{ job: chat | check | material, jobId: j_, ok: boolean, result: unknown, error: 0–500 字或 null }` |

带 `undoId` 的事件:撤销编号由页面处理函数在入队前生成,这样跳回页面时就能带上 `?undo=`(P-04、P-05)。

新增纯函数 `timerDedupeKey(kind, targetId, scheduledFor): string` = `timer:<kind>:<targetId 或 ->:<scheduledFor>`,P-07 用它保证同一到点只进收件箱一次。

### 3.4 写进 schema 的另外两条

- 目标和待办没有「草稿」状态;只有 card_confirm 事件能创建(由 P-09 实现,本 spec 只在第 10 节记下)
- 看板、详情页不存任何对象;本 spec 不新增任何「视图」文件

### 3.5 规则配置 `src/pa/rules.ts`

```ts
export interface Rules {
  timers: { scanSeconds: number };                 // 30
  watch: { checkAt: string; defaultDays: number; autoMax: number; retryMinutes: number;
           blockedCategories: ("health" | "money" | "relationship" | "work" | "study" | "other")[] };
                                                   // "09:00", 14, 20, 60, ["health","money","relationship"]
  researcher: { maxTurns: number; maxToolCalls: number; maxDurationSec: number; maxTokens: number };
                                                   // 4, 8, 180, 200000
  assistant: { timeoutSec: number; historyMessages: number; slowHintSec: number };  // 30, 20, 10
  writer: { timeoutSec: number; maxTokens: number };   // 180, 100000(暂定,P-08 按 trace 调)
  model: { repairRetries: number };                // 1
  decide: { dailyMax: number; urgentHours: number };   // 10, 48
  ready: { autoHideHours: number };                // 24
  trim: { idleDays: number };                      // 7
  overdue: { askAfterDays: number };               // 1
  brief: { daysBefore: number };                   // 2
  list: { weekday: number; at: string };           // 1(周一), "09:00"
  briefing: { maxTodos: number };                  // 20
  memory: { maxFacts: number };                    // 100
  undo: { seconds: number };                       // 5
  material: { retryMinutes: number };              // 60
  cost: { dailyTokenCap: number | null };          // null(不限)
}
export const DEFAULT_RULES: Rules;
export function parseRules(text: string | null): { rules: Rules; invalidKeys: string[] };
```

- 数字一律正整数,除了:`model.repairRetries` 允许 0–3;`list.weekday` 为 0–6(0 是周日);`cost.dailyTokenCap` 为正整数或 null
- 钟点字段按 `HH:MM` 校验
- `parseRules`:text 为 null(文件不存在)时返回默认值、invalidKeys 为空;JSON 解析失败时返回默认值、invalidKeys 为 `["*"]`;否则**逐个叶子键**校验,不合法或缺失的键用默认值,不合法的键名(如 `watch.autoMax`)放进 invalidKeys;未知键忽略
- 不读文件、不读环境变量(读文件由 P-04 在 serve 里做)

## 4. 验收标准

- AC-1:3.1 表中每个前缀的 `newId` 都符合各自正则;`m_` 开头的编号不能通过记忆条目的正则,`m1` 不能通过资料的正则
- AC-2:每种业务对象各有一份合法样例通过校验;每个对象都拒绝缺少 `userId` 的样例和带多余键的样例
- AC-3:待办的 4 条约束各有一个违反样例被拒绝(once 带 repeat、只有 time 没有 date、repeat 带 date、done 没有 doneAt);repeat 的 `from` 不早于 `to` 被拒绝
- AC-4:追踪的约束各有一个违反样例被拒绝(同时挂待办和目标、with_todo 没有 todoId、auto 没有 reason、explicit 带 reason、ended 没有 endReason)
- AC-5:资料 todoId 与 goalId 都为 null 或都非 null 时被拒绝;content.type 与 type 不一致时被拒绝;brief 的 recent 为空数组时被拒绝
- AC-6:目标 active 带 endedAt、achieved 不带 endedAt 都被拒绝;context 的 label 7 字被拒绝
- AC-7:3.3 表中每种事件各有一份合法样例能通过 `enqueue`;todo_edit 和 goal_edit 的 fields 为空对象时被拒绝;P-01 删除的五种事件类型被拒绝
- AC-8:`timerDedupeKey("watch", "w_aaaaaaaaaaaa", "2026-12-14T01:00:00.000Z")` 等于 `timer:watch:w_aaaaaaaaaaaa:2026-12-14T01:00:00.000Z`;targetId 为 null 时中间段为 `-`;用同一个 dedupeKey 连续 `enqueue` 两次,只生成一条事件
- AC-9:`parseRules(null)` 等于 `DEFAULT_RULES` 且 invalidKeys 为空;`parseRules("{")` 返回默认值且 invalidKeys 为 `["*"]`
- AC-10:`parseRules('{"watch":{"autoMax":5,"checkAt":"9点"},"decide":{"dailyMax":-1},"foo":1}')` 得到 autoMax 5、checkAt "09:00"、dailyMax 10,invalidKeys 恰为 `["watch.checkAt","decide.dailyMax"]`(顺序不限)
- AC-11:`cost.dailyTokenCap` 写 null 与写 50000 都合法;写 0 时用默认值并列入 invalidKeys
- AC-12:`src/pa/tasks.ts` 不存在;`src/schemas/index.ts` 不再导出 `taskSchema`;全仓库不再引用它们
- AC-13:P-02 的 worker 测试与 server 测试全部通过(generate_briefing 与 briefing 的 job_done 行为不变)
- AC-14:边界测试继续成立:`src/pa/**`、`src/store/**`、`src/schemas/pa.ts` 不引用模型、不发网络请求、不读环境变量(`src/pa/rules.ts` 包含在内)

## 5. 测试要求

- 单元测试(禁止真实模型与网络):`tests/schemas/pa.test.ts`(整份重写)、`tests/pa/ids.test.ts`、`tests/pa/rules.test.ts`(新增)
- 测试名以 AC 编号开头
- 授权改动的已有测试(只限这些,并在回执「偏离」里逐条列出):
  - 删除 `tests/pa/tasks.test.ts`
  - 重写 `tests/schemas/pa.test.ts`(P-01 对象的断言随对象一起删除)
  - `tests/pa/ids.test.ts`:按新前缀调整
  - `tests/pa/boundaries.test.ts`:把对 `taskSchema` 的引用换成 `goalSchema`,其余不动
  - `tests/pa/inbox.test.ts`、`tests/pa/worker.test.ts`、`tests/server/**`:只允许把用到 P-01 已删除事件类型或旧记忆文件形状的样例,换成 3.3 / 3.2 里的等价样例,断言不改
- 其余已有测试不得修改或删除

## 6. 涉及文件与依赖

允许新增或修改的文件:`src/schemas/pa.ts`、`src/schemas/index.ts`(只改导出)、`src/pa/ids.ts`、`src/pa/rules.ts`(新增)、`src/pa/index.ts`(只改导出)、`src/pa/worker.ts`(只限适配新类型,不改行为)、`src/pa/inbox.ts`(只限适配新类型)、`src/store/index.ts`(只改 `StoreName`:去掉 tasks,加 goals、todos、watches、materials、suggestions、messages、jobs、settings)、`src/server/handler.ts` 与 `src/cli/serve.ts`(只限适配新类型)、删除 `src/pa/tasks.ts`、第 5 节列出的测试文件

允许新增的依赖:无

明确禁止修改的文件:`src/schemas/report.ts`、`src/daily/`、`src/agent/`、`src/tools/`、`src/model/`、`src/page/`、`src/eval/`、`evals/`、`.github/`、`.cursor/`、`specs/`、`AGENTS.md`、`docs/`、任何 `.env*`

## 7. 非功能要求

- 纯数据定义与纯函数,不读写文件、不读环境变量
- 约 450 行(测试另计;schema 占大头,不拆)

## 8. 发布、回滚与线上核实判据

- 发布:合并即可,没有界面变化;`pnpm lumi serve` 启动后晨会页照常
- 核实:Claude 跑 `pnpm test`,并检查 `src/schemas/pa.ts` 的导出与本 spec 第 3 节逐项一致
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围
- 回执完整

## 10. 开放问题

- 无。备注:「目标和待办只能由确认事件创建」由 P-05 / P-06 / P-09 的事件处理保证,本 spec 不新增创建入口。早报推送时间默认 08:00,演示前可在订阅设置里改。
