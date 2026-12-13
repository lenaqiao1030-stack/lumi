# AUTO-09 看板与调度员：一处看进度，卡住就报警、能推的自己推

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:specs/AUTO-01-dispatch.md、specs/AUTO-03-r2-auto.md、specs/AUTO-06-retry-timer.md、specs/AUTO-07-dispatch-fresh-and-poll.md(本 spec 已写全所需信息)
- 依赖的前置 spec:specs/AUTO-08-size-limit-1500.md
- 推荐模型:grok-4.7

## 1. 背景与目标

12-10 到 12-13 无人值守期间,自动闭环反复停下,而且停了没人知道:

1. **没人叫醒下一步**。派活只在「有任务 running 或 waiting_quota」时每 10 分钟回看(AUTO-07);任务一旦进入 `in_review`(包括已打 `ready-to-merge`、等人验收合并的 R2)或 `needs_human`,就再也没有任何东西定时回看。P-10 在等合并时停了约 9 小时,直到人发现。
2. **一处卡住,全线停**。`selectNext` 只要有任何一个跟踪 Issue 处于 `running`、`waiting_quota`、`in_review`、`needs_human` 就不派新活(logic.ts `isInProgress`)。所以一份 R2 等合并,后面所有 spec 都排着。
3. **进度看不见**。状态散在每份 spec 的跟踪 Issue、PR 标签、企业微信消息和 claude.ai 对话里,没有一个地方能一眼看出「现在在做什么、停在哪、停了多久、等谁」。

本 spec 新增一个只读、确定性的「调度员」(reconcile)workflow:

- 把所有跟踪 Issue 和排队中的 spec 汇总成**一个看板 Issue**,每次运行重写一遍
- 记录每份 spec 进入当前阶段的时间,超过该阶段的时限就标「卡住」并发一次企业微信
- 发现「派活或裁决该跑却没跑」时,自己触发一次对应的 workflow(踢一下),每份 spec 每个阶段最多踢一次
- 只要还有未完成的工作,就用 AUTO-06 的计时 workflow 每 30 分钟叫醒自己一次
- 每天早上发一条企业微信日报

调度员**不改**任何跟踪 Issue 的状态、PR、标签,不派 Cursor,不合并。它只读、只写看板 Issue、只发通知、只触发已有 workflow。「一处卡住全线停」由后续 AUTO-11 解决;「等合并没人验收」由 AUTO-10 解决。本 spec 让这些情况**被看见、被报警**。

可复用要求:调度员是「通用部分」,将来要能用在别的项目上。所有项目相关的值(看板标题、时区、各阶段时限、日报时间)都从新增的配置文件读,新增的源码里不出现仓库名、项目名。

## 2. 范围

做:

- 新增配置文件 `.github/auto-loop/config.json` 与它的校验
- 新增纯逻辑 `.github/scripts/auto-loop/board.ts`:阶段归类、停留时间、卡住判断、看板正文、日报正文、隐藏状态的读写
- 新增 I/O 入口 `.github/scripts/auto-loop/reconcile.ts`
- 新增 workflow `.github/workflows/auto-loop-reconcile.yml`
- 计时 workflow 的 `workflow` 输入增加第三个选项 `auto-loop-reconcile.yml`(`retry-timer.ts` 的白名单同步)

不做(明确写出):

- 不改选 spec 的规则、`selectNext`、门禁、裁决、合并条件、Kimi(AUTO-11、AUTO-10 再改)
- 不改任何跟踪 Issue 的状态与正文,不加减任何 PR 或 Issue 的标签(看板 Issue 自己的标签除外)
- 不用 GitHub Projects(用户账号下的 Projects 需要个人访问令牌,本仓库约定不把写权限令牌放到 GitHub 之外,见 AUTO-06)
- 不置顶看板 Issue(由人在第一次运行后手动置顶一次)
- 不接外部定时服务做调度员自己的备份心跳
- 不把已有脚本里的仓库名、文案抽到配置(以后单独做)

## 3. 接口与数据结构

### 3.1 配置 `.github/auto-loop/config.json`

