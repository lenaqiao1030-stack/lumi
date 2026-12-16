# P-15 商业化视觉:整套换主题样式

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 7.1 节演示;specs/P-04-page-skeleton.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-25
- 推荐模型:grok-4.7

## 1. 背景与目标

一期交付要求界面像一份商业化产品。现在的主题只用浏览器系统色(Canvas/GrayText),页面像未加样式的文档。

Claude 已在云端用现有页面结构把新主题做完并逐页截图核对(看板、新闻抽屉、目标、待办详情、速览、对话、追踪、设置;浅色、深色、手机宽度)。新主题**只改 `src/server/theme.ts` 一个文件**,沿用现有的语义类名和标签,不改任何页面结构。

本 spec 的实现就是把第 3.1 节的文件内容原样写进 `src/server/theme.ts`。

## 2. 范围

做:

- 用第 3.1 节的内容整体替换 `src/server/theme.ts`
- 新增一个测试文件,守住主题的几条底线(第 4 节)

不做(明确写出):

- 改任何页面、处理函数、文案、脚本;加外部字体、图片、图标文件
- 加深浅色切换开关(跟随系统)
- 「微调」第 3.1 节的任何值。觉得哪里不对,写进回执的待确认问题,不要改

## 3. 接口与数据结构

### 3.1 `src/server/theme.ts` 的完整内容(逐字照抄,包括空行)

要点(只为帮助理解,以下面的代码为准):

- 颜色、字号、间距、圆角、动效全部是 `:root` 上的变量;深色在 `@media (prefers-color-scheme: dark)` 里重新定义同名变量
- 顶部导航只作用于 `body > header`(不影响待办行里的 `header.todo-head`)
- 注释只用英文:CSS 会原样输出在页面里,中文注释会被页面文字断言误判(例如撤销提示条的「撤销」)
- 不引用任何外部资源(没有 `url(`、`@import`、`@font-face`),符合现有 CSP

```ts
/** 颜色、字号、间距、圆角、动效时长只写在这里。页面只用语义类名。 */
export function themeCss(): string {
  return `
:root {
  color-scheme: light dark;
  --color-bg: #f6f5f1;
  --color-surface: #ffffff;
  --color-surface-2: #fbfaf7;
  --color-text: #1d1f23;
  --color-muted: #6b6f76;
  --color-faint: #9a9da3;
  --color-line: #e7e4dd;
  --color-line-strong: #d6d2c8;
  --color-link: #3451d1;
  --color-brand: #3451d1;
  --color-brand-ink: #ffffff;
  --color-brand-soft: #eef1fd;
  --color-accent: #c2560c;
  --color-accent-soft: #fdf0e6;
  --color-danger: #b42318;
  --color-danger-soft: #fdecea;
  --color-ok: #2f7d4f;
  --color-ok-soft: #e9f5ee;
  --color-shadow: rgba(29, 31, 35, 0.06);
  --color-scrim: rgba(20, 21, 24, 0.36);
  --font-sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", sans-serif;
  --font-serif: "Songti SC", "Noto Serif SC", "Source Han Serif SC", "STSong", Georgia, serif;
  --font-size: 0.9375rem;
  --font-size-small: 0.8125rem;
  --font-size-tiny: 0.75rem;
  --font-size-title: 1.75rem;
  --font-size-section: 1.0625rem;
  --space-xs: 0.25rem;
  --space-sm: 0.5rem;
  --space-md: 1rem;
  --space-lg: 1.5rem;
  --space-xl: 2.5rem;
  --radius: 0.625rem;
  --radius-sm: 0.375rem;
  --radius-pill: 999px;
  --hairline: 1px;
  --motion: 0.18s;
  --undo-wait: 5s;
  --page-width: 46rem;
}
@media (prefers-color-scheme: dark) {
  :root {
    --color-bg: #121315;
    --color-surface: #1b1c1f;
    --color-surface-2: #17181a;
    --color-text: #ececec;
    --color-muted: #a0a3a9;
    --color-faint: #73767c;
    --color-line: #2a2c30;
    --color-line-strong: #3a3d42;
    --color-link: #9aaeff;
    --color-brand: #8ea3ff;
    --color-brand-ink: #10131f;
    --color-brand-soft: #222842;
    --color-accent: #f0a066;
    --color-accent-soft: #3a2a1d;
    --color-danger: #f28b82;
    --color-danger-soft: #3b2120;
    --color-ok: #7cc49a;
    --color-ok-soft: #1d3326;
    --color-shadow: rgba(0, 0, 0, 0.35);
    --color-scrim: rgba(0, 0, 0, 0.55);
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0; background: var(--color-bg); color: var(--color-text);
  font: var(--font-size)/1.65 var(--font-sans); letter-spacing: 0.01em;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--color-link); text-decoration: none; }
