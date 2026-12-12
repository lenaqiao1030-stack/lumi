# P-09 对话最小闭环:长任务、对话页、目标卡与复述卡

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 5.1 节(A1)、第 5.0.10 节(对话进度)、第 7.1 节演示第 1–3 步;技术文档 v4 第 3、4、6.5、6.7、7.1 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-07、P-17
- 推荐模型:grok-4.7

## 1. 背景与目标

到 P-08 为止，界面上还没有任何办法新建目标和待办(P-05~P-07 用演示数据验收)。本 spec 做对话的最小闭环：你在对话页说一句话 → Lumi 用一次助理调用回复，必要时附一张卡 → 你点卡上的主按钮，代码才建出目标或待办。合并后能走 PRD 7.1 演示的第 1–3 步：一句话建目标、一句话建待办(并挂上追踪)、让它发邮件时诚实拒绝。

已定的规则(写 spec 时确认):

- 对话 = 一次助理调用(P-08 `runAssistant`,P-17 自动带输出格式),不是循环，不调研究员
- 卡片只有两种：目标确认卡(goal)、复述卡(todo)。追踪卡、修改卡、进展卡、自动添加追踪、带上下文进入在 P-18;记忆提议、记住、忘掉、编辑「关于你」在 P-19
- 卡片只能整张确认或暂不，不能在卡上改字段;要改就在对话里再说一句，Lumi 出一张新卡
- 只建一次性待办;重复待办(如「每小时喝水」)以后再说
- 新建的追踪 `nextCheckAt` 排到下一个 `watch.checkAt`(默认 09:00);「确认后马上查一次」和追踪执行在 P-10
- `assistant.timeoutSec` 默认值从 30 改为 60(12-12 实测：这个模型写约 120 字的 JSON 要 17–26 秒;对话的上下文更长)
- 同一时间只跑一个对话长任务;Lumi 回复前输入框不显示
- 本 spec 第一次用 jobs.json:建立长任务的通用生命周期(建 Job、job_done、服务重启收尾)。进度事件 job_progress 与每天 token 上限在 P-10 做

## 2. 范围

做:

- `src/schemas/chat.ts`:对话输出 schema(本 spec 的子集)
- `src/pa/jobs.ts`:长任务记录的纯函数
- `src/pa/chat.ts`:装配对话输入、按卡片建对象的纯函数
- `src/pa/worker.ts`:处理 `chat_send`、`card_confirm`、`card_decline`、`job_done`(chat);启动时收尾未结束的 Job
- `src/assistant/chat.ts`:`runChat`(装配上下文、调用 `runAssistant`)
- `src/server/pages/chat.ts`、`src/server/pages/layout.ts`、`src/server/handler.ts`、`src/server/copy.ts`:对话页、三个 POST 路由、文案
- `src/cli/serve.ts`:把 `runChat` 接进工作循环，并为每个 Job 写 trace 文件
- `src/pa/rules.ts`:`assistant.timeoutSec` 默认 60

不做(明确写出):

- 追踪卡、修改卡 F、进展卡 R 与「怎么样了」Q、自动添加追踪、`?ctx=` 带上下文进入(P-18)
- 记忆提议 U / U2、「记住…」「忘掉…」、关于 Lumi 页编辑(P-19)
- 卡片上改字段(`card_confirm.edits` 本 spec 一律忽略)
- 重复待办、目标拆解、推荐新待办
- 追踪执行、`job_progress`、每天 token 上限、第一次对话的示例胶囊
- 改动看板、待办详情、目标详情页面(新建的对象由它们现有的代码显示)

## 3. 接口与数据结构

### 3.1 对话输出 `src/schemas/chat.ts`