```json
{
  "version": 1,
  "board": { "title": "Lumi 自动开发看板", "label": "auto-loop-board" },
  "timeZone": "Asia/Shanghai",
  "digestHour": 9,
  "reconcileMinutes": 30,
  "stallMinutes": {
    "queued": 30,
    "running": 120,
    "waiting_quota": 360,
    "in_review": 90,
    "ready_to_merge": 120,
    "needs_human": 720
  },
  "recentDoneDays": 7
}
```

```ts
// board.ts
export type BoardConfig = {
  version: 1;
  board: { title: string; label: string };
  timeZone: string;          // IANA 时区名,用 Intl.DateTimeFormat 校验
  digestHour: number;        // 0 到 23 的整数,按 timeZone 的本地小时
  reconcileMinutes: number;  // 10 到 120 的整数
  stallMinutes: Record<BoardStage, number>; // 每个都是 1 到 10080 的整数
  recentDoneDays: number;    // 1 到 30 的整数
};
export function parseBoardConfig(raw: unknown): { ok: true; config: BoardConfig } | { ok: false; error: string };
```

- 手写校验(本目录现有代码不用 zod,保持一致);未知键忽略;缺键或越界返回 `ok: false`,`error` 写明哪个字段
- 配置读不到或不合法:调度员以退出码 1 结束,打印原因,不写看板、不发通知、不触发任何 workflow

### 3.2 阶段

看板上的阶段由已有状态推出,不新增跟踪状态:

```ts
export type BoardStage = "queued" | "running" | "waiting_quota" | "in_review" | "ready_to_merge" | "needs_human";
export type BoardColumn = BoardStage | "done";

export type BoardItem = {
  specPath: string;
  specId: string;
  title: string;              // spec 第一行 # 后的标题,去掉编号前缀;读不到时用 specId
  column: BoardColumn;
  phase: "tests" | "impl" | null; // running 时区分「写测试」「写实现」,其余为 null
  issueNumber: number | null;  // 跟踪 Issue
  prNumber: number | null;
  waitingFor: string[];        // queued 时未满足的依赖编号
  lastError: string | null;    // 跟踪状态的 lastError
  doneAt: string | null;       // done 时跟踪 Issue 的 closed_at
};
```

归类规则(纯函数 `classify`):

| 条件 | column |
| --- | --- |
| 跟踪状态 `queued`,或 spec 已冻结、派活方式自动、未实现、没有跟踪 Issue | `queued` |
| 跟踪状态 `running` | `running`(`phase` 按 `readLoopPhase`) |
| 跟踪状态 `waiting_quota` | `waiting_quota` |
| 跟踪状态 `in_review` 且对应 PR 打开并带 `ready-to-merge` 标签 | `ready_to_merge` |
| 跟踪状态 `in_review`,其他情况 | `in_review` |
| 跟踪状态 `needs_human` | `needs_human` |
| 跟踪状态 `done`,且 Issue 关闭时间在 `recentDoneDays` 天内 | `done` |
| 跟踪状态 `done` 且更早 | 不上看板 |

已实现(`isImplemented` 为真)且没有跟踪 Issue 的 spec 不上看板。

### 3.3 看板 Issue 的隐藏状态

看板 Issue 正文最后一行:

```
<!-- auto-loop-board {"version":1,...} -->
```

```ts
export type BoardMemory = {
  version: 1;
  lastRunAt: string | null;
  lastDigestDate: string | null;          // timeZone 下的 YYYY-MM-DD
  stages: Record<string, {                // 键是 specPath
    column: BoardColumn;
    since: string;                         // 调度员第一次看到它处于这一列的时间
    alertedAt: string | null;              // 这一列已报过「卡住」的时间
    kickedAt: string | null;               // 这一列已踢过一次的时间
  }>;
};
export function readBoardMemory(body: string): BoardMemory;   // 读不到或不合法时返回空记忆,不报错
export function nextBoardMemory(prev: BoardMemory, items: readonly BoardItem[], now: string): BoardMemory;
```

`nextBoardMemory` 规则:

- 某 spec 的 column 与上次相同:保留 `since`、`alertedAt`、`kickedAt`
- column 变了,或上次没有它:`since = now`,`alertedAt = null`,`kickedAt = null`
- 这次不在看板上的 spec:从 `stages` 删除
- 写出前把 JSON 里的 `>` 写成 `\u003e`,保证正文里不出现提前结束注释的 `-->`

### 3.4 卡住判断

```ts
export type Stall = { specPath: string; column: BoardStage; minutes: number; reason: string };
export function findStalls(items: readonly BoardItem[], memory: BoardMemory, config: BoardConfig, now: string, ctx: { anyInProgress: boolean }): Stall[];
```

- 停留分钟 = `now - stages[specPath].since`,向下取整
- 超过 `stallMinutes[column]` 即卡住;`done` 不判断
- `queued` 只在「依赖全部满足、且没有任何 spec 处于 running / waiting_quota / in_review / ready_to_merge / needs_human」时才判断(否则它在正常排队)
- reason 由代码生成,固定文案:

| column | reason |
| --- | --- |
| queued | 派活没有接上:依赖已满足、没有进行中的任务,但 N 分钟没开工 |
| running | Cursor 任务 N 分钟没有结果 |
| waiting_quota | 等额度已 N 分钟 |
| in_review | 审查 N 分钟没有结论 |
| ready_to_merge | 可以合并,已等 N 分钟,需要验收合并 |
| needs_human | 等你决定已 N 分钟 |

N 在文案里按「X 小时 Y 分」写(不足 1 小时只写分)。

### 3.5 踢一下

```ts
export type Kick = { specPath: string; workflow: "auto-loop-dispatch.yml" | "auto-loop-adjudicate.yml" };
export function planKicks(stalls: readonly Stall[], memory: BoardMemory): Kick[];
```

- `queued`、`running`、`waiting_quota` 卡住 → 触发 `auto-loop-dispatch.yml`
- `in_review` 卡住 → 触发 `auto-loop-adjudicate.yml`
- `ready_to_merge`、`needs_human` 不踢(要人或 AUTO-10)
- 该 spec 该列的 `kickedAt` 不为 null 时不再踢
- 同一次运行里同一个 workflow 最多触发一次;触发用 `POST /repos/{repo}/actions/workflows/<文件名>/dispatches`,body `{"ref":"main"}`
- 触发成功后把涉及 spec 的 `kickedAt` 设为 now;失败只记一行警告,`kickedAt` 不变

### 3.6 卡住通知

- 每个卡住项,`alertedAt` 为 null 时发一条企业微信,成功后设 `alertedAt = now`;已报过的不再发,直到它换列
- 内容(纯文本,用 notify.ts 的 `deliverWecom` 发送,`event` 用新增的 `"stalled"`,`sha` 用 `<specPath>@<since>` 做去重键):

```
事件:卡住
spec:<specId> <title>
阶段:<阶段中文名>,已停留 <X 小时 Y 分>
原因:<reason>
已自动处理:已触发一次派活 / 已触发一次裁决 / 无
看板:<看板 Issue 链接>
```

- 阶段中文名:queued 排队、running 写测试或写实现(按 phase)、waiting_quota 等额度、in_review 审查中、ready_to_merge 等合并、needs_human 等你决定
- logic.ts 的 `NotifyEvent` 增加 `"stalled"`,notify.ts 的 `EVENT_LABEL` 对应「卡住」;已有三种事件的文案与行为不变
- 没配置 `WECOM_WEBHOOK_URL` 时跳过,不算失败

### 3.7 看板正文

`renderBoard(items, memory, config, now, links)` 输出 Markdown,结构固定:

```
# <board.title>

更新于 12月13日 13:05(<timeZone>)· 正常情况下约 30 分钟后再更新

## 卡住(1)
- **P-21 追踪执行** · 写实现 2 小时 10 分 · Cursor 任务 130 分钟没有结果 · 跟踪 #140 · PR #141

## 等你决定(0)
无

## 等合并(1)
- **P-12 速览** · 已等 40 分 · PR #133

## 进行中(1)
- **P-21 追踪执行** · 写实现 · 2 小时 10 分 · 跟踪 #140

## 排队(3)
- **P-11 Lumi 的建议** · 等 P-21
- **P-12 速览**
- **P-22 清单**

## 最近 7 天完成(5)
- **P-10 追踪页** · 12月13日 11:16 · PR #127
```

