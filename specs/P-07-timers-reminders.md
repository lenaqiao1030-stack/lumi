# P-07 定时与提醒:定时器、顶部提醒条、不补跑与演示快进

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 4 节 N2(UC-03)、第 8 节「不在线时错过的到点不补」;技术文档 v4 第 5.2、5.4 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-06
- 推荐模型:grok-4.7

## 1. 背景与目标

到点的事都由定时器负责:提醒你的待办、追踪每天查一次、事前写速览、每周的岗位清单、每天的早报、建议清理和过期询问。本 spec 搭好定时器本身,并做完其中最简单的两种:**一次性待办的提醒**和**重复待办的提醒**(顶部提醒条与「完成这次」)。其他种类由各自的 spec 往定时器里登记。

产品规则(PRD 已定):

- 顶部提醒条只放你自己定的提醒;影响安排的变化不放这里(进「待确认」)
- **Lumi 不在线时错过的到点一律不补**:关机或没开服务期间到点的提醒不会在开机后补发,只等下一个到点
- 演示快进例外:快进时中间的每个到点都按顺序走一遍(快进 4 天就有 4 天的提醒和追踪)
- 演示工具不出现在产品界面里,只在 `/demo`

## 2. 范围

做:

- `src/pa/timers.ts`:到点种类登记表、计算某个时间窗里的全部到点、扫描循环
- 本 spec 登记两种到点:remind、repeat
- 工作循环处理 `timer_due`(remind、repeat)、`repeat_tick`、`notice_dismiss`、`clock`
- 看板顶部提醒条;`/demo` 的三个时钟按钮

不做(明确写出):

- watch、brief、list、briefing、trim、overdue、goal_due 七种到点的处理(P-10、P-11、P-12、P-13 登记)
- 系统通知、声音、邮件
- 常驻云端运行(以后再说)

## 3. 接口与数据结构

### 3.1 定时器 `src/pa/timers.ts`

```ts
interface DuePoint { kind: TimerKind; targetId: string | null; scheduledFor: string }  // 与 P-03 的 timer_due payload 相同
interface TimerSource {
  kind: TimerKind;
  // 返回 (fromMs, toMs] 时间窗里这个种类的全部到点,按时间排序;只读数据,不写
  due(data: TimerData, fromMs: number, toMs: number, rules: Rules): DuePoint[];
}
interface TimerData { todos: Todo[]; goals: Goal[]; watches: Watch[]; settings: Settings; /* 后续 spec 可加字段 */ }
function duePoints(sources: TimerSource[], data, fromMs, toMs, rules): DuePoint[];   // 合并、按 scheduledFor 排序、同时刻按 kind 字母序
function createScanner(ctx): { start(): void; stop(): void; scanOnce(): void };
```

**扫描循环**(在 `pnpm lumi serve` 里启动):

- 每 `rules.timers.scanSeconds` 秒扫一次;记住上次扫描到的时刻 `lastScanMs`(只在内存里)
- 服务启动时 `lastScanMs = now − 2 × scanSeconds`,所以关机期间的到点一个都不会算进来
- 每次扫描:窗口为 `(lastScanMs, nowMs]`;窗口里计划时间早于 `nowMs − 2 × scanSeconds` 的到点**直接丢弃**(不进收件箱);其余每个到点入队一条 `timer_due`,dedupeKey 用 P-03 的 `timerDedupeKey`;然后 `lastScanMs = nowMs` 并 `kick()`
- 时间一律取演示时钟(`clock.now()`)

**演示快进**(工作循环处理 `clock` 事件时):

- `plus_day`:把时钟偏移加 24 小时;然后对窗口 `(旧 now, 新 now]` 按时间顺序**逐个**处理每个到点(不经过丢弃规则),每处理一个到点前先把「当前时间」视为该到点的计划时间;处理完把扫描器的 `lastScanMs` 设为新 now
- `next_due`:找出 now 之后最近的一个到点(看 30 天以内),把偏移推到它的计划时间,然后同上处理这一个到点;30 天内没有到点时不动
- `reset`:偏移归零,`lastScanMs` 设为新 now,不处理任何到点
- 快进时处理到点的方式与正常到点完全相同(调用同一个处理函数),只是不经过收件箱排队,而是在 clock 事件里同步逐个执行;用到长任务的到点(后续 spec)照常启动长任务

### 3.2 两种提醒

**remind**(一次性待办):

- 对 status open、kind once、date 非 null、remind 不是 none 的待办,计划时间:
  - same_day_0800:date 当天 08:00
  - hour_before:date + time 前 60 分钟;没有 time 时当作当天 08:00
  - prev_day_2000:date 前一天 20:00
- targetId 为待办编号;处理时待办已不是 open 则不做事
- 处理:新建一条 Notice(kind remind,title = `「<待办标题>」 · <时间标签>`,时间标签用 P-05 的 `timeLabel` 在计划时间那一刻算;没有时间标签时只写「<待办标题>」)

**repeat**(重复待办):

- 对 status open、kind repeat 的待办,在每个计划日的每个时点(P-05 的 `repeatSlots`)各一个到点
- 处理:这条待办之前未关闭的 repeat 提醒全部自动关闭(dismissedAt = 计划时间);今天已达成时不出新提醒;否则新建 Notice(kind repeat,title = `该做「<待办标题>」了`)

### 3.3 工作循环

| 事件 | 处理 |
| --- | --- |
| `timer_due`(remind / repeat) | 见 3.2;其他 kind 在后续 spec 实现前:标 done,不做事 |
| `repeat_tick` | 待办 repeatLog:日期不是今天时改为 `{ 今天, 1 }`,否则 count + 1;带 noticeId 时把那条提醒关闭;写 lastTouchedAt |
| `notice_dismiss` | dismissedAt = now |
| `clock` | 见 3.1 |