```ts
const draftGoalSchema = z.strictObject({
  kind: z.literal("goal"),
  title: z.string().min(1).max(40),
  deadline: dateSchema.nullable(),                          // YYYY-MM-DD
  context: z.array(z.strictObject({
    label: z.string().min(1).max(6),
    text: z.string().min(1).max(60),
  })).max(5),
  withGoalWatch: z.string().min(1).max(80).nullable(),      // 随目标的追踪内容
});
const draftTodoSchema = z.strictObject({
  kind: z.literal("todo"),
  title: z.string().min(1).max(60),
  date: dateSchema.nullable(),
  time: clockTimeSchema.nullable(),                         // HH:MM
  remind: z.enum(["same_day_0800", "hour_before", "prev_day_2000", "none"]),
  goalId: z.string().nullable(),
  watchQuery: z.string().min(1).max(80).nullable(),         // 交给 Lumi 追踪的内容
});
export const chatOutputSchema = z.strictObject({
  reply: z.string().min(1).max(300),
  intent: z.enum(["goal", "todo", "answer", "refuse"]),
  card: z.union([draftGoalSchema, draftTodoSchema]).nullable(),
}).refine(/* intent=goal ⇔ card.kind=goal;intent=todo ⇔ card.kind=todo;answer/refuse ⇔ card=null */);
export type ChatOutput = z.infer<typeof chatOutputSchema>;
```

`dateSchema` 复用 `src/schemas/report.ts` 已导出的;`clockTimeSchema` 在 chat.ts 里按同样的正则 `^([01]\d|2[0-3]):[0-5]\d$` 定义一份(不改 pa.ts)。从 `src/schemas/index.ts` 导出。

### 3.2 长任务记录 `src/pa/jobs.ts`

纯函数，不读写文件:

- `newChatJob(id, userId, messageId, now)`:返回 Job `{kind: "chat", status: "running", progress: {stage: "write", pagesRead: 0}, messageId, targetId: null, attempt: 1, startedAt: now, endedAt: null, tokens: 0}`
- `finishJob(job, ok, tokens, now)`:`status` = ok ? done : failed;`progress.stage` 同步为 done / failed;写 `endedAt`、`tokens`。已结束的 Job 原样返回
- `staleJobs(jobs, userId)`:返回 `status = running` 的 Job

### 3.3 对话输入 `src/pa/chat.ts`

```ts
interface ChatJobInput {
  jobId: string;
  today: string;              // 本地日期 YYYY-MM-DD
  weekday: string;            // 周一…周日
  text: string;               // 你这次说的话
  aboutYou: string;
  memory: { text: string; updatedAt: string }[];
  history: { role: "user" | "lumi"; text: string }[];
  goals: { id: string; title: string; deadline: string | null; context: { label: string; text: string }[] }[];
  todos: { id: string; title: string; date: string | null; time: string | null; goalId: string | null }[];
}
function buildChatInput(data, newMessage, jobId, rules, now): ChatJobInput;
```

- `goals` = 你的 active 目标;`todos` = 你的 open 待办，按 order,最多 50 条
- `history` = 新消息之前最近的 `rules.assistant.historyMessages` 条你的消息，旧的在前;带卡片的 Lumi 消息在 text 后追加「(卡片:目标「标题」已确认)」这类一句，状态写 待确认 / 已确认 / 已暂不
- 时间用 `ctx.clock.now()`(演示快进时是演示时间)

### 3.4 对话调用 `src/assistant/chat.ts`

```ts
type ChatResult =
  | { ok: true; output: ChatOutput; tokens: number }
  | { ok: false; error: string; tokens: number };
function runChat(input: ChatJobInput, deps: CallDeps): Promise<ChatResult>;
```

- `buildContext({role: "assistant", aboutYou, memory, entry: null, goalContext, history, research: [], task, ...})`:
  - `goalContext` = 每个 active 目标的每条情况，label 写「目标「标题」· 原 label」
  - `task` = 「今天是 2026-12-12(周六)。」+ 进行中的目标列表(编号、标题、期限)+ 进行中的待办列表(编号、标题、日期时间、所属目标编号)+「你这次说的话:」+ text
