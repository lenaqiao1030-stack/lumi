# P-23 确认后第一次检查：对话里显示步骤

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 5.0.10 节(进度反馈)、第 7.1 节演示第 2 步;specs/P-21-watch-check.md 第 3.3 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-21
- 推荐模型:grok-4.7

## 1. 背景与目标

P-21 让确认复述卡、目标卡、追踪卡后马上查一次，但对话页只在对话回复时显示「Lumi 正在想…」,检查进行中什么都看不到。演示第 2 步要的「马上开始第一次追踪并显示进度」还不满足。

本 spec 在对话页那张已确认的卡片下面，按步骤显示这次检查走到哪了，查完显示结果。用户 12-13 定:

- 要显示的是 Lumi 做到哪一步，不是模型的思考过程;一律用固定文案，不显示模型原话
- 只在你可能在等的时候显示：确认卡片后的第一次检查。每天 09:00 的检查、重试、速览、清单都不显示进度(PRD 5.0.10)
- 步骤按阶段分：翻资料(已看了几个网页)→ 比对有没有新变化 → 核对来源 → 结果。不列出每次搜索的关键词和每个网页(要改研究员，以后再说)
- 只显示在对话页;待办详情、追踪页不加
- 用现有的 2 秒自动刷新，不加脚本

## 2. 范围

做:

- `src/pa/worker.ts`:处理 `job_progress` 事件;开始检查时把进度回调交给注入的 `runCheck`
- `src/cli/serve.ts`:注入的 `runCheck` 把进度回调接到 P-08 流水线的 `onProgress`
- `src/pa/check-steps.ts`(新):纯函数，算一张卡片下的步骤
- `src/server/pages/chat.ts`、`src/server/handler.ts`、`src/server/copy.ts`:卡片下的步骤块、自动刷新条件、文案

不做(明确写出):

- 每天到点的检查、60 分钟重试、速览和清单的进度(不显示)
- 列出搜索关键词、读过的网页地址;改研究员、流水线、判断的提示词
- 待办详情、追踪页、看板上的进度
- 对话侧栏、前端脚本(以后和前端一起讨论)

## 3. 接口与数据结构

### 3.1 进度事件(`src/pa/worker.ts`)

`job_progress {jobId, stage, pagesRead}`(P-03 已定义 schema,现在工作循环不支持):

- 这个 Job 存在、是你的、status = running → `progress = {stage, pagesRead: max(原 pagesRead, 新 pagesRead)}`;事件标为完成
- 其他情况(Job 不存在、不是你的、已 done 或 failed)→ 数据不变，事件标为完成(不标失败)

### 3.2 把进度回调交给检查

- P-21 中工作循环注入的 `runCheck` 函数类型加一个可选的第二个参数 `hooks?: { onProgress?: (p: { stage: "search" | "write" | "verify"; pagesRead: number }) => void }`
- 工作循环开始一次检查(P-21 第 3.3 节「开始检查」)时传 `hooks.onProgress`:每次回调都按 `job_done` 的同样方式入队一条 `job_progress {jobId: 这次的 Job, stage, pagesRead}`;回调里出错不影响检查
- `src/cli/serve.ts` 装配的 `runCheck` 同样加可选参数 `hooks`:默认路径把 `hooks.onProgress` 放进传给 `src/assistant/check.ts` 的 `runCheck(item, deps)` 的 `deps.onProgress`(P-08 的 `runResearchPipeline` 已经在读到网页、开始写作、开始核对时调用它);测试注入的 runCheck(`readInjectedRunCheck`)存在时，调用它时把 `hooks` 作为第二个参数原样传过去
- 没传 hooks 时行为与 P-21 完全相同

### 3.3 算步骤(`src/pa/check-steps.ts`)

```ts
export type StepState = "done" | "doing";
export interface CheckStep { state: StepState; text: string }
export interface CheckStepsView { steps: CheckStep[]; live: boolean } // live = 还需要自动刷新
export function firstCheckSteps(
  watch: Watch,
  jobs: readonly Job[],
  runs: readonly Run[],
  now: Date,
  waitMinutes: number,           // 固定传 10
): CheckStepsView | null;
```

「第一次检查的 Job」= `kind = "check"`、`targetId = watch.id`、`startedAt ≥ watch.createdAt` 的 Job 里 startedAt 最早的一个。