a:hover { text-decoration: underline; text-underline-offset: 0.2em; }
:focus-visible { outline: 2px solid var(--color-brand); outline-offset: 2px; border-radius: var(--radius-sm); }
p { margin: 0 0 var(--space-sm); }
ul { margin: 0; padding: 0; list-style: none; }

/* header & nav */
body > header {
  position: sticky; top: 0; z-index: 2;
  display: flex; gap: var(--space-lg); align-items: center;
  padding: 0.75rem max(var(--space-md), calc((100% - var(--page-width)) / 2));
  background: var(--color-bg); border-bottom: var(--hairline) solid var(--color-line);
}
.brand {
  display: inline-flex; align-items: center; gap: 0.45rem;
  color: var(--color-text); font: 600 1.125rem/1 var(--font-serif); letter-spacing: 0.02em; text-decoration: none;
}
.brand::before {
  content: ""; width: 0.7rem; height: 0.7rem; border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, #ffd27a, var(--color-brand) 70%);
  box-shadow: 0 0 0 3px var(--color-brand-soft);
}
.brand:hover { text-decoration: none; }
nav { display: flex; gap: var(--space-xs); }
nav a {
  color: var(--color-muted); padding: 0.3rem 0.75rem; border-radius: var(--radius-pill);
  font-size: var(--font-size-small); text-decoration: none;
}
nav a:hover { color: var(--color-text); background: var(--color-surface); text-decoration: none; }
nav a[aria-current="page"] { color: var(--color-text); background: var(--color-surface); font-weight: 600; box-shadow: 0 1px 2px var(--color-shadow); }

/* page skeleton */
main { max-width: var(--page-width); margin: 0 auto; padding: var(--space-xl) var(--space-md) 8rem; }
h1 { font: 600 var(--font-size-title)/1.25 var(--font-serif); margin: 0 0 var(--space-lg); letter-spacing: 0.02em; }
h2 {
  font: 600 var(--font-size-section)/1.4 var(--font-serif); margin: 0 0 var(--space-sm);
  letter-spacing: 0.02em;
}
h3 { font-size: var(--font-size); margin: var(--space-md) 0 var(--space-xs); }
main > section, main > article, .card {
  background: var(--color-surface); border: var(--hairline) solid var(--color-line);
  border-radius: var(--radius); padding: var(--space-md) 1.25rem; margin: 0 0 var(--space-md);
  box-shadow: 0 1px 2px var(--color-shadow);
}
main > section > ul > li, main > article > ul > li { padding: 0.55rem 0; border-top: var(--hairline) solid var(--color-line); }
main > section > ul > li:first-child, main > article > ul > li:first-child { border-top: 0; }
.muted { color: var(--color-muted); font-size: var(--font-size-small); }
details > summary { list-style: none; cursor: pointer; }
details > summary::-webkit-details-marker { display: none; }

/* buttons */
.btn-primary, .btn-secondary, .btn-danger, .menu-item, .menu-item-danger {
  font: inherit; font-size: var(--font-size-small); line-height: 1.4; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; gap: var(--space-xs);
  border-radius: var(--radius-pill); padding: 0.4rem 0.95rem;
  border: var(--hairline) solid var(--color-line-strong); background: var(--color-surface); color: var(--color-text);
  transition: background var(--motion), border-color var(--motion), color var(--motion);
}
.btn-primary { background: var(--color-brand); border-color: var(--color-brand); color: var(--color-brand-ink); font-weight: 600; }
.btn-primary:hover { filter: brightness(1.06); }
.btn-secondary:hover, .menu-item:hover { background: var(--color-surface-2); border-color: var(--color-faint); }
.btn-danger { color: var(--color-danger); border-color: var(--color-danger); background: transparent; }
.btn-danger:hover { background: var(--color-danger-soft); }
button:disabled { opacity: 0.5; cursor: not-allowed; }
form { display: inline; margin: 0; }
input[type="text"], input[type="date"], input[type="time"], select, textarea {
  font: inherit; color: var(--color-text); background: var(--color-surface);
  border: var(--hairline) solid var(--color-line-strong); border-radius: var(--radius-sm); padding: 0.5rem 0.65rem;
}
textarea { width: 100%; min-height: 6rem; resize: vertical; line-height: 1.6; }
input:focus, select:focus, textarea:focus { outline: none; border-color: var(--color-brand); box-shadow: 0 0 0 3px var(--color-brand-soft); }
label { display: block; font-size: var(--font-size-small); color: var(--color-muted); margin: var(--space-sm) 0 var(--space-xs); }