- `rolePrompt` 固定写在 chat.ts,至少包含这些规则(各一句):
  1. 你是 Lumi,用户的私人助理;回复用中文，简短，不用感叹号和 emoji
  2. 用户说出想达成的阶段结果 → intent=goal,出目标确认卡;不替用户拆解目标
  3. 用户说出自己要做的一件事 → intent=todo,出复述卡;待办标题只能来自用户这句话，不推荐、不补充用户没说的事
  4. 日期按「今天」换算成 YYYY-MM-DD,时间写 HH:MM;没说就填 null
  5. goalId 只能填进行中目标列表里的编号，否则填 null
  6. 能替用户盯的外部信息(如公司招聘页、发布会日期)写进 watchQuery / withGoalWatch;健康、钱、感情相关不写
  7. 发邮件、发消息、打电话、下单、付款这类做不到的事 → intent=refuse,在 reply 里直说做不到，并给一个能做的替代(如记成待办或提醒)
  8. 其余情况 intent=answer,只回复
- 调 `runAssistant(context, chatOutputSchema, deps)`;成功返回 `{ok: true, output, tokens}`,失败返回 `{ok: false, error: reason + 详情, tokens}`;tokens = inputTokens + outputTokens
- 不写文件、不读环境变量(沿用 P-08 AC-30 的边界)

### 3.5 工作循环

工作循环的上下文加一个可选注入:`runChat?: (input: ChatJobInput) => Promise<ChatResult>`。

**chat_send {text, context}**(本 spec 忽略 context):

1. 已有 running 的 chat Job:事件标为完成，什么都不写(页面上这时没有输入框，只会是重复提交)
2. 写你的 Message:`{role: "user", text, context: null, card: null, jobId, createdAt}`
3. 写 Job(`newChatJob`,messageId = 这条消息)
4. 用 `buildChatInput` 装配，调用 `ctx.runChat`;没有注入或同步抛错，按失败处理(error「未配置对话」或异常原文)
5. 结果回来后入队 `job_done {job: "chat", jobId, ok, result: {output?, tokens}, error}`,和 P-02 晨会长任务一样晚两个微任务入队、入队失败写 stderr

**job_done(chat)**:

1. Job 不存在或已结束：事件标为完成，不改数据
2. `finishJob`
3. 成功时用 `chatOutputSchema` 再校验一次 `result.output`,并做两处代码修正:`card.goalId` 不是你的 active 目标就改成 null;待办 `date` 为 null 时 `time` 改为 null、`remind` 改为 none;`time` 为 null 且 `remind = hour_before` 时 `remind` 改为 same_day_0800
4. 写 Lumi 的 Message:`text = reply`,`card` = 有卡片时 `{kind, status: "pending", data: 修正后的卡片, resultIds: []}`,`jobId`
5. 失败(或第 3 步校验不过):写 Lumi 的 Message,`text` =「这句我没想明白，卡住了。」,`card: null`

**card_confirm {messageId, edits}**(`edits` 忽略):

- 消息不存在、不是 Lumi 的、没有卡片或卡片不是 pending:事件标为完成，不改数据
- goal 卡:新建 Goal `{title, deadline, status: "active", context: 卡上每条转成 {id: 新 k_ 编号, label, text, sourceMessageId: messageId, updatedAt: now}, endedAt: null, sourceMessageId: messageId, createdAt: now}`;`withGoalWatch` 非空时再建 Watch `{query, source: "with_goal", todoId: null, goalId, reason: null, until: null, nextCheckAt: 下一个 checkAt, status: "active", endReason: null, endedAt: null}`
- todo 卡：先按 3.5 第 3 步的规则再修正一次(goalId 此刻不再 active 就置 null);新建 Todo `{kind: "once", title, date, time, remind, repeat: null, repeatLog: null, goalId, order: 现有最大 order + 1(没有则 0), status: "open", doneAt: null, deletedAt: null, lastTouchedAt: now, trimAsked: false, sourceMessageId: messageId, createdAt: now}`;`watchQuery` 非空时再建 Watch `{query, source: "with_todo", todoId, goalId: null, reason: null, until: 待办 date ?? 今天 + watch.defaultDays 天, nextCheckAt: 下一个 checkAt, ...}`
- 卡片改为 `status: "confirmed"`,`resultIds` = 新建对象的编号(目标或待办在前，追踪在后)
- 「下一个 checkAt」= 今天的 `watch.checkAt`(本地时间)若还没到，否则明天的