| 情况 | steps | live |
| --- | --- | --- |
| 没有这样的 Job,追踪 active,且 `now − watch.createdAt ≤ waitMinutes` 分钟 | `[doing: 准备]` | true |
| 没有这样的 Job,其他情况(追踪已结束、超过等待时间) | 返回 null | — |
| Job running,stage = search | `[doing: 翻资料(N)]` | true |
| Job running,stage = write | `[done: 看过(N), doing: 比对]` | true |
| Job running,stage = verify | `[done: 看过(N), done: 比对过, doing: 核对]` | true |
| Job done,有 jobId = 这个 Job 的 Run | `[done: 看过(N), done: 结果]` | false |
| Job failed,或 done 但没有对应 Run | `[done: 看过(N), done: 没查成]` | false |

- N = Job 的 `progress.pagesRead`;「看过(N)」在 N = 0 时省掉这一步
- 「结果」= P-10 的 `latestLine([这条 Run], now)`(没查成、没有新消息、有新消息三种文字都由它给)
- 「没查成」= `COPY.watchDayLine(今天或对应日期, COPY.watchMissedLine)`,写法和 `latestLine` 对 failed Run 的输出相同

### 3.4 对话页

- 对 status = confirmed、kind 为 todo / goal / watch 的卡片：取 `resultIds` 里以 `w_` 开头的追踪编号，追踪存在且是你的，就用 `firstCheckSteps` 算步骤;结果非 null 时，在卡片最后(「查看 ›」那行之后)输出步骤块
- 步骤块:`<ol class="steps">`,每一步一个 `<li>`,done 带 `class="step-done"`,doing 带 `class="step-doing"`;不用 ✓ 之类的符号，不显示还没开始的步骤
- 自动刷新：现在只在有 running 的 chat Job 时 2 秒刷新;改为「有 running 的 chat Job,或页面上任一步骤块 live = true」时 2 秒刷新
- `src/server/handler.ts` 给对话页多传 jobs、runs(读 `jobs.json`、`runs.json`)
- 样式：只在 `theme.ts` 加 `.steps`、`.step-done`(颜色用 `var(--color-muted)`)、`.step-doing` 三条最朴素的规则，不照原型

### 3.5 文案(`src/server/copy.ts`)

| 步骤 | 文字 |
| --- | --- |
| 准备 | Lumi 准备去查了… |
| 翻资料(N) | N = 0:Lumi 正在到处翻资料…;N > 0:Lumi 正在到处翻资料… 已看了 N 个网页 |
| 看过(N) | 看了 N 个网页 |
| 比对 | Lumi 正在比对有没有新变化… |
| 比对过 | 比对过了 |
| 核对 | Lumi 正在一条条核对来源… |

全角标点;不出现「稍等」「请稍候」「加载中」「请耐心等待」。

## 4. 验收标准

每条都必须可测试，编号唯一，测试名以编号开头。模型一律用假模型或注入的假 `runCheck`。

**进度事件**

- AC-1:running 的 check Job 收到 `job_progress {stage: "write", pagesRead: 3}` → progress 变为 write / 3;再收到 pagesRead = 1 的 → pagesRead 仍为 3;事件都标为完成
- AC-2:`job_progress` 指向不存在的 Job、别人的 Job、已 done 的 Job、已 failed 的 Job:jobs.json 不变，事件标为完成而不是失败
- AC-3:工作循环开始检查时，注入的假 `runCheck` 收到的第二个参数里有 `onProgress`;假 `runCheck` 调用 `onProgress({stage: "search", pagesRead: 2})` 后，收件箱多一条 `job_progress`,jobId 是这次的 Job;处理后 Job 的 progress 为 search / 2
- AC-4:假 `runCheck` 在 `onProgress` 里抛异常时，检查照常结束，写出 Run
- AC-5:serve 装配的 `runCheck` 收到 hooks 时，测试注入的假 runCheck 收到的第二个参数就是这个 hooks;不传 hooks 时第二个参数为 undefined,检查照常完成

**算步骤**

