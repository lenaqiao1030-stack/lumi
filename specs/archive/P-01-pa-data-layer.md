# P-01 PA 数据层:存储、任务、事件收件箱与时钟

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi 技术文档 v2「数据模型」「接口约定」「核心流程 · 工作循环与长任务 / 委托与确认 / 回头看」(本 spec 已写全所需信息,不依赖仓库外文档)
- 依赖的前置 spec:M1-06
- 推荐模型:grok-4.7

## 1. 背景与目标

Lumi 从「每日新闻报纸」升级为「每天早上开晨会的私人助理」(项目负责人 2026-12-02 确认):用户能把事情委托给 Lumi,Lumi 到点回头看,结果按注意力预算回到晨会。后续 P-02 到 P-08 的界面、委托、回头看都建立在一套统一的数据层上。本 spec 只做数据层:数据格式(zod)、JSON 文件存储、任务状态机、事件收件箱、时钟。没有界面、不调用模型、不联网。

数据格式与命名严格按第 3.1 节与第 3.6 节的接口约定,避免以后再像 M1-05 那样单独统一接口。

## 2. 范围

做:

- `src/schemas/pa.ts`:第 3.1 节全部数据格式的 zod 定义与 `z.infer` 类型
- `src/schemas/report.ts`:只把已有的 `idSchema`、`dateSchema`、建议任务 kind 枚举导出(新增导出名 `taskKindSchema`),不改它们的定义与行为
- `src/store/`:JSON 文件存储与内存存储
- `src/pa/ids.ts`、`src/pa/clock.ts`、`src/pa/tasks.ts`、`src/pa/inbox.ts`、`src/pa/index.ts`
- `.gitignore` 加 `data/`

不做(明确写出):

- 网页、命令、工作循环、定时检查、回头看、发件箱规则、晨会组装、记忆的读写逻辑(后续 P 系列)
- 调用模型或网络
- 修改报告 schema 的字段(checkDate、memoryRefs 在 P-05)

## 3. 接口与数据结构

### 3.1 数据格式(`src/schemas/pa.ts`)

全部用 `z.strictObject`;时间字段一律是 `new Date(x).toISOString()` 形式的 UTC ISO 字符串;只有日期的字段用 report.ts 的 `dateSchema`。

```ts
cardRefSchema = { reportId: idSchema, cardId: idSchema }
paKindSchema = taskKindSchema 中只取 "track" | "remind"

taskSchema = {
  id: /^t_[a-z0-9]{12}$/,
  userId: userIdSchema,
  kind: paKindSchema,
  label: string 1..40 字,
  query: string 0..80 字(kind 为 track 时至少 1 字),
  origin: { kind: "card", card: cardRef, taskIndex: int 0..1 } | { kind: "text", text: string 1..200 字 },
  status: "proposed" | "active" | "done" | "rejected" | "expired",
  nextCheckAt: isoString | null,
  checksLeft: int 0..5,
  createdAt: iso, confirmedAt: iso | null, closedAt: iso | null,
}

runSchema = {
  id: /^r_[a-z0-9]{12}$/, userId, taskId,
  scheduledFor: iso,
  status: "ok" | "failed",
  outcome: "no_change" | "progress" | "concluded" | null,
  body: string 1..80 字 | null,
  urgent: boolean,
  sources: sourceSchema[](复用 report.ts 的 sourceSchema),
  startedAt: iso, finishedAt: iso, error?: string ≤500 字,
}

eventSchema = 按 type 区分的联合(discriminatedUnion "type"),公共字段:
  id: /^e_[a-z0-9]{12}$/, userId, dedupeKey: string | null,
  status: "pending" | "done" | "failed", createdAt: iso, processedAt: iso | null, error?: string ≤500 字
各 type 的 payload:
  delegate_card     { card: cardRef, taskIndex: int 0..1 }
  delegate_text     { text: string 1..200 字 }
  confirm           { taskId, checkDate?: date }
  reject            { taskId }
  timer_due         { taskId, scheduledFor: iso }
  job_done          { job: "briefing", reportId: idSchema | null, error?: string }
                  | { job: "followup", taskId, runId }
  generate_briefing {}
  not_interested    { card: cardRef }
  memory_edit       { action: "set_profile", text: string ≤2000 字 } | { action: "delete_fact", factId: memoryFactId }
  notice_dismiss    { noticeId }
  clock             { action: "plus_day" | "next_due" | "reset" }

noticeSchema = {
  id: /^n_[a-z0-9]{12}$/, userId,
  origin: { kind: "run", taskId, runId } | { kind: "task", taskId },
  route: "silent" | "digest" | "notify" | "ask",
  title: string 1..40 字, body: string 1..200 字,
  createdAt: iso, briefingId: string | null, dismissedAt: iso | null,
}

briefingSchema = {
  id: /^b_\d{4}-\d{2}-\d{2}_[a-z0-9]{4}$/, userId,
  date: dateSchema, reportId: idSchema | null,
  digestNoticeIds: string[], askNoticeIds: string[], createdAt: iso,
}

memoryFactSchema = {
  id: /^m[1-9]\d*$/, userId,
  text: string 1..60 字,
  source: { kind: "user" } | { kind: "feedback", card: cardRef } | { kind: "task", taskId },
  createdAt: iso,
}

clockStateSchema = { offsetMs: int }
```