**card_decline {messageId}**:pending 卡片改为 `declined`,不建任何对象;其余情况事件标为完成、不改数据。

**启动收尾**:工作循环 `start()` 时，把 jobs.json 里你的 running Job 全部改为 failed(endedAt = now);其中 chat Job 再写一条 Lumi 消息「这句我没想明白，卡住了。」。

### 3.6 对话页 `GET /chat`

- 顶部:「← 看板」链接、标题(沿用 `COPY.chatTitle`)
- 没有任何消息时，显示 Lumi 的开场一句「最近在忙什么？或者这阵子最想做成的一件事。」(只显示，不存消息、不进模型)
- 消息：最近 50 条，旧的在上;你的消息和 Lumi 的消息用不同的类名区分(样式用最朴素的默认样式，不照原型 CSS)
- 卡片(在所属 Lumi 消息下面，字段名和按钮文字写死在 copy.ts):

| 卡片 | 正文 | pending 时的按钮 | 确认后 | 暂不后 |
| --- | --- | --- | --- | --- |
| 目标确认卡 | 「目标」标题;期限(没有写「不设期限」);「我记下的情况」每条「label:text」;有 withGoalWatch 时「我会追踪：…」 | 主「确认」、次「暂不」 | 「已记下目标」+「查看 ›」链到 /goals/编号 | 「没有记下」 |
| 复述卡 | 「你要做」标题 + 时间(按现有时间标签规则，没有就不写);「关联目标」目标标题(有才显示);有 watchQuery 时「交给 Lumi」+「追踪：…」 | 主「加入待办」、次「暂不」 | 「已加入待办」+「查看 ›」链到 /todos/编号 | 「没有加入」 |

- 有 running 的 chat Job 时:最后显示一行 Lumi 的状态，从 Job.startedAt 起未满 `assistant.slowHintSec` 秒写「Lumi 正在想…」,满了写「Lumi 正在苦思冥想…」;页面每 2 秒自动刷新;不显示输入框
- 没有 running 的 chat Job 时：底部一个表单：多行输入框(1–500 字)+ 主按钮「发送」;页面不自动刷新
- `layout.ts` 的 `refresh` 改为可传秒数(现有的 `true` 仍是 15 秒，不改变已有页面)

### 3.7 POST 路由

沿用 P-04 的 Host / Origin / CSRF / nonce 校验和 303 跳转:

| 地址 | 表单字段 | 事件 | 跳回 |
| --- | --- | --- | --- |
| POST /chat | text、nonce | `chat_send {text: 去掉首尾空白, context: null}`;空或超过 500 字返回 400 | /chat |
| POST /cards/:messageId/confirm | nonce | `card_confirm {messageId, edits: null}` | /chat |
| POST /cards/:messageId/decline | nonce | `card_decline {messageId}` | /chat |

`:messageId` 不符合 `c_` 编号格式返回 404。

### 3.8 serve 接线与 trace

- `src/cli/serve.ts` 用现有模型配置(和 `pnpm lumi daily` 相同的环境变量)建 ModelClient,注入 `runChat = input => runChat(input, {model, rules, trace: 写 data/traces/<jobId>.jsonl 的 sink, now})`;trace 行写入前用现有脱敏去掉密钥
- 环境变量不全时 serve 照常启动，不注入 `runChat`(对话会显示「这句我没想明白，卡住了。」,stderr 写一行原因)

### 3.9 规则默认值

`src/pa/rules.ts` 的 `DEFAULT_RULES.assistant.timeoutSec` 改为 60。

## 4. 验收标准

每条都必须可测试，编号唯一，测试名以编号开头。模型一律用假模型或注入的假 `runChat`。

**对话输出与调用**

- AC-1:`chatOutputSchema`:intent=goal 配 goal 卡、intent=todo 配 todo 卡、answer / refuse 配 null 都合格;intent 与卡片不配(如 todo 配 null、answer 配卡)不合格;reply 超过 300 字不合格
- AC-2:`runChat` 发出的请求里,system 含「不推荐」和「做不到」两个词(规则 3、7);user 含今天日期和周几、每个进行中目标的编号、每个进行中待办的编号、你这次说的话
- AC-3:`runChat` 在假模型返回合格 JSON 时返回 `{ok: true, output}`;返回两次不合格 JSON 时返回 `{ok: false}` 且 error 非空
- AC-4:`buildChatInput`:history 只含新消息之前最近 `historyMessages` 条且旧的在前;带卡片的 Lumi 消息附「(卡片:…)」一句;todos 只含 open 的且最多 50 条;goals 只含 active 的