- 时间一律按 `config.timeZone` 显示,格式「M月D日 HH:mm」;停留时间同 3.4
- 「卡住」列出所有卡住项(它们同时也出现在自己所在的列里);「进行中」含 running、waiting_quota、in_review,用阶段中文名区分
- 每节为空时写「无」;排队按 spec 路径排序,其余按停留时间从长到短
- 标题、错误等来自仓库或 Issue 的文字:去掉换行,`<`、`>` 替换为全角「<」「>」,超过 60 字截断加「…」
- 正文末行是 3.3 的隐藏状态

### 3.8 日报

- 每次运行时,若 `timeZone` 本地时间的小时 ≥ `digestHour` 且 `lastDigestDate` 不是今天,发一条企业微信日报,成功后 `lastDigestDate = 今天`;失败下次再试
- 内容:

```
事件:日报 <M月D日>
过去 24 小时合并:<n> 份(<编号列表,最多 8 个,多了写「等 n 份」>)
进行中:<编号与阶段,或「无」>
卡住:<编号与阶段,或「无」>
等你决定:<编号,或「无」>
排队:<n> 份
看板:<链接>
```

- 过去 24 小时合并 = `done` 列里 `doneAt` 在 now 前 24 小时内的

### 3.9 reconcile.ts 运行流程

1. 读配置(3.1);失败退出 1
2. 读 `specs/*.md`(复用 `readSpecFiles`、`parseSpec`)、所有带 `auto-loop` 标签的 Issue(`state=all`)、所有 PR(`state=all`)与它们的标签;已实现判断复用 `isImplemented`
3. 找到唯一一个打开、带 `config.board.label` 标签的 Issue 作为看板;没有就创建(标题 `board.title`,标签不存在时先创建标签);有多个时用编号最小的,其余不动
4. 归类(3.2)→ 更新记忆(3.3)→ 卡住(3.4)→ 踢(3.5)→ 通知(3.6)→ 日报(3.8)
5. 用 `PATCH /repos/{repo}/issues/{n}` 写回看板正文(3.7),`lastRunAt = now`
6. 若看板上还有任何不是 `done` 的项,用计时 workflow 安排下一次:`POST .../actions/workflows/auto-loop-retry-timer.yml/dispatches`,body `{"ref":"main","inputs":{"delay_minutes":"<reconcileMinutes>","workflow":"auto-loop-reconcile.yml"}}`;全部完成时不安排
7. 任一 GitHub 请求返回 401 或 403:停止,退出码 1,不安排下一次(避免令牌坏了还空转);其他失败记警告,能写看板就写
8. 所有网络请求都带超时(复用 `REQUEST_TIMEOUT_MS`);所有错误信息经 `redactSecrets` 去掉令牌和 webhook

I/O 通过注入的 `fetch`、`now`、`readFile` 完成,入口仅在直接运行时读环境变量(与 dispatch.ts 相同的写法)。

### 3.10 workflow `.github/workflows/auto-loop-reconcile.yml`

```yaml
name: Auto Loop Reconcile
on:
  workflow_dispatch:
  workflow_run:
    workflows: ["Auto Loop Dispatch", "Auto Loop Adjudicate"]
    types: [completed]
  schedule:
    - cron: "7,37 * * * *"
permissions:
  contents: read
  issues: write
  pull-requests: read
  actions: write
concurrency:
  group: auto-loop-reconcile
  cancel-in-progress: false
jobs:
  reconcile:
    if: vars.AUTO_LOOP_ENABLED == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    environment: auto-loop
    steps:
      - checkout(固定 SHA,persist-credentials: false,只检出 main)
      - setup-node(固定 SHA,与 dispatch 相同)
      - run: node .github/scripts/auto-loop/reconcile.ts
        env: GITHUB_TOKEN、REPO、WECOM_WEBHOOK_URL
```

