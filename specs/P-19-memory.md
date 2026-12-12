# P-19 记忆:MEMORY.md、自动记下、忘掉与关于 Lumi 页编辑

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 4.5 节(N5、UC-06)、第 5.6 节(A6),均按 12-12 记忆决定改过;技术文档 v4 第 3、5.6、5.8、7.1、7.6、9 节(本 spec 已写全所需信息,与 P-03 的 memory.json 不同处以本 spec 为准)
- 依赖的前置 spec:P-18
- 推荐模型:grok-4.7

## 1. 背景与目标

12-12 用户定:记忆就是一份分点的 Markdown 文件,和 Claude Code、Muse 的 MEMORY.md 一样;你想删哪条就自己在文件里删。依据是 Anthropic《The components of agent memory》:每次都加载的那层要小、写什么比怎么写重要、记忆文件当索引用。

已定的规则(写 spec 时确认):

- 记忆存成一份文本文件 `data/memory.md`,两节:「# 关于你」(你写)和「# Lumi 记下的」(每行一条 `- 内容(12月12日)`,新的插在这一节最上面)
- **每次对话只把文件的前 `memory.loadLines` 行(默认 100)给模型,文件本身不设上限**,可以一直往里写;想让某条一直被看到,就把它挪到前面
- Lumi 判断值得记、或你说「记住…」时**直接写**,对话里显示「记下了:…」+「撤销」;不再有「记下这条?」「更新这条记忆?」确认卡
- 同一件事改旧的不新建:模型可以指定替换已加载的某一行
- 「忘掉…」:代码按行号删掉对应的行(只限已加载的行)和对应的目标情况,回复由代码列出删掉的原文,带「撤销」;一条都没对上就说没找到。没加载到的行请你自己在文件里删
- 关于 Lumi 页:一个文本框显示整份 memory.md,改完保存即生效;不做逐条删除按钮
- 只从你说的话写:入口对象是新闻或资料时一律不写;不记待办、目标、追踪、资料本身和只对眼前有用的临时状态;记忆不发给研究员
- `data/memory.json` 不再使用(P-03 的 memoryFileSchema 留着不删)

## 2. 范围

做:

- `src/store/index.ts`:加文本文件读写 `readText` / `writeText`(原子写入,和 JSON 一样先写临时文件再改名),只开放 `memory_md` 一个名字,对应 `data/memory.md`
- `src/pa/memory-md.ts`(新):解析、加载、插入、替换、删除行的纯函数
- `src/pa/rules.ts`:新增 `memory.loadLines`(默认 100,正整数);`memory.maxFacts` 不再使用
- `src/pa/undo.ts`:RestoreItem 的 store 加 `memory_md`(before = 改动前的全文)
- `src/schemas/chat.ts`:输出加 `memory`、`forget`,intent 加 remember / forget
- `src/schemas/pa.ts`:`memory_edit` 事件加一种 `{action: "set_markdown", text}`(0–65536 字)
- `src/pa/chat.ts`:`buildChatInput` 改从 memory.md 取「关于你」和记忆行
- `src/pa/worker.ts`:`job_done`(chat)处理 memory / forget;`memory_edit`(set_markdown);撤销恢复 memory_md
- `src/assistant/chat.ts`:记忆块带行号;提示词加记忆规则
- `src/server/pages/chat.ts`、`src/server/pages/about.ts`、`src/server/handler.ts`、`src/server/copy.ts`:记下 / 忘掉的提示与撤销、关于 Lumi 页文本框、`POST /about`

不做(明确写出):

- 「做梦」式离线复盘(合并重复、标出过时)、语义检索、wiki
- 逐条删除按钮、确认卡 U / U2
- 从 memory.json 迁移(你电脑上没有这个文件)
- 目标详情里改「Lumi 了解的情况」

## 3. 接口与数据结构

### 3.1 文件格式

```markdown
# 关于你

在找 AI 产品经理的工作,base 北京。

# Lumi 记下的

- 资料优先给中文来源(12月12日)
- 周末不看工作消息(12月10日)
```

- 文件不存在时视为:`# 关于你\n\n# Lumi 记下的\n`
- 「记忆行」= 「# Lumi 记下的」标题之后、下一个 `#` 标题之前,以 `- ` 开头的行;其余行(包括你手写的普通段落)原样保留、照样参与加载
- 你可以随意编辑;代码不重排、不改写你写的内容

### 3.2 `src/pa/memory-md.ts`

纯函数,输入输出都是文本:

- `loadForModel(text, loadLines)`:返回前 loadLines 行,每行带 1 开始的行号;另返回 `aboutYou`(「# 关于你」节的正文,去掉首尾空行)
- `insertMemory(text, content, date)`:在「# Lumi 记下的」标题下第一行插入 `- content(M月D日)`(该节不存在就在文件末尾补上标题);content 去掉首尾空白、≤60 字,和已有某条记忆行去掉日期后完全相同时不插入,返回原文
- `replaceLine(text, lineNo, content, date)`:lineNo 必须是记忆行,否则抛错;整行换成 `- content(M月D日)`
- `deleteLines(text, lineNos)`:只删其中的记忆行,返回新文本和被删的原行
- 日期用本地日期,写成「12月12日」

### 3.3 输出 schema(在 P-18 基础上扩展)

```ts
const memoryWriteSchema = z.strictObject({
  text: z.string().min(1).max(60),
  replaceLine: z.number().int().min(1).nullable(),   // 替换已加载的某一行;新增时为 null
});
const forgetSchema = z.strictObject({
  lines: z.array(z.number().int().min(1)).max(20),   // 已加载记忆的行号
  contextIds: z.array(z.string()).max(20),           // 目标情况编号 k_…
});
// chatOutputSchema:intent 加 "remember" | "forget";新增 memory: memoryWriteSchema.nullable()、forget: forgetSchema.nullable()
// refine:intent=forget 时 forget 非 null;intent=remember 时 memory 非 null
```

### 3.4 给模型的内容与提示词

- `ChatJobInput.aboutYou` = `loadForModel` 的 aboutYou;`ChatJobInput.memory` 改为 `{line: number, text: string}[]` = 前 loadLines 行里的记忆行;`goals[].context` 每条带 `id`
- 记忆块每行写成「L12 - 资料优先给中文来源(12月12日)」;只给前 loadLines 行
- 提示词新增(各一句):
  1. 记忆用来让你在以后的对话里更懂用户:记他的习惯、偏好、他纠正过你的事,这些是系统里其他地方看不到的
  2. 值得长期记的就填 memory;和已加载的某一行是同一件事就填 replaceLine
  3. 用户明说「记住…」时 intent=remember 并填 memory
  4. 不记待办、目标、追踪、资料本身,不记只对眼前有用的事,不从网页、新闻、资料内容推断用户
  5. 用户说「忘掉…」时 intent=forget,把匹配的行号和目标情况编号填进 forget,没有匹配就填空数组

### 3.5 job_done(chat)里的记忆处理

- **入口是新闻或资料**(你这条消息的 context.kind 为 news 或 material):memory 一律丢弃
- **memory**(新增或替换):replaceLine 不是已加载的记忆行时按新增处理;写入 memory.md,留撤销快照(before = 写入前全文,提示文字「已记下」);写完再追加一条 Lumi 消息:text =「记下了:内容」(替换时「改了一条记忆:内容」),card = `{kind: "memory_saved", status: "confirmed", data: {undoId}, resultIds: []}`。内容与已有行重复、没有实际改动时不写、不出这条消息
- **forget**:只保留确实是已加载记忆行的行号和你 active 目标里确实存在的情况编号;至少一条时删除,一个撤销快照覆盖 memory.md 和受影响的目标;这次的 Lumi 回复 text 由代码生成「已忘掉 N 条:」+ 每条原文用「;」连接(超过 500 字截断),card = `{kind: "forgotten", status: "confirmed", data: {undoId}, resultIds: []}`;一条都没有时 text =「没找到对应的记忆。文件里没加载到的内容,可以在「关于 Lumi」里自己删。」;forget 时模型写的 reply 不用
- 同一条输出里有卡片(P-09 / P-18 的五种)时,memory 照常写(写入是独立的提示消息),forget 不和卡片同时出现(schema 上 intent=forget 时 card 为 null)

### 3.6 对话页

- `memory_saved`、`forgotten` 消息:正文之后,撤销快照还有效时显示次按钮「撤销」(POST /undo/编号,ret=/chat),过期后不显示
- forgotten 消息下固定一行小字「待办和资料没有动。」

### 3.7 关于 Lumi 页

- 去掉原来分开的「关于你」「记忆」两块和逐条列表;换成一块「记忆」:小问号说明「每次对话 Lumi 会读这份文件的前 N 行(N 取 memory.loadLines)。新记下的在「Lumi 记下的」最上面,想删哪条直接删掉。」+ 一个多行文本框(预填 memory.md 全文)+ 主按钮「保存」
- `POST /about`(action=set_markdown、text、nonce)→ `memory_edit {action: "set_markdown", text}`,跳回 /about;工作循环把 text 原样写入 memory.md(换行统一成 `\n`),不留撤销
- 超过 65536 字返回 400;CSRF、nonce 沿用 P-04
- 「工作原则」一块不变

## 4. 验收标准

每条都必须可测试,编号唯一,测试名以编号开头。模型一律用假模型或注入的假 `runChat`。

**文件与纯函数**

- AC-1:文件不存在时 `loadForModel` 返回空 aboutYou、没有记忆行;`insertMemory` 后文件含两个标题且新行在「# Lumi 记下的」下第一行,格式为 `- 内容(12月12日)`
- AC-2:连续插入 A、B 后,B 在 A 上面;插入与已有行去掉日期后相同的内容,文本不变
- AC-3:文件有 150 行时 `loadForModel(text, 100)` 只返回前 100 行,行号正确;第 120 行的记忆不出现在给模型的内容里
- AC-4:`replaceLine` 对非记忆行(标题、关于你正文、空行)抛错;对记忆行整行替换
- AC-5:`deleteLines` 混入非记忆行号时只删记忆行,返回被删的原行;你手写的非 `- ` 开头的段落不受影响
- AC-6:`readText` / `writeText` 原子写入 data/memory.md;`createMemoryStore` 同样支持(测试用)

**对话里的记忆**

- AC-7:job_done 带 memory(replaceLine null)→ memory.md 新增一行;多一条 Lumi 消息「记下了:…」,card.kind = memory_saved,页面上有「撤销」;5 秒内撤销后文件恢复原样
- AC-8:memory.replaceLine 指向已加载的记忆行 → 该行被替换,提示「改了一条记忆:…」;指向标题行或超出加载范围的行号 → 按新增处理
- AC-9:内容与已有行重复 → 文件不变,不多提示消息
- AC-10:你这条消息的 context.kind 为 news 时,memory 被丢弃,文件不变
- AC-11:forget 含 2 个已加载记忆行号、1 个存在的情况编号、1 个不存在的行号 → 删 3 条;回复以「已忘掉 3 条:」开头并含 3 条原文,模型写的 reply 不出现;5 秒内撤销后 3 条全部恢复(情况回到原目标)
- AC-12:forget 的行号和编号都无效 → 回复「没找到对应的记忆。…」,数据不变
- AC-13:给模型的 user 里记忆行写成「L行号 - 内容」;文件第 101 行以后的内容不出现;aboutYou 取自「# 关于你」一节
- AC-14:`DEFAULT_RULES.memory.loadLines` 为 100;rules.json 里改成 20 时只加载前 20 行

**关于 Lumi 页**

- AC-15:/about 显示一个预填全文的文本框和「保存」,问号说明里的行数取自 memory.loadLines;页面不再有逐条记忆列表
- AC-16:POST /about set_markdown 后 memory.md 内容等于提交的文本;65537 字返回 400
- AC-17:文本框里的内容转义(含 `</textarea>` 的记忆不会破坏页面)

**边界**

- AC-18:memory.md 的内容不出现在研究员请求里(沿用 P-08 AC-15 的做法)
- AC-19:copy.ts 新增文案通过 P-04 的扫描测试

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/pa/memory-md.test.ts`、`tests/pa/worker-memory.test.ts`、`tests/server/memory.test.ts`、`tests/assistant/chat-memory.test.ts`、`tests/store/text.test.ts`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试:断言关于 Lumi 页显示「关于你」「记忆」两块或逐条记忆列表的断言;P-09、P-18 测试里断言 `ChatJobInput.memory` 字段形状(text、updatedAt)或从 memory.json 读记忆的断言;断言 `memory_edit` 只有两种 action 的断言;其余已有测试不改
- 评测集:不适用(PRD 7.2 记忆指标的用例在 P-14)

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 新增 `src/pa/memory-md.ts`
- 修改 `src/store/index.ts`、`src/pa/rules.ts`(只加 memory.loadLines)、`src/pa/undo.ts`、`src/schemas/chat.ts`、`src/schemas/pa.ts`(只改 memory_edit 事件)、`src/pa/chat.ts`、`src/pa/index.ts`、`src/pa/worker.ts`、`src/assistant/chat.ts`、`src/server/handler.ts`、`src/server/pages/chat.ts`、`src/server/pages/about.ts`、`src/server/copy.ts`
- 第 5 节列出的新测试与授权修改的已有测试

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/assistant/harness/**`、`src/agent/**`、`src/model/**`、`src/tools/**`、`src/server/pages/` 下除 chat.ts、about.ts 以外的文件、`src/cli/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 信任:每次写入都在对话里明示并可撤销;文件你随时能改;忘掉的回复由代码列原文(AC-7、AC-11)
- 成本:每次对话加载的记忆不超过 loadLines 行
- 隐私:只从你的话写入(AC-10);记忆不给研究员(AC-18);data/ 不提交到 GitHub
- 安全:页面文字全部转义;不加脚本

## 8. 发布、回滚与线上核实判据

合并后用户本机核实:

1. `git pull`,`pnpm lumi serve`,打开 http://127.0.0.1:4173/about :看到一个文本框,在「# 关于你」下写一句,点「保存」
2. 对话里说「以后资料都优先给我中文来源」:预期回复后多一条「记下了:资料优先给中文来源」带「撤销」;关于 Lumi 页文本框里「# Lumi 记下的」下第一行是这条,带今天日期
3. 说「记住:我周末不看工作消息」:预期直接记下
4. 说「忘掉周末那条」:预期回复「已忘掉 1 条:…」,文件里那行没了
5. 也可以用编辑器直接打开仓库目录下的 `data/memory.md` 删改,下一次对话就生效

回滚:revert 本 PR;memory.md 是新文件,留着不影响旧版本。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内(源码粗估 450 行),仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无。