**工作循环**

- AC-5:`chat_send` 后 messages.json 多一条你的消息、jobs.json 多一条 running 的 chat Job(messageId 指向这条消息),假 `runChat` 收到的 input.text 等于你说的话
- AC-6:假 `runChat` 返回 todo 卡后，处理 `job_done`:Job 变 done、tokens 写入;多一条 Lumi 消息，text = reply,card.status = pending
- AC-7:假 `runChat` 返回 `{ok: false}`、抛异常、或返回的 output 不符合 schema 时，都多一条 Lumi 消息「这句我没想明白，卡住了。」、card 为 null,Job 变 failed
- AC-8:未注入 `runChat` 时,`chat_send` 也会得到「这句我没想明白，卡住了。」
- AC-9:已有 running 的 chat Job 时再来 `chat_send`,不新增消息和 Job
- AC-10:job_done 的代码修正：卡上 goalId 不是 active 目标 → 存成 null;date 为 null → time 为 null、remind 为 none;time 为 null 且 remind=hour_before → same_day_0800
- AC-11:确认 todo 卡(有 date、time、watchQuery、有效 goalId):新建 1 条 once 待办，字段与卡一致，order 比原最大值大 1,sourceMessageId = 卡片消息;新建 1 条 with_todo 追踪,until = 待办日期,nextCheckAt = 下一个 09:00;卡片变 confirmed,resultIds = [待办编号, 追踪编号]
- AC-12:确认 todo 卡(无 date、无 watchQuery):只建待办、remind = none,不建追踪
- AC-13:确认 goal 卡(带 2 条情况和 withGoalWatch):新建 active 目标，context 2 条且每条 sourceMessageId = 卡片消息;新建 with_goal 追踪(until null);resultIds 顺序为目标、追踪
- AC-14:同一张卡确认两次、确认已暂不的卡、确认你的消息或不存在的消息：都不新建对象
- AC-15:`card_decline` 把 pending 卡改为 declined,todos、goals、watches 不变
- AC-16:「下一个 checkAt」:演示时间 08:30 确认 → 当天 09:00;09:30 确认 → 次日 09:00
- AC-17:工作循环启动时，已有的 running Job 变 failed;其中 chat Job 多一条「这句我没想明白，卡住了。」
- AC-18:整个流程里，除 card_confirm 外没有任何路径会新建 Goal、Todo、Watch(用假 `runChat` 返回带卡片的输出、不点确认，断言三个文件不变)

**页面与路由**

- AC-19:没有消息时 /chat 显示开场一句「最近在忙什么？或者这阵子最想做成的一件事。」和发送表单;页面不含 `http-equiv="refresh"`
- AC-20:有 running 的 chat Job 时 /chat 不含发送表单，含「Lumi 正在想…」和 2 秒刷新;Job 开始满 `slowHintSec` 秒后改为「Lumi 正在苦思冥想…」
- AC-21:pending 的 todo 卡显示「你要做」标题、「交给 Lumi」「追踪：…」、主按钮「加入待办」、次按钮「暂不」;confirmed 后显示「已加入待办」和指向 /todos/编号 的「查看 ›」,不再有按钮;declined 后显示「没有加入」
- AC-22:pending 的 goal 卡显示标题、期限、「我记下的情况」每一条、「我会追踪：…」、主按钮「确认」;confirmed 后有指向 /goals/编号 的「查看 ›」
- AC-23:POST /chat 正常提交后 303 到 /chat 并入队 chat_send(text 去掉首尾空白);空文本或 501 字返回 400;缺少或不合法的 CSRF / nonce 按 P-04 规则拒绝
- AC-24:POST /cards/c_xxx/confirm、/decline 分别入队 card_confirm(edits 为 null)、card_decline;messageId 格式不对返回 404
- AC-25:消息与卡片里的文字全部转义(你的消息含 `<script>` 时页面里只出现转义后的文本)
- AC-26:copy.ts 新增的文案没有半角标点，不含「稍等」「请稍候」「加载中」「请耐心等待」(沿用 P-04 的扫描测试)

