# P-04 页面骨架:导航、气泡、样式变量与文案表

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi 技术文档 v4 第 4.2 节「路由」、第 8.1 节「安全」、第 8.3 节「样式」(本 spec 已写全所需信息)
- 依赖的前置 spec:P-03
- 推荐模型:grok-4.7

## 1. 背景与目标

把 P-02 的「晨会」页面换成 PRD 的页面结构:导航「看板 · 追踪 · 关于 Lumi」,每页右下角一个 Lumi 气泡。本 spec 只搭外壳和公共零件(布局、小问号、弹窗、底部提示条、防重复提交),各页面的内容由后面的 spec 往里填。

同时立下三条样式与文案规矩,后面每份 spec 都要遵守:

1. 所有颜色、字号、间距、圆角、动效时长只写在 `src/server/theme.ts`;页面代码里不出现十六进制颜色和 px 字号。视觉定稿(P-15)时只改这一个文件
2. 所有界面上的固定文字集中在 `src/server/copy.ts`;中文用全角标点;不出现「稍等」「请稍候」「加载中」「请耐心等待」
3. 原型只做参考:页面、区块、顺序、文案照本 spec 写;颜色、字体、间距用最朴素的默认样式,不照抄原型的 CSS

## 2. 范围

做:

- 公共布局、导航、气泡、小问号、弹窗、底部提示条、表单防重复提交(第 3.2–3.4 节)
- `theme.ts`、`copy.ts` 与对应的两条扫描测试
- 页面外壳:看板 `/`、追踪 `/watches`、关于 Lumi `/about`、对话 `/chat`、AI 早报往期 `/news`、`/news/:id`、演示工具 `/demo`
- `/briefings`、`/briefings/:id` 301 跳转到 `/news`、`/news/:id`
- `pnpm lumi serve` 启动时读 `data/rules.json`(P-03 的 `parseRules`),把规则交给处理函数和工作循环

不做(明确写出):

- 目标、待办、追踪、建议、资料、对话、记忆编辑的内容与操作(P-05 起)
- 任何前端脚本;页面仍然不加载外部资源
- 改 `src/page/render.ts`、`runDaily`

## 3. 接口与数据结构

### 3.1 文件

- `src/server/theme.ts`:导出 `themeCss(): string`,内容是 `:root` 上的 CSS 变量(颜色、字号、间距、圆角、动效时长)加语义类名样式;含 `@media (prefers-reduced-motion: reduce)` 把所有动效时长设为 0
- `src/server/copy.ts`:导出 `COPY` 常量对象(本 spec 用到的所有固定文字,第 3.6 节)和 `fmt` 小工具:`dateLabel(date)` →「12月16日」、`dateWeekLabel(date)` →「12月16日 周三」、`clock(time)` →「09:00」(补零)
- `src/server/pages/layout.ts`:`renderPage({ title, nav, body, bubble, dialog?, toast? }): string`
- `src/server/pages/parts.ts`:`hint(text)`、`dialog(...)`、`toast(...)`、`postForm(...)`(第 3.3、3.4 节)
- `src/server/pages/*.ts`:每个页面一个文件(board、watches、about、chat、news、demo、status)
- `src/server/handler.ts`:改为按第 3.5 节的路由表分发;P-02 的 Host / Origin / CSRF 检查原样保留
- 删除 `src/server/pages.ts`(内容拆进 `pages/`);`renderReportSection`、`escapeHtml` 继续从 `src/page/render.ts` 引用

### 3.2 公共布局

- `<html lang="zh-CN">`、viewport、P-02 的 CSP 原样保留;`<title>` = 页面标题
- `<style>` 里只放 `themeCss()` 的输出
- 顶部:品牌字「Lumi」(链接 `/`)+ 导航三项「看板」`/`、「追踪」`/watches`、「关于 Lumi」`/about`;当前页那项带 `aria-current="page"`。`/chat` 与 `/demo` 不显示导航
- 右下角气泡:一个链接,固定在右下角(样式由类名决定)。默认两行文字「我是 Lumi，你的私人助理。」「有事随时告诉我。」,链接 `/chat`。页面可以传入上下文 `{ label, ctx }`,此时文字为「关于「<label>」，」「有事随时问我。」,链接 `/chat?ctx=<ctx>`;传入 `{ kind: "goal", ctx }` 时第一行为「关于这个目标，」。`/chat` 与 `/demo` 不显示气泡
- 每个页面都有且只有一个气泡(测试检查)

### 3.3 公共零件