- AC-6:没有 Job、追踪 active、追踪 5 分钟前建 → `[doing「Lumi 准备去查了…」]`,live = true;追踪 11 分钟前建 → null;追踪已结束 → null
- AC-7:running Job 的 stage 为 search(pagesRead 0、2)、write(pagesRead 3)、verify(pagesRead 3)时，步骤与文字按 3.3 表、3.5 表输出，live = true;pagesRead = 0 时没有「看了 N 个网页」这一步
- AC-8:Job done 且有对应 Run:outcome = no_change → 最后一步是「今天：翻了一圈，暂时没有新消息。」;outcome = relevant、body「面试改到 12月18日 [s1]」→ 最后一步是「今天：面试改到 12月18日」;live = false
- AC-9:Job failed、或 done 但没有对应 Run → 最后一步是「今天：这次没查成，晚点我再去翻翻。」,live = false
- AC-10:同一追踪有两条 check Job(第一次和 60 分钟后的重试)时，只按 startedAt 最早的那条算;startedAt 早于 watch.createdAt 的 Job 不算

**对话页**

- AC-11:确认后的复述卡(resultIds 含追踪编号)在 Job running、stage = write 时，卡片后面有 `<ol class="steps">`,两项 `<li>`,第一项 `class="step-done"`、第二项 `class="step-doing"` 且文字为「Lumi 正在比对有没有新变化…」;页面带 2 秒刷新
- AC-12:目标卡、追踪卡确认后同样显示步骤块;pending、declined 的卡片，没有追踪的复述卡，自动添加告知(auto_watch)都不显示步骤块
- AC-13:所有步骤块 live = false 且没有 running 的 chat Job 时，页面不带刷新;有 running 的 chat Job 时照旧带刷新(P-09 AC-20 不变)
- AC-14:步骤块里的结果文字经过转义(body 含 `<b>` 时页面里只出现转义后的文本)
- AC-15:copy.ts 新增文案通过 P-04 的扫描测试(全角标点、无「稍等」等词);页面仍不含 `<script`

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/pa/check-steps.test.ts`、`tests/pa/worker-progress.test.ts`、`tests/server/chat-steps.test.ts`、`tests/cli/serve-progress.test.ts`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试:`tests/pa/worker.test.ts` 中把 `job_progress` 当作「暂不支持的事件类型」的断言(现在约第 271–307 行),改成断言本 spec 的新行为，或换成另一个仍不支持的事件;断言 `/chat` 刷新条件只看 chat Job 的断言(允许多出本 spec 的条件);其余已有测试不改
- 评测集：不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 新增 `src/pa/check-steps.ts`
- 修改 `src/pa/worker.ts`(只加 job_progress 处理和给 runCheck 传 hooks)、`src/cli/serve.ts`(只改 runCheck 装配与 readInjectedRunCheck 的类型)、`src/server/pages/chat.ts`、`src/server/handler.ts`(只给对话页多传 jobs、runs)、`src/server/copy.ts`、`src/server/theme.ts`(只加 3.4 的三条规则)
- 第 5 节列出的新增测试与授权修改的已有测试

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/assistant/**`、`src/schemas/**`、`src/store/**`、`src/pa/` 下除 worker.ts、新增 check-steps.ts 外的文件、`src/server/pages/` 下除 chat.ts 外的文件、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 页面仍然没有脚本,CSP 不变
- 进度只写 Job 的 stage 和 pagesRead,不写查询内容、网页地址和模型输出
- 改动预计 350 行(源码约 150 行)

## 8. 发布、回滚与线上核实判据

合并后用户本机核实(需要和 `pnpm lumi daily` 一样的环境变量):

1. `git pull`,`pnpm lumi serve`,打开 http://127.0.0.1:4173/chat
2. 说「下周三 14:00 Northwind 二面，帮我盯着他们的招聘页」,在复述卡上点「加入待办」
3. 预期：卡片下面先出现「Lumi 准备去查了…」或「Lumi 正在到处翻资料…」,几秒后数字变成「已看了 N 个网页」,接着依次出现「Lumi 正在比对有没有新变化…」「Lumi 正在一条条核对来源…」;1–3 分钟后变成「看了 N 个网页」和一行结果(「今天：…」),页面停止自动刷新
4. 页面上不出现任何英文阶段名、模型原话或网页地址

回滚:revert 本 PR;不涉及数据结构变化。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内，仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无