- 只用 `GITHUB_TOKEN` 与 `WECOM_WEBHOOK_URL`,不引用 Cursor、Claude、Kimi 的密钥
- `run:` 里不直接拼接 `${{ }}`,一律经 `env`
- 每个 `uses:` 固定到 commit SHA,与 dispatch 相同

### 3.11 计时 workflow

`.github/workflows/auto-loop-retry-timer.yml` 的 `workflow` 输入选项增加 `auto-loop-reconcile.yml`;run 段 `case` 白名单同步增加;`retry-timer.ts` 的 `TIMER_WORKFLOWS` 同步增加。其他不变。

## 4. 验收标准

**配置**

- AC-1:示例配置解析成功;缺 `stallMinutes.running`、`digestHour` 为 24、`timeZone` 为 `Mars/Base`、`reconcileMinutes` 为 5 时各自返回 `ok: false` 且 `error` 指出字段
- AC-2:配置不合法时 `runReconcile` 退出码 1,没有发出任何 GitHub 写请求、企业微信请求或 workflow 触发

**归类与记忆**

- AC-3:按 3.2 的表,七种情况各给一例,`classify` 结果正确;running 的 phase 正确;queued 的 `waitingFor` 列出未实现的依赖
- AC-4:已实现且无跟踪 Issue 的 spec、done 且关闭早于 `recentDoneDays` 的 spec 不在结果里
- AC-5:`nextBoardMemory`:列不变时保留 `since`、`alertedAt`、`kickedAt`;列变化或新出现时重置;不在看板上的被删除
- AC-6:隐藏状态往返:写出后 `readBoardMemory` 读回相等;正文里伪造的 `-->`、不合法 JSON、没有隐藏状态时返回空记忆且不抛错

**卡住与踢**

- AC-7:running 停留 121 分钟(阈值 120)判卡住,119 分钟不判;reason 与时长文案按 3.4
- AC-8:queued 只在依赖满足且无任何进行中项时判卡住;有一项 ready_to_merge 时同样的 queued 不判
- AC-9:`planKicks`:queued / running / waiting_quota 卡住踢派活,in_review 踢裁决,ready_to_merge 与 needs_human 不踢;`kickedAt` 已设的不踢;两个 spec 都要踢派活时只触发一次
- AC-10:触发失败时 `kickedAt` 保持 null 且记一行警告,退出码 0

**通知与日报**

- AC-11:卡住项第一次出现发一条「事件:卡住」通知,内容按 3.6;下一次运行仍卡住不再发;换列后再卡住会再发
- AC-12:日报在本地小时 ≥ `digestHour` 且当天未发时发送一次,内容按 3.8;同一天第二次运行不再发;发送失败下次运行再试;本地小时 < `digestHour` 不发
- AC-13:未配置 webhook 时跳过通知与日报,其他流程照常,退出码 0
- AC-14:`NotifyEvent` 增加 `"stalled"` 后,已有三种事件的通知内容与去重行为不变(已有测试不改即通过)

**看板与运行**

- AC-15:`renderBoard` 对一组覆盖全部列的输入产生 3.7 结构的正文;时间按配置时区;来自外部的文字的换行、尖括号、超长被处理;空节写「无」
- AC-16:没有看板 Issue 时创建一个(必要时先建标签)并写入正文;已有一个时只 PATCH 它;有两个时只写编号小的
- AC-17:看板上还有未完成项时安排一次计时,inputs 为 `delay_minutes` 等于配置值、`workflow` 为 `auto-loop-reconcile.yml`;全部 done 或看板为空时不安排
- AC-18:任一 GitHub 请求返回 401 或 403 时退出码 1,不安排计时,不发通知
- AC-19:错误与警告文字里不含 `GITHUB_TOKEN` 与 webhook 原文(响应体回显令牌、网络错误信息含 webhook 两种情况)

**workflow 与通用性**