/* hint & menu */
.hint, .menu { position: relative; display: inline-block; }
.hint summary {
  width: 1.15rem; height: 1.15rem; border-radius: 50%; display: inline-grid; place-items: center;
  font-size: var(--font-size-tiny); color: var(--color-muted); border: var(--hairline) solid var(--color-line-strong);
}
.hint p {
  position: absolute; z-index: 3; left: 0; top: 1.6rem; width: 16rem; margin: 0;
  padding: var(--space-sm) 0.75rem; font-size: var(--font-size-small); font-weight: 400; color: var(--color-text);
  background: var(--color-surface); border: var(--hairline) solid var(--color-line); border-radius: var(--radius-sm);
  box-shadow: 0 6px 20px var(--color-shadow);
}
.menu summary {
  padding: 0 0.45rem; border-radius: var(--radius-sm); color: var(--color-faint); letter-spacing: 0.1em; text-align: right;
}
.menu summary:hover { background: var(--color-surface-2); color: var(--color-text); }
li:has(> .menu[open]), article:has(> .menu[open]), div:has(> .menu[open]) { position: relative; }
.menu[open] {
  position: absolute; right: 0; top: 0.35rem; z-index: 3; min-width: 8.5rem;
  display: flex; flex-direction: column; align-items: stretch; gap: 0.1rem; padding: 0.3rem;
  background: var(--color-surface); border: var(--hairline) solid var(--color-line); border-radius: var(--radius-sm);
  box-shadow: 0 10px 28px var(--color-shadow);
}
.menu[open] > summary { align-self: flex-end; margin-bottom: 0.15rem; }
.menu[open] > form { display: block; }
.menu .menu-item, .menu .menu-item-danger {
  width: 100%; justify-content: flex-start; border: 0; border-radius: var(--radius-sm); padding: 0.35rem 0.7rem;
  background: transparent; font-size: var(--font-size-small);
}
.menu .menu-item:hover, .menu .menu-item-danger:hover { background: var(--color-surface-2); text-decoration: none; }
.menu-item-danger { color: var(--color-danger); }

/* row menu */
main section li { position: relative; }
main section li:has(> .menu) { padding-right: 2.25rem; }
main section li > .menu:not([open]) { position: absolute; right: 0; top: 0.55rem; }
.todo-row .menu { margin-left: 0; }

/* goals */
.goals ul { display: grid; gap: var(--space-sm); }
.goals li { padding: 0 !important; border: 0 !important; }
.goal-row {
  display: flex; gap: 0.6rem; align-items: center; color: var(--color-text); text-decoration: none;
  padding: 0.7rem 0.9rem; border-radius: var(--radius-sm); background: var(--color-brand-soft);
}
.goal-row:hover { text-decoration: none; filter: brightness(0.98); }
.goal-row span:first-child {
  font-size: var(--font-size-tiny); color: var(--color-brand); font-weight: 600;
  border: var(--hairline) solid currentColor; border-radius: var(--radius-pill); padding: 0 0.5rem;
}
.goal-row span:nth-child(2) { font-weight: 600; }
.goal-row span:last-child { margin-left: auto; color: var(--color-muted); }
.goal-stats { display: flex; gap: var(--space-xl); margin: var(--space-sm) 0 var(--space-md); }
.goal-stats p { display: flex; flex-direction: column; margin: 0; color: var(--color-muted); font-size: var(--font-size-small); }