每个文件的整体格式:`data/tasks.json` 为 `{ version: 1, items: Task[] }`,runs、events、notices、briefings 同理;`data/memory.json` 为 `{ version: 1, nextFactNumber: int ≥1, items: MemoryFact[] }`;`data/clock.json` 为 `{ version: 1, offsetMs: int }`。导出这些文件级 schema。

字数一律按 `Array.from(text).length` 计。

### 3.2 存储(`src/store/`)

```ts
interface Store {
  read<T>(name: StoreName, schema: z.ZodType<T>, empty: T): T;   // 文件不存在返回 empty;存在但不合法抛 StoreCorruptError(带文件名与 zod 原因)
  write<T>(name: StoreName, schema: z.ZodType<T>, value: T): void; // 先用 schema 校验,不合法抛错且不写;合法则原子写
}
type StoreName = "tasks" | "runs" | "events" | "notices" | "briefings" | "memory" | "clock";
createFileStore(dataDir: string, fs?: FsLike): Store   // fs 默认 node:fs;原子写 = 写 <name>.json.tmp 后 rename
createMemoryStore(): Store                              // 测试用,同样做校验
```

- JSON 以 2 空格缩进写出,末尾换行
- `dataDir` 不存在时首次写入自动创建

### 3.3 编号(`src/pa/ids.ts`)

- `newId(prefix: "t" | "r" | "e" | "n", random: () => number = Math.random): string`,12 位小写字母与数字
- `newBriefingId(date: string, random?)`:`b_<date>_<4 位>`
- `nextFactId(memoryFile)`:返回 `m<nextFactNumber>` 与 nextFactNumber+1 后的新文件对象;删除事实不回收编号

### 3.4 时钟(`src/pa/clock.ts`)

```ts
interface Clock { now(): Date }
createClock(realNow: () => Date, offsetMs: number): Clock      // now = realNow + offsetMs
localDate(d: Date): string                                     // 与 src/cli/research.ts 的 localDateString 同规则(进程本地时区);直接复用该函数或抽到共用处,行为不得改变
localNineAm(date: string): string                              // 该本地日期上午 9:00 对应的 UTC ISO 字符串
```

### 3.5 任务状态机(`src/pa/tasks.ts`)

纯函数,输入旧任务与 now,返回新任务;非法转换抛 `TaskTransitionError`(含当前状态与动作名)。

| 函数 | 允许的当前状态 | 结果 |
| --- | --- | --- |
| `proposeTask({userId, kind, label, query, origin, checkDate?}, now, random?)` | — | status proposed;checksLeft:track 为 5、remind 为 1;nextCheckAt = checkDate 的 localNineAm,没有 checkDate 时为 now 的本地日期加 2 天的 localNineAm;createdAt = now |
| `confirmTask(task, now, checkDate?)` | proposed | active;有 checkDate 则改 nextCheckAt;confirmedAt = now。checkDate 早于 now 的本地日期时抛错 |
| `rejectTask(task, now)` | proposed | rejected;nextCheckAt null;closedAt = now |
| `expireIfStale(task, now)` | 任意 | proposed 且 createdAt 距 now 超过 7×24 小时 → expired、nextCheckAt null、closedAt = now;其余原样返回 |
| `recordCheck(task, outcome, now)` | active | checksLeft−1;outcome 为 concluded 或 checksLeft 变 0 → nextCheckAt null;否则 nextCheckAt = now 的本地日期加 2 天的 localNineAm |
| `closeTask(task, now)` | active | done;nextCheckAt null;closedAt = now |
| `isDue(task, now)` | 任意 | status 为 active、nextCheckAt 非 null 且 ≤ now |

### 3.6 事件收件箱(`src/pa/inbox.ts`)

纯函数,作用在 `EventsFile` 上,返回新对象:

- `enqueue(file, input: {userId, type, payload, dedupeKey?}, now, random?) → {file, event, created: boolean}`:先用 eventSchema 校验;dedupeKey 非 null 且已存在同 dedupeKey、status 不是 failed 的事件时,不新建,返回已有事件与 `created: false`
- `nextPending(file) → Event | null`:status 为 pending 中 createdAt 最早的;相同时按 id 字典序
- `markDone(file, eventId, now)`、`markFailed(file, eventId, now, error)`:只能作用于 pending;error 截断到 500 字;对不存在或非 pending 的事件抛错
- `pendingCount(file)`

### 3.7 导出

`src/pa/index.ts` 导出 3.3 到 3.6 的函数与类型;`src/schemas/index.ts` 增加导出 pa.ts。

## 4. 验收标准

- AC-1:pa.ts 每个 schema 对一份合法样例通过,对以下非法样例各报错:多余字段、id 前缀错误、label 41 字、track 的 query 为空串、时间不是 ISO、event 的 payload 与 type 不匹配
- AC-2:report.ts 新增的导出与原定义是同一对象,已有 report 相关测试全部不改动地通过
- AC-3:`createMemoryStore` 与 `createFileStore`(用临时目录)行为一致:文件不存在返回 empty;写入不合法数据抛错且文件内容不变;写入后读回相等
- AC-4:`createFileStore` 原子写:注入的 fs 在 rename 前抛错时,原文件内容不变;文件内容不合法时 read 抛 `StoreCorruptError`,错误信息含文件名
- AC-5:`newId` 返回符合前缀规则的 12 位编号;注入固定 random 时结果可预测;`nextFactId` 连续调用得到 m1、m2,删除 m1 后再取为 m3
- AC-6:`createClock` 的 now 等于 realNow + offsetMs;`localNineAm("2026-12-10")` 转回本地时间为当天 09:00;`localDate` 与 `localDateString` 对同一输入结果相同
- AC-7:任务状态机:3.5 表中每一行至少一个正常用例;每个函数对不允许的当前状态抛 `TaskTransitionError`
- AC-8:`recordCheck` 对 track 任务连续 5 次 no_change 后 nextCheckAt 为 null、checksLeft 为 0;第 2 次即为 concluded 时 nextCheckAt 立即为 null
- AC-9:`expireIfStale`:proposed 且创建 7 天零 1 分钟后变 expired;6 天 23 小时仍为 proposed;active 任务不受影响
- AC-10:`enqueue` 相同 dedupeKey 第二次返回 created false 且事件数不变;原事件为 failed 时允许再建;payload 不合法时抛错且 file 不变
- AC-11:`nextPending` 按 createdAt、再按 id 排序;`markDone` / `markFailed` 只作用于 pending,markFailed 截断 error 到 500 字
- AC-12:本 spec 新增代码不调用模型、不发网络请求、不读环境变量(测试中不注入 fetch 也能全部通过)

## 5. 测试要求

- 单元测试(禁止真实模型与网络):`tests/pa/**`、`tests/store/**`、`tests/schemas/pa.test.ts`;临时目录用 `fs.mkdtempSync(os.tmpdir())` 并在测试结束删除
- 与时间相关的断言用 `localDate` / `localNineAm` 计算期望值,不要写死 UTC 字符串(CI 与本机时区不同)
- 已有测试不得修改或删除;本 spec 不改变任何已有行为,如有已有测试失败,停下来写进「待确认问题」
- 测试名以 AC 编号开头

## 6. 涉及文件与依赖

允许新增或修改的文件:`src/schemas/pa.ts`(新增)、`src/schemas/report.ts`(只加导出)、`src/schemas/index.ts`(只加导出)、`src/store/**`(新增)、`src/pa/**`(新增)、`src/cli/research.ts`(仅当把 localDateString 抽到共用处时,保持其导出与行为不变)、`tests/pa/**`、`tests/store/**`、`tests/schemas/pa.test.ts`(新增)、`.gitignore`(只加 `data/` 一行)

允许新增的依赖:无

明确禁止修改的文件:`src/daily/`、`src/agent/`、`src/tools/`、`src/model/`、`src/page/`、`src/cli/`(除上面一条)、`evals/`、`.github/`、`.cursor/`、`specs/`、`AGENTS.md`、`docs/`、任何 `.env*`

## 7. 非功能要求

- 纯函数优先:除 `createFileStore` 外,本 spec 的函数不做 I/O
- 约 350 行以内(测试另计)

## 8. 发布、回滚与线上核实判据

- 发布:无用户可见变化
- 核实:CI 通过;Claude 抽查 schema 与第 3.1 节逐字段一致
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 400 行以内,仅触及允许的文件范围
- 回执完整

## 10. 开放问题

- 无