- AC-20:reconcile workflow 的触发、permissions(恰为四项)、并发组、`if` 条件、environment 按 3.10;`run:` 中没有 `${{`;只引用 `GITHUB_TOKEN` 与 `WECOM_WEBHOOK_URL` 两个 secret;每个 `uses:` 是 40 位 SHA
- AC-21:计时 workflow 的选项恰为三个;`TARGET` 为 `auto-loop-reconcile.yml` 时等待后触发它;其他值仍退出 1;`retry-timer.ts` 白名单同步
- AC-22:`board.ts` 与 `reconcile.ts` 源码里不出现仓库所有者名、仓库名和项目名(用测试读文件内容断言);仓库从 `REPO` 环境变量读
- AC-23:已有自动闭环测试全部通过;调度员的全部请求里没有对跟踪 Issue 或 PR 的写请求(PATCH、POST 标签、合并)

## 5. 测试要求

- 全部使用注入的 fetch、now 与假文件,禁止真实网络与真实等待;测试名以 AC 编号开头
- 新测试放 `tests/auto-loop/auto-09-board.test.ts`、`tests/auto-loop/auto-09-reconcile.test.ts`;可新增 `tests/auto-loop/auto-09-harness.ts`
- 两步派活:先由另一个模型按 AC 写测试并推到 `test-first/AUTO-09`,实现者在同一分支写代码,不得修改或删除已有测试
- 已有测试只允许一种改动:断言计时 workflow `workflow` 选项「恰为两个」的(AUTO-07 AC-9),改成恰为三个并包含 `auto-loop-reconcile.yml`;每一处在回执里逐条列出

## 6. 涉及文件与依赖

允许新增或修改:

- 新增 `.github/auto-loop/config.json`
- 新增 `.github/scripts/auto-loop/board.ts`、`.github/scripts/auto-loop/reconcile.ts`
- 修改 `.github/scripts/auto-loop/logic.ts`(只给 `NotifyEvent` 加 `"stalled"`)、`.github/scripts/auto-loop/notify.ts`(只加 `stalled` 的文字)、`.github/scripts/auto-loop/retry-timer.ts`(只加白名单一项)
- 新增 `.github/workflows/auto-loop-reconcile.yml`
- 修改 `.github/workflows/auto-loop-retry-timer.yml`(只加选项与白名单一项)
- `tests/auto-loop/**`

允许新增的依赖:无。

明确禁止修改:`src/`、`specs/`、`.github/workflows/` 下其他文件、`.github/scripts/auto-loop/` 下除上面列出的以外的文件、`.github/scripts/kimi-review*.mjs`、`.github/kimi-review-prompt.md`、`.github/auto-loop/claude-prompt.md`、`.github/auto-loop/decision.schema.json`、`.cursor/`、`AGENTS.md`、任何 `.env*`。

## 7. 非功能要求

- 权限:调度员不能读 Cursor、Claude、Kimi 的密钥;只能写看板 Issue 与它的标签;只能触发派活、裁决、计时三个 workflow
- 成本:有未完成工作时每 30 分钟一次运行(约 30 秒),外加派活、裁决完成后各一次;公开仓库 Actions 分钟免费
- 失控保护:每份 spec 每个阶段最多踢一次、最多报一次卡住;令牌失效时停止且不再安排;`AUTO_LOOP_ENABLED=false` 时不运行
- 隐私:看板与通知里只有 spec 编号、标题、阶段、时长、Issue 与 PR 编号,不复制 Issue 或 PR 正文

## 8. 发布、回滚与线上核实判据

- 核实一:合并后在 Actions 页面手动运行一次「Auto Loop Reconcile」;预期出现一个标题为「Lumi 自动开发看板」的 Issue,内容与当时的跟踪 Issue 一致;用户把它置顶一次
- 核实二:有任务在进行时,约 30 分钟后看板「更新于」的时间变化,Actions 里出现由计时触发的 Reconcile 运行
- 核实三:第二天早上 9 点后企业微信收到一条日报
- 回滚:还原本 PR;或 `gh variable set AUTO_LOOP_ENABLED --body false` 停掉整个闭环

## 9. 完成定义

- 所有 AC 有测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过;仅触及允许的文件;回执完整
- 变更约 1500 行以内(测试另计)

## 10. 开放问题

- 无。(GitHub Projects 看板、调度员的外部备份心跳、把已有脚本里的仓库名抽进配置,都留给以后。)