- **小问号** `hint(text)`:`<details class="hint"><summary aria-label="说明">?</summary><p>text</p></details>`
- **弹窗** `dialog({ id, title, body, actions, closeHref })`:页面地址带 `?dialog=<名称>:<对象编号>` 时,页面在正文后输出弹窗(`role="dialog"`、`aria-modal="true"`、`aria-labelledby` 指向标题),背后一层遮罩是指向 `closeHref`(同一页面去掉 dialog 参数)的链接;弹窗内的「取消」也是这个链接
- **底部提示条** `toast({ text, undoId })`:页面地址带 `?undo=<u_编号>` 且工作循环里这个撤销还没过期时,在页面底部输出提示条:文字 + 一个「撤销」表单按钮(`POST /undo/<u_编号>`);用 CSS 动画在 `rules.undo.seconds` 秒后淡出(减少动态效果时直接消失)。撤销登记表由 P-05 提供,本 spec 先定义接口 `undoState.isActive(undoId, now): { text: string } | null`,未提供时视为不存在
- **按钮角色**:类名 `btn-primary`、`btn-secondary`、`btn-danger`、`menu-item`、`menu-item-danger`;每组最多 3 个按钮、最多 1 个主按钮、主按钮在最左
- **菜单**:用 `<details class="menu"><summary aria-label="更多">···</summary>…</details>`,不用脚本

### 3.4 表单与防重复提交

- `postForm({ action, fields, buttons })` 输出的每个表单都带隐藏字段 `csrf`(P-02)与 `nonce`(每次渲染新生成的 12 位随机字符)
- 处理函数入队时用 `dedupeKey = "form:" + nonce`;同一个表单重复提交,只入队一次,仍然 303 跳回
- 入队后调用 `kick()`,并等待这条事件处理完(工作循环新增 `waitFor(eventId, timeoutMs)`,最多等 1 秒;超时也照常跳回),这样跳回的页面已经是处理后的状态
- 所有 POST 通过检查后 303 跳回 `ret` 字段指定的本站路径(只接受以 `/` 开头、不以 `//` 开头的路径),没有 `ret` 时跳 `/`
- 页面不能实现「处理中」的转圈(没有脚本);防重复靠 nonce,这是有意的取舍

### 3.5 路由

| 路由 | 内容 |
| --- | --- |
| `GET /` | 看板外壳:标题「看板」;依次输出四个区块的占位函数(提醒、目标、待办、Lumi 的建议)——本 spec 里它们都返回空字符串,P-05 起各自填;然后「AI 早报」区块(第 3.6 节) |
| `GET /watches` | 标题「追踪」+ 小问号(文字见 3.6)+ 空状态「还没有在追踪的事。」 |
| `GET /about` | 标题「关于 Lumi」;三块:「关于你」+ 小问号 + 内容(memory.json 的 aboutYou.text,为空时显示「还没有写。」);「记忆」+ 小问号 + 每条一行「text」与灰字「<M月D日> 更新 · 来自对话」(没有时「还没有记下什么。」);「工作原则」五条(3.6);页尾灰字「版本 0.1」。本 spec 只读不改 |
| `GET /chat` | 标题「和 Lumi 说话」;顶部「← 看板」链接;只显示一条 Lumi 的话「我是 Lumi，你的私人助理。有事随时告诉我。」;输入框由 P-09 加 |
| `GET /news` | 标题「AI 早报」;顶部「← 看板」;按日期从新到旧列出往期(沿用 P-02 的数据与渲染,每条「<M月D日 周X>」链接到 `/news/<id>`) |
| `GET /news/:id` | 某一期,版式沿用 P-02 的往期详情;不存在 404 |
| `GET /briefings`、`GET /briefings/:id` | 301 到 `/news`、`/news/:id` |
| `GET /demo` | 标题「演示工具」;一行当前演示时间(本地时间 `YYYY-MM-DD HH:MM`);一个「现在生成早报」按钮(`POST /briefings/generate`,ret `/demo`);早报生成中时按钮换成一行「早报生成中，开始于 HH:MM」并 15 秒自动刷新(沿用 P-02)。导航里不出现这个页面 |
| `POST /briefings/generate` | 沿用 P-02 |
| 其他 | 404「没有这个页面」;已知路径的其他方法 405 |

### 3.6 文案(写进 `copy.ts`,原样使用)

- 看板「AI 早报」区块:标题「AI 早报」;右侧链接「往期 →」(`/news`);有最新一期且报告可读时,用 `renderReportSection(report)` 输出正文;没有时一行「今天的早报还没生成。」;区块末尾一个折叠提示 `<details><summary>+ 新建订阅</summary>开发中，敬请期待</details>`
- 追踪页小问号:「Lumi 按时检索公开信息。更新记在对应的待办或目标里，影响你安排的会出现在看板「待确认」。」
- 关于你小问号:「你自己写的、长期不变的情况。Lumi 每次做事都会先看这里。」
- 记忆小问号:「Lumi 从对话里记下的你的习惯和偏好，每条都经你确认。删掉就彻底忘掉。」
- 工作原则(五条,其中的「10」从 `rules.decide.dailyMax` 读):
  1. 待办只由你添加；改日期、删除都要你确认
  2. 没有新消息不打扰你；待确认的事每天最多 10 件
  3. 只读公开网页，每条信息都标来源
  4. 不会替你发消息、下单或做决定；看不到你的邮件和日历
  5. 只在你的电脑上运行
- 403「请求被拒绝」、404「没有这个页面」(沿用)

### 3.7 规则读取