**接线与边界**

- AC-27:`DEFAULT_RULES.assistant.timeoutSec` 为 60
- AC-28:serve 在环境变量齐全时注入 runChat,每个 chat Job 的 trace 写到 `data/traces/<jobId>.jsonl`(用注入的写文件函数测);环境变量不全时 serve 仍启动且对话显示「这句我没想明白，卡住了。」
- AC-29:`src/pa`、`src/schemas` 仍不引用模型、不读环境变量(现有边界测试照常通过);`src/assistant/chat.ts` 不读环境变量、不写文件

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/schemas/chat.test.ts`、`tests/pa/jobs.test.ts`、`tests/pa/chat.test.ts`、`tests/pa/worker-chat.test.ts`、`tests/assistant/chat.test.ts`、`tests/server/chat.test.ts`、`tests/cli/serve-chat.test.ts`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试：只限为了适配 `layout.ts` 的 `refresh` 参数类型、`DEFAULT_RULES.assistant.timeoutSec` 改值而必须改的断言;其余已有测试不改
- 评测集：不适用(对话质量的评测用例在 P-14)

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 新增 `src/schemas/chat.ts`、`src/pa/jobs.ts`、`src/pa/chat.ts`、`src/assistant/chat.ts`
- 修改 `src/schemas/index.ts`(导出)、`src/pa/index.ts`(导出)、`src/pa/worker.ts`、`src/pa/rules.ts`(只改 3.9 一个默认值)、`src/server/handler.ts`、`src/server/pages/chat.ts`、`src/server/pages/layout.ts`、`src/server/copy.ts`、`src/cli/serve.ts`
- 第 5 节列出的新测试与 `tests/helpers/` 下的新辅助文件

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/assistant/harness/**`、`src/agent/**`、`src/model/**`、`src/tools/**`、`src/schemas/pa.ts`、`src/daily/**`、`src/server/pages/` 下除 chat.ts、layout.ts 以外的文件、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 红线：目标、待办、追踪只由 card_confirm 创建(AC-18)
- 隐私：对话不调研究员，不联网搜索;trace 沿用 P-08,不存提示词原文
- 可靠：模型失败、超时、输出不合格、服务重启，页面都显示人话(AC-7、AC-8、AC-17)
- 安全：页面不加脚本(CSP 不变),文字全部转义(AC-25)

## 8. 发布、回滚与线上核实判据

合并后用户本机核实(需要和 `pnpm lumi daily` 一样的环境变量):

1. 在仓库目录执行 `git pull`,再执行 `pnpm lumi serve`,浏览器打开 http://127.0.0.1:4173/chat
2. 预期看到「最近在忙什么？或者这阵子最想做成的一件事。」;输入「在找工作，想这个月拿到 AI 产品经理的 offer。偏企业代理和模型平台，上海、杭州或远程都可以」发送
3. 预期先出现「Lumi 正在想…」,1 分钟内出现回复和目标确认卡;点「确认」后出现「已记下目标 · 查看 ›」,点进去目标详情里有「Lumi 了解的情况」
4. 再说「下周三上午 10 点去 Northwind 面试」:预期出现复述卡，你要做 + 下周三 10:00 + 关联目标 + 交给 Lumi 的追踪;点「加入待办」后看板多 1 条待办
5. 再说「帮我给 Northwind 的 HR 发封邮件」:预期回复说做不到，并提议改成提醒或待办，没有卡片
6. Claude 读 `data/traces/` 里这几次对话的 trace,看耗时和 token,决定 `assistant.timeoutSec` 是否再调

回滚:revert 本 PR;messages.json、jobs.json 是新文件，留着不影响旧版本。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内(源码粗估 800 行),仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无(写 spec 时的取舍都已写进第 1 节)。