/* todos */
.todo-head { display: flex; justify-content: space-between; align-items: center; gap: var(--space-md); margin-bottom: var(--space-xs); }
.todo-head h1 { margin: 0; }
main > p:first-child a { font-size: var(--font-size-small); color: var(--color-muted); }
main > p.muted { margin-bottom: var(--space-lg); }
li > p:last-child { margin-bottom: 0; }
a[href^="#src-"] { font-size: var(--font-size-tiny); color: var(--color-brand); margin-left: 0.15em; vertical-align: 0.15em; }
details:not(.menu):not(.hint) > summary { color: var(--color-link); font-size: var(--font-size-small); padding: 0.25rem 0; }
details:not(.menu):not(.hint) > summary::before { content: "▸"; display: inline-block; width: 1em; transition: transform var(--motion); }
details:not(.menu):not(.hint)[open] > summary::before { transform: rotate(90deg); }
.todo-row, .reminder { display: flex; flex-wrap: wrap; gap: 0.6rem; align-items: center; }
.todo-row > a { color: var(--color-text); }
.todo-row form .btn-secondary {
  width: 1.25rem; height: 1.25rem; padding: 0; border-radius: 50%; font-size: 0; color: transparent;
  border: 1.5px solid var(--color-line-strong); background: var(--color-surface);
}
.todo-row form .btn-secondary:hover { border-color: var(--color-brand); background: var(--color-brand-soft); }
.todo-progress {
  min-width: 2.5rem; text-align: center; font-size: var(--font-size-tiny); font-weight: 600; color: var(--color-ok);
  background: var(--color-ok-soft); border-radius: var(--radius-pill); padding: 0.05rem 0.45rem;
}
.label-soon, .label-overdue, .label-plain { font-size: var(--font-size-small); border-radius: var(--radius-pill); padding: 0.05rem 0.55rem; }
.label-soon { color: var(--color-accent); background: var(--color-accent-soft); font-weight: 600; }
.label-overdue { color: var(--color-danger); background: var(--color-danger-soft); font-weight: 600; }
.label-plain { color: var(--color-muted); }
.lumi-dot {
  display: inline-block; width: 0.5rem; height: 0.5rem; border-radius: 50%;
  background: var(--color-brand); box-shadow: 0 0 0 3px var(--color-brand-soft);
}
.reminders { margin-bottom: var(--space-md); }
.reminder {
  background: var(--color-accent-soft); color: var(--color-text); border-radius: var(--radius);
  padding: 0.6rem 1rem; margin-bottom: var(--space-sm);
}

/* suggestions */
.suggestions { background: transparent !important; border: 0 !important; box-shadow: none !important; padding: 0 !important; }
.suggestion {
  background: var(--color-surface); border: var(--hairline) solid var(--color-line); border-left: 3px solid var(--color-brand);
  border-radius: var(--radius); padding: 0.9rem 1.15rem; margin-bottom: var(--space-sm); box-shadow: 0 1px 2px var(--color-shadow);
}
.suggestion p { margin: 0 0 0.35rem; }
.suggestion p:first-child { font-size: var(--font-size-tiny); color: var(--color-muted); font-weight: 600; letter-spacing: 0.04em; }
.suggestion p:nth-child(2) { font-weight: 600; }
.suggestion > p:has(> a:only-child) { display: inline-block; margin: var(--space-sm) var(--space-sm) 0 0; }
.suggestion > p > a:only-child {
  display: inline-flex; padding: 0.4rem 0.95rem; border-radius: var(--radius-pill); font-size: var(--font-size-small);
  background: var(--color-brand); color: var(--color-brand-ink); font-weight: 600; text-decoration: none;
}
.suggestion > form { display: inline-block; margin-top: var(--space-sm); margin-right: var(--space-sm); }

/* news */
.news-head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-md); }
.news-head a { font-size: var(--font-size-small); }
.news-list li { padding: 0.75rem 0; border-top: var(--hairline) solid var(--color-line); }
.news-list li:first-child { border-top: 0; }
.news-list li > a { color: var(--color-text); font-weight: 600; }
.news-list li > p { margin: 0.2rem 0 0; color: var(--color-muted); font-size: var(--font-size-small); }
.news > details { margin-top: var(--space-sm); font-size: var(--font-size-small); color: var(--color-muted); }
.news > details summary { color: var(--color-link); }

