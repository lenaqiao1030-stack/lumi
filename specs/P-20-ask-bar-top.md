# P-20 「怎么样了？」移到页面顶部,撤销提示淡出后不再挡点击

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 4.5 节(进展确认:完成后问「怎么样了？」);specs/P-18-chat-more.md 第 3.5 节(本 spec 已写全所需信息)
- 依赖的前置 spec:P-18
- 推荐模型:grok-4.7

## 1. 背景与目标

12-12 用户本机核实 P-18 第 8 节第 5 步:在看板勾选挂在目标下的待办后,跳回地址带 `ask=`,「怎么样了？」也渲染了,但被页面底部的撤销提示条完全挡住,输入框和「发送」点不到,演示里「完成待办 → 怎么样了」这一步走不通。

原因有两个:

1. `src/server/handler.ts` 把「怎么样了？」条拼进了 `frame.toast`,和撤销提示一起输出在 `</main>` 之后、页面最底部;撤销提示是 `position: fixed; bottom: 0`,正好盖在它上面。
2. 撤销提示 5 秒后只是 `opacity: 0` 淡出,元素还在原地,仍然挡住下面的点击(右下角气泡也会被挡)。

目标:「怎么样了？」放到页面主体最上方;撤销提示淡出后不再挡点击。只改位置和样式,不改出现条件、文案和提交行为。

## 2. 范围

做:

- 页面骨架加一个「顶部条」位置:`<main>` 开头、页面正文之前
- 「怎么样了？」条从 toast 位置移到这个顶部条位置
- 撤销提示淡出动画结束时同时隐藏(不占点击)

不做(明确写出):

- 不改「怎么样了？」出现的条件(仍按 P-18 AC-21、AC-22)、文案、表单字段和提交地址
- 不改撤销提示的文案、时长、按钮和撤销逻辑
- 不加脚本;不做视觉美化(留给 P-15)
- 不改追踪页(留给 P-10)

## 3. 接口与数据结构

### 3.1 页面骨架

`src/server/pages/layout.ts` 的 `PageInput` 加一个可选字段:

```ts
top?: string; // 原样输出在 <main> 开头、body 之前;缺省或空串不输出
```

`renderPage` 输出顺序改为:`<header>…</header>`、`<main>`、`input.top`、`input.body`、`input.dialog`、`</main>`、`input.toast`、气泡。

### 3.2 各页面透传

handler 里 `frameFor` 返回的 frame 类型加 `top?: string`。所有现在把 `toast` 透传给 `renderPage` 的页面渲染函数(`src/server/pages/` 下的 about、board、chat、demo、goals、news、status、todos、watches),同样把 `top` 透传给 `renderPage`;各页面的 Frame / 输入类型相应加上 `top`。

### 3.3 handler

`src/server/handler.ts` 里现在的:

```ts
frame.toast = (frame.toast ?? "") + bar;
```

改为:

```ts
frame.top = bar;
```

`askGoalId`、`renderAskBar` 不改。

### 3.4 样式

`src/server/theme.ts`:

- `@keyframes toast-out` 的终态在 `opacity: 0` 之外加 `visibility: hidden`
- `prefers-reduced-motion` 下的 `.toast { animation: none; opacity: 0; }` 加 `visibility: hidden`
- `.ask` 加一条最朴素的块样式:下边距用 `var(--space-md)`,不用 `position: fixed`(样式只求不挡、不重叠,不照原型)

## 4. 验收标准

- AC-1:完成一条挂在 active 目标下的待办后,GET `/?ask=<该待办编号>`:页面含「怎么样了？」;它出现在 `<main>` 之后、看板标题 `<h1>看板</h1>` 之前;不出现在 `</main>` 之后
- AC-2:同时带 `undo=<有效撤销编号>&ask=<该待办编号>`:撤销提示(`class="toast"`)仍在 `</main>` 之后;「怎么样了？」在 `<main>` 内;`class="toast"` 的元素里不含「怎么样了？」
- AC-3:GET `/todos/<该待办编号>?ask=<该待办编号>` 与 GET `/goals/<目标编号>?ask=<该待办编号>`:「怎么样了？」同样出现在 `<main>` 开头、页面正文之前
- AC-4:不满足 P-18 AC-22 条件时(待办未完成、目标已结束、ask 编号不存在或格式不对):页面不含「怎么样了？」,`<main>` 开头没有多余输出
- AC-5:`themeCss()` 输出里 `@keyframes toast-out` 的终态含 `visibility: hidden`;`prefers-reduced-motion` 段里 `.toast` 的规则含 `visibility: hidden`;`.ask` 的规则不含 `position: fixed`
- AC-6:`renderPage` 不传 `top` 或传空串时,输出与本 spec 之前逐字节相同(用一个现有页面的快照断言,或断言 `<main>` 后紧跟 body 的第一个字符)

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/server/ask-top.test.ts`,覆盖 AC-1~6;可复用 `tests/helpers/` 与 `tests/server/helpers/` 里现有的辅助函数
- 授权修改的已有测试:只限断言「怎么样了？」条位于 toast 位置或页面末尾的断言,以及逐字节断言 `themeCss()` 中 `toast-out` 关键帧或 reduced-motion 段原文的断言;其余已有测试不改
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 修改 `src/server/pages/layout.ts`、`src/server/handler.ts`、`src/server/theme.ts`
- 修改 `src/server/pages/` 下透传 `toast` 的页面:`about.ts`、`board.ts`、`chat.ts`、`demo.ts`、`goals.ts`、`news.ts`、`status.ts`、`todos.ts`、`watches.ts`(只加 `top` 的类型与透传)
- 新增 `tests/server/ask-top.test.ts`;第 5 节授权修改的已有测试

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/pa/**`、`src/assistant/**`、`src/schemas/**`、`src/server/copy.ts`、`src/server/pages/parts.ts`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 页面仍然没有脚本,CSP 不变
- 改动预计 60 行以内(源码约 30 行)

## 8. 发布、回滚与线上核实判据

合并后用户本机核实:

1. `git pull`,`pnpm lumi serve`,打开 http://127.0.0.1:4173
2. 在看板勾选一条挂在进行中目标下的待办(如「提交面试作品集」):预期「怎么样了？」、输入框、「发送」「跳过」出现在页面最上方「看板」标题之前;底部同时出现「已完成「…」」和「撤销」,两者不重叠
3. 输入「一面过了，二面 12月18日」发送:预期跳到对话页并出现进展确认卡
4. 再勾选一条待办,等撤销提示淡出(约 5 秒)后,点右下角气泡:预期能正常进入对话页(淡出的提示不再挡点击)

回滚:revert 本 PR;不涉及数据。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内,仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无