- `src/cli/serve.ts` 启动时读 `data/rules.json`(不存在当 null),调 `parseRules`;invalidKeys 非空时在终端打印一行「rules.json 里这些项不合法，已用默认值：<键名，逗号分隔>」,服务照常启动
- 规则对象通过 ctx 交给处理函数与工作循环;改 rules.json 后重启生效

## 4. 验收标准

- AC-1:`/`、`/watches`、`/about`、`/news` 四页都有导航三项,当前页带 `aria-current="page"`;`/chat`、`/demo` 没有导航也没有气泡
- AC-2:导航页面各恰好有一个气泡,默认文字与链接正确;传入待办上下文时文字为「关于「X」，」「有事随时问我。」、链接带 `?ctx=`;传入目标上下文时第一行为「关于这个目标，」;X 里的 `<` 被转义
- AC-3:看板在没有早报时显示「今天的早报还没生成。」;有一期可读的早报时,区块正文等于 `renderReportSection(report)`;区块有「往期 →」和「+ 新建订阅 / 开发中，敬请期待」折叠提示
- AC-4:`/about` 在 memory.json 不存在时显示「还没有写。」「还没有记下什么。」和五条工作原则;把 `decide.dailyMax` 设为 7 后,第二条变成「……每天最多 7 件」;有记忆条目时每条显示更新日期
- AC-5:`GET /briefings` 返回 301 到 `/news`;`GET /briefings/<id>` 返回 301 到 `/news/<id>`;`/news/<不存在的 id>` 返回 404
- AC-6:`/demo` 显示演示时间和「现在生成早报」按钮;点击后跳回 `/demo`;生成中显示开始时间与 15 秒刷新(P-02 的长任务测试照常通过)
- AC-7:同一个表单(同一 nonce)提交两次,收件箱只多一条事件,两次都返回 303
- AC-8:`ret` 为 `/watches` 时 303 到 `/watches`;`ret` 为 `https://x.com`、`//x.com` 或缺失时 303 到 `/`
- AC-9:`?dialog=` 渲染出的弹窗有 `role="dialog"`、`aria-modal`、`aria-labelledby`,「取消」链接指向去掉 dialog 参数的同一页面(用一个测试专用弹窗验证 `dialog()` 零件)
- AC-10:`?undo=<编号>` 在 `undoState.isActive` 返回内容时输出提示条与「撤销」表单;返回 null 时不输出
- AC-11:扫描 `src/server/pages/**` 与 `src/server/handler.ts`:不出现 `#` 加 3–8 位十六进制的颜色、不出现 `数字px`;`theme.ts` 含 `prefers-reduced-motion`
- AC-12:扫描 `copy.ts` 的所有字符串:含汉字的字符串里不出现半角的 `,` `:` `;` `?` `!` `(` `)`;全部字符串不含「稍等」「请稍候」「加载中」「请耐心等待」「演示版」
- AC-13:任何页面都不含 `<script`、`<iframe`、`<img`、事件属性;P-02 的 Host、Origin、csrf 检查对所有 POST 照常生效
- AC-14:`data/rules.json` 写 `{"watch":{"autoMax":"x"}}` 启动时,终端出现「rules.json 里这些项不合法，已用默认值：watch.autoMax」,服务正常启动;文件不存在时不打印
- AC-15:处理函数对一条入队事件调用 `waitFor`:工作循环在 1 秒内处理完时,跳回前事件已是 done;工作循环停住时,1 秒后照常 303

## 5. 测试要求

- 单元测试(禁止真实模型、网络与真实端口):`tests/server/**`、`tests/cli/serve.test.ts`;测试名以 AC 编号开头
- 授权改动的已有测试(在回执「偏离」里逐条列出):`tests/server/handler.test.ts` 中断言 P-02 晨会首页、关于页文字、`/briefings` 页面内容的用例,改为本 spec 对应页面的断言;安全检查(Host、Origin、csrf、403、405、转义)相关断言不改。其余已有测试不得修改或删除

## 6. 涉及文件与依赖

允许新增或修改的文件:`src/server/**`(删除 `src/server/pages.ts`)、`src/cli/serve.ts`、`src/pa/worker.ts`(只加 rules 入参与 `waitFor`)、`tests/server/**`、`tests/cli/serve.test.ts`

允许新增的依赖:无

明确禁止修改的文件:`src/schemas/`、`src/store/`、`src/pa/` 中除 worker.ts 外的文件、`src/page/`、`src/daily/`、`src/agent/`、`src/tools/`、`src/model/`、`src/eval/`、`evals/`、`.github/`、`.cursor/`、`specs/`、`AGENTS.md`、`docs/`、任何 `.env*`

## 7. 非功能要求

- 只监听 127.0.0.1;没有前端脚本与外部资源
- 约 400 行(测试另计)

## 8. 发布、回滚与线上核实判据

- 发布:合并后在终端执行 `pnpm lumi serve`,浏览器打开 `http://127.0.0.1:4173`:看到「看板」标题、顶部三项导航、右下角气泡、「AI 早报」区块;打开 `http://127.0.0.1:4173/demo` 能生成早报
- 核实:Claude 在自己的环境里拉 PR 分支启动服务,逐页截图检查
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围
- 回执完整

## 10. 开放问题

- 无