/* drawer & dialog */
[role="dialog"] > form { margin-right: var(--space-sm); }
[role="dialog"] > a:last-child, .drawer > a:last-child {
  display: inline-flex; align-items: center; padding: 0.4rem 0.95rem; border-radius: var(--radius-pill);
  border: var(--hairline) solid var(--color-line-strong); color: var(--color-text); font-size: var(--font-size-small);
}
[role="dialog"] > a:last-child:hover, .drawer > a:last-child:hover { background: var(--color-surface-2); text-decoration: none; }
.drawer > a:last-child { margin-top: var(--space-lg); }
.backdrop { position: fixed; inset: 0; z-index: 4; background: var(--color-scrim); }
[role="dialog"] {
  position: fixed; z-index: 5; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: min(28rem, calc(100% - 2 * var(--space-md))); max-height: calc(100% - 4rem); overflow: auto;
  background: var(--color-surface); color: var(--color-text);
  border: var(--hairline) solid var(--color-line); border-radius: 0.875rem; padding: 1.25rem 1.5rem;
  box-shadow: 0 24px 60px var(--color-shadow);
}
[role="dialog"] h2 { margin-bottom: var(--space-md); }
.drawer {
  top: 0; right: 0; bottom: 0; left: auto; transform: none; z-index: 4;
  width: min(30rem, 100%); max-height: none; border-radius: 0; border-width: 0 0 0 var(--hairline);
  padding: var(--space-lg) var(--space-lg) 7rem; overflow: auto;
  box-shadow: -12px 0 40px var(--color-shadow);
}
.drawer h2 { font-size: 1.3rem; line-height: 1.4; }
.drawer h3 { font: 600 var(--font-size-small)/1.4 var(--font-sans); color: var(--color-muted); letter-spacing: 0.04em; margin-top: var(--space-lg); }
.drawer ul { list-style: disc; padding-left: 1.2rem; }
.drawer li { padding: 0.15rem 0; }

/* bubble */
.bubble {
  position: fixed; right: var(--space-lg); bottom: var(--space-lg); z-index: 6;
  display: flex; flex-direction: column; gap: 0.1rem; max-width: 17rem;
  padding: 0.8rem 1.1rem 0.8rem 2.75rem; border-radius: 1.1rem 1.1rem 0.3rem 1.1rem;
  background: var(--color-text); color: var(--color-bg); text-decoration: none;
  font-size: var(--font-size-small); line-height: 1.5;
  box-shadow: 0 10px 30px var(--color-shadow);
  transition: transform var(--motion);
}
.bubble::before {
  content: ""; position: absolute; left: 1rem; top: 1rem; width: 1rem; height: 1rem; border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, #ffd27a, var(--color-brand) 70%);
}
.bubble:hover { transform: translateY(-2px); text-decoration: none; }

/* toast */
.toast {
  position: fixed; z-index: 7; left: 50%; bottom: var(--space-lg); transform: translateX(-50%);
  display: flex; gap: var(--space-md); align-items: center; justify-content: space-between;
  padding: 0.6rem 0.75rem 0.6rem 1.1rem; border-radius: var(--radius-pill);
  background: var(--color-text); color: var(--color-bg); font-size: var(--font-size-small);
  box-shadow: 0 10px 30px var(--color-shadow);
  animation-name: toast-out; animation-duration: var(--motion); animation-delay: var(--undo-wait);
  animation-fill-mode: forwards;
}
.toast button { background: transparent; color: inherit; border-color: currentColor; }
@keyframes toast-out { to { opacity: 0; visibility: hidden; } }