### 3.4 页面

**看板顶部提醒条**(填 P-04 的「提醒」占位,在所有区块最上面):

- 显示今天创建、未关闭的提醒,新的在上,最多 3 条;没有时整块不显示
- 每条:灰字「提醒」、title、repeat 提醒多一个主按钮「完成这次」(`POST /todos/:id/tick`,带 noticeId)、一个关闭按钮(`POST /notices/:id/dismiss`,`aria-label="关闭提醒"`)
- 只在看板显示

**`/demo` 加三个按钮**(在「现在生成早报」上面):「快进 1 天」(plus_day)、「跳到下一个到点」(next_due)、「回到现在」(reset),都是 `POST /clock`(字段 action),跳回 `/demo`;页面上方的演示时间随之变化

| 路由 | 事件 |
| --- | --- |
| `POST /todos/:id/tick`(可选 noticeId) | repeat_tick |
| `POST /notices/:id/dismiss` | notice_dismiss |
| `POST /clock`(action) | clock |

## 4. 验收标准

- AC-1:`duePoints` 对一条 12-16 10:00、提醒 same_day_0800 的待办,在窗口 (12-16 07:59, 12-16 08:00] 返回一个 remind 到点,在 (12-16 08:00, 12-16 09:00] 返回空;hour_before 与 prev_day_2000 的计划时间正确;只有日期的 hour_before 为当天 08:00
- AC-2:重复待办 60 分钟 09:00–18:00 工作日,周一窗口 (08:00, 12:00] 返回 09:00、10:00、11:00、12:00 四个到点;周六返回空
- AC-3:扫描器启动时间为 10:00:30、扫描间隔 30 秒,10:00 的到点不入队(不补);10:01:00 的到点在 10:01:00 那次扫描入队
- AC-4:扫描器停 10 分钟后恢复(模拟进程卡住),窗口里早于 now − 60 秒的到点被丢弃,其余入队
- AC-5:同一个到点被两次扫描到时,收件箱只有一条 timer_due
- AC-6:remind 到点生成 Notice,title 为「「Northwind 面试」 · 今天 10:00」;待办已完成时不生成
- AC-7:repeat 到点生成「该做「起来活动、喝水」了」,并关闭同一待办上一条未关闭的 repeat 提醒;今天已达成时不生成
- AC-8:`repeat_tick` 让今天的 count + 1,跨天后从 1 开始;带 noticeId 时那条提醒被关闭
- AC-9:看板提醒条只显示今天、未关闭的提醒,最多 3 条;repeat 提醒有「完成这次」,remind 提醒没有;关闭后不再显示;没有提醒时不出现提醒条
- AC-10:`plus_day` 把演示时间推后 24 小时,并按时间顺序处理中间的全部到点(用「60 分钟、09:00–18:00、工作日」的重复待办验证:从周五 12:00 连按 3 次快进到周一 12:00,生成的提醒依次是周五 13:00–17:00 与周一 09:00–12:00 共 9 条,其中只有周一 12:00 那条未关闭)
- AC-11:`next_due` 跳到最近的到点并处理它;30 天内没有到点时时间不变
- AC-12:`reset` 后演示时间等于真实时间,不处理任何到点
- AC-13:`/demo` 有「快进 1 天」「跳到下一个到点」「回到现在」「现在生成早报」四个按钮;看板、追踪、关于页都没有这些按钮,也没有「演示」二字
- AC-14:后续种类在登记前收到的 timer_due 被标 done,数据不变
- AC-15:src/pa/timers.ts 不引用模型、不发网络请求(边界测试覆盖)

## 5. 测试要求

- 单元测试(禁止真实模型、网络、真实端口与真实计时器):`tests/pa/timers.test.ts`、`tests/pa/worker.test.ts`(只加测试)、`tests/server/**`(只加测试)、`tests/cli/serve.test.ts`(只加测试);扫描器用注入的时钟和手动 `scanOnce`
- 测试名以 AC 编号开头;已有测试不得修改或删除

## 6. 涉及文件与依赖

允许新增或修改的文件:`src/pa/timers.ts`(新增)、`src/pa/index.ts`(只加导出)、`src/pa/worker.ts`、`src/pa/clock.ts`(只限加读写偏移的小函数,已有导出行为不变)、`src/server/**`、`src/cli/serve.ts`、第 5 节的测试文件

允许新增的依赖:无

明确禁止修改的文件:`src/schemas/`、`src/store/`、`src/pa/` 中其他已有文件、`src/page/`、`src/daily/`、`src/agent/`、`src/tools/`、`src/model/`、`src/eval/`、`evals/`、`.github/`、`.cursor/`、`specs/`、`AGENTS.md`、`docs/`、任何 `.env*`

## 7. 非功能要求

- 一次扫描(不含长任务)在 100 毫秒内完成(100 条待办)
- 约 350 行(测试另计)

## 8. 发布、回滚与线上核实判据

- 发布:合并后执行 `pnpm lumi serve`,打开 `http://127.0.0.1:4173/demo`,点「跳到下一个到点」,再回到看板:顶部出现一条提醒;如果是「起来活动、喝水」,点「完成这次」后待办行的进度从 0/9 变成 1/9。最后在 `/demo` 点「回到现在」
- 核实:Claude 读 `data/notices.json` 与 `data/events.json`,确认每个到点只有一条 timer_due
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围
- 回执完整

## 10. 开放问题

- 无(12-10 项目负责人定:提醒条用 3.2 的两句模板,不让模型写)