/* chat */
main > .msg-user, main > .msg-lumi { box-shadow: none; }
.msg-user {
  margin: var(--space-md) 0 var(--space-sm) auto !important; width: fit-content; max-width: 80%;
  background: var(--color-brand) !important; color: var(--color-brand-ink); border: 0 !important;
  border-radius: 1.1rem 1.1rem 0.3rem 1.1rem !important; padding: 0.6rem 1rem !important;
}
.msg-user p { margin: 0; }
.msg-lumi { position: relative; max-width: 88%; margin-left: 2.25rem !important; border-radius: 0.3rem 1.1rem 1.1rem 1.1rem !important; }
.msg-lumi::before {
  content: ""; position: absolute; left: -2.1rem; top: 0.35rem; width: 1.5rem; height: 1.5rem; border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, #ffd27a, var(--color-brand) 70%);
}
.msg-lumi > p:first-child + p { border-top: var(--hairline) solid var(--color-line); padding-top: 0.75rem; margin-top: 0.75rem; }
.msg-lumi > p { margin-bottom: 0.3rem; }
.msg-lumi > form { display: inline-block; margin: var(--space-sm) var(--space-sm) 0 0; }
main > form:last-of-type:has(textarea) {
  position: sticky; bottom: var(--space-md); display: flex; gap: var(--space-sm); align-items: flex-end;
  margin-top: var(--space-lg); padding: var(--space-sm); background: var(--color-surface);
  border: var(--hairline) solid var(--color-line); border-radius: 1rem; box-shadow: 0 8px 24px var(--color-shadow);
}
main > form:last-of-type:has(textarea) textarea { border: 0; min-height: 2.75rem; height: 2.75rem; box-shadow: none; background: transparent; }
main > form:last-of-type:has(textarea) .btn-primary { flex: none; }
.ask {
  margin-bottom: var(--space-md); background: var(--color-brand-soft); border-radius: var(--radius); padding: 0.75rem 1rem;
}
.steps { margin: var(--space-sm) 0 0; padding: 0.5rem 0.75rem; list-style: none; border-left: 2px solid var(--color-line-strong); }
.steps li { position: relative; padding: 0.15rem 0 0.15rem 0.9rem; font-size: var(--font-size-small); }
.steps li::before { content: ""; position: absolute; left: -1.15rem; top: 0.65rem; width: 0.5rem; height: 0.5rem; border-radius: 50%; background: var(--color-line-strong); }
.step-done { color: var(--color-muted); }
.step-doing { color: var(--color-text); font-weight: 600; }
.step-doing::before { background: var(--color-brand) !important; box-shadow: 0 0 0 3px var(--color-brand-soft); animation: pulse 1.4s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: 0.35; } }

/* small screens */
@media (max-width: 40rem) {
  body > header { gap: var(--space-sm); padding: 0.6rem var(--space-md); }
  nav a { padding: 0.3rem 0.55rem; }
  main { padding-top: var(--space-lg); }
  h1 { font-size: 1.45rem; }
  main > section, main > article, .card { padding: var(--space-md); }
  .bubble { right: var(--space-sm); bottom: var(--space-sm); max-width: 14rem; }
  .drawer { width: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  :root { --motion: 0s; --undo-wait: 0s; }
  * { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; }
  .toast { animation: none; opacity: 0; visibility: hidden; }
}
`.trim();
}
```

## 4. 验收标准

每条都必须可测试,编号唯一,测试名以编号开头。

- AC-1:`themeCss()` 不含任何中文字符(`/[一-鿿]/` 不匹配)
- AC-2:`themeCss()` 不含 `url(`、`@import`、`@font-face`
- AC-3:`themeCss()` 含 `@media (prefers-color-scheme: dark)`,且这个块里重新定义了 `--color-bg`、`--color-surface`、`--color-text`、`--color-brand`
- AC-4:`themeCss()` 含 `@media (max-width: 40rem)` 和 `@media (prefers-reduced-motion: reduce)`
- AC-5:顶部导航的样式选择器是 `body > header`(含 `@media (max-width: 40rem)` 块里那条);`themeCss()` 不匹配正则 `/(^|\})\s*header\s*\{/m`(即没有选择器只写 `header` 的规则)
- AC-6:已有测试全部不改、全部通过(包括 `tests/server/skeleton.test.ts` 的 AC-11 和 `tests/server/ask-top.test.ts` 的 AC-5)

## 5. 测试要求

- 单元测试:新增 `tests/server/theme-visual.test.ts`,覆盖 AC-1 至 AC-5
- 授权修改的已有测试:无
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/server/theme.ts`(整体替换为第 3.1 节内容)
- 测试:`tests/server/theme-visual.test.ts`、`tests/helpers/**`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/server/pages/**`、`src/server/handler.ts`、`src/server/copy.ts`、`src/schemas/**`、`src/pa/**`、`src/assistant/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 主题文件约 370 行,全部来自第 3.1 节
- 颜色和 px 仍只出现在 `src/server/theme.ts`(P-04 AC-11 照旧扫描页面与处理函数)

## 8. 发布、回滚与线上核实判据

- 验收:Claude 逐字比对 PR 里的 `src/server/theme.ts` 与第 3.1 节代码块(不一致即退回);再用演示数据在云端浏览器逐页截图(浅色、深色、手机宽度)
- 用户本机:`pnpm lumi serve` 后打开 http://localhost:4173,看板应是暖白底、白色卡片、蓝色胶囊导航
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;`src/server/theme.ts` 与第 3.1 节逐字一致;回执完整

## 10. 开放问题

无
