# P-30 落地 v6 视觉：Lumi 泡泡、玻璃主题、音效与问候

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:设计文档「v6 完整视觉方案」(用户 12-20 01:06 定稿);本 spec 已写全所需信息
- 依赖的前置 spec:P-29
- 推荐模型:grok-4.7

## 1. 背景与目标

用户 12-20 确认 v6 视觉定稿:浅色柔光晕液态玻璃、通透的 Lumi 泡泡(WebGL)、工作泡泡、开屏、从泡泡拉出的对话板块、25 个音效。
Claude 已在云端把它接进真实产品并跑通全部测试(1114 个通过)和全页面点击截图(桌面 1280×820、手机 390×844,控制台无错误)。

前端行为全部在一个同源静态脚本 `public/lumi.js` 里;页面 HTML 只多一个 `<script src="/assets/lumi.js" defer></script>`。
这改变了 P-04「页面没有脚本」的约定:改为「页面唯一允许的脚本是同源的 /assets/lumi.js;不允许内联脚本和事件属性」。没有脚本时页面照常可用(渐进增强)。

## 2. 范围

做:

1. 新增静态资源路由 `GET /assets/<name>`,只认 `lumi.js` 和 `sfx/<2~12 个小写字母>.mp3`,文件从仓库的 `public/` 读
2. CSP 放开同源脚本、媒体、连接、iframe;`<head>` 加脚本标签;`<body>` 加 `data-page`;紧跟一个背景光晕层
3. 看板标题换成按时段的问候 +「交给我吧。」,下面一行状态(做好几件、几件要你定、在盯几件)
4. 主题、脚本、音效、测试辅助文件从 `specs/assets/P-30/` 原样复制
5. 已有测试里「页面不含 `<script`」的断言改为「去掉唯一允许的脚本后不含」;取消深色主题的测试改为只断言浅色

不做(明确写出):

- 改任何页面的结构、路由语义、文案(问候和状态两条除外)
- 深色主题(用户明确只要浅色)
- 对 `public/lumi.js` 做 lint(它是浏览器脚本,用 `node --check` 验证即可;eslint 忽略 `public/**`)

## 3. 接口与数据结构

### 3.1 原样复制的文件(逐字节相同)

| 来源 | 目标 |
|---|---|
| `specs/assets/P-30/theme.ts.txt` | `src/server/theme.ts`(整文件替换) |
| `specs/assets/P-30/lumi.js.txt` | `public/lumi.js` |
| `specs/assets/P-30/page-script.ts.txt` | `tests/helpers/page-script.ts` |
| `specs/assets/P-30/sfx/*.mp3`(25 个) | `public/sfx/`(同名) |

25 个音效名:add ask beat check close decide deliver drawer hover nav open pop quiet remind remove reply save select send step undo wake watchoff watchon work。复制用 `cp`,不要重新生成或改写。

### 3.2 源码改动(逐字照抄下面的 diff)

```diff
diff --git a/eslint.config.js b/eslint.config.js
index f9c71de..7711dbd 100644
--- a/eslint.config.js
+++ b/eslint.config.js
@@ -3,7 +3,7 @@ import tseslint from "typescript-eslint";
 
 export default tseslint.config(
   {
-    ignores: ["node_modules/**", "dist/**", "coverage/**"],
+    ignores: ["node_modules/**", "dist/**", "coverage/**", "public/**"],
   },
   eslint.configs.recommended,
   tseslint.configs.recommended,
diff --git a/src/cli/main.ts b/src/cli/main.ts
index c4cc897..9af9149 100644
--- a/src/cli/main.ts
+++ b/src/cli/main.ts
@@ -13,6 +13,16 @@ process.on("SIGINT", () => {
   controller.abort();
 });
 
+const ASSETS = new URL("../../public/", import.meta.url);
+
+function readAsset(name: string): Uint8Array | null {
+  try {
+    return readFileSync(new URL(name, ASSETS));
+  } catch {
+    return null;
+  }
+}
+
 const traced = new Set<string>();
 
 function writeTrace(runId: string, line: string): void {
@@ -69,7 +79,7 @@ export function requestPath(url: string | undefined): string {
   }
 }
 
-function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string): void {
+function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string | Uint8Array): void {
   if (res.writableEnded) return;
   res.writeHead(status, headers);
   res.end(body);
@@ -109,7 +119,7 @@ function listen(opts: {
           body: Buffer.concat(chunks).toString("utf8"),
         })
         .then((response) => {
-          send(res, response.status, response.headers, response.body);
+          send(res, response.status, response.headers, response.bytes ?? response.body);
         })
         .catch(() => {
           send(res, 500, { "content-type": "text/plain; charset=utf-8" }, "");
@@ -166,6 +176,7 @@ const code = launched
   writeFile,
   listFiles,
   listen,
+  readAsset,
 })
   : 0;
 
diff --git a/src/cli/run.ts b/src/cli/run.ts
index 3cf8425..adb5791 100644
--- a/src/cli/run.ts
+++ b/src/cli/run.ts
@@ -209,6 +209,7 @@ export interface CliDeps {
   writeFile?: (path: string, content: string) => void;
   readFile?: (path: string) => string | null;
   listFiles?: (dir: string) => string[];
+  readAsset?: (name: string) => Uint8Array | null;
   listen?: (opts: {
     host: "127.0.0.1";
     port: number;
diff --git a/src/cli/serve.ts b/src/cli/serve.ts
index bf5a18d..91463ef 100644
--- a/src/cli/serve.ts
+++ b/src/cli/serve.ts
@@ -461,6 +461,7 @@ export async function runServe(deps: CliDeps): Promise<number> {
     },
     briefingJobState: () => worker.briefingJobState(),
     readReport,
+    readAsset: deps.readAsset,
   });
 
   let server: { close(): Promise<void> };
diff --git a/src/server/copy.ts b/src/server/copy.ts
index ea758ae..a812124 100644
--- a/src/server/copy.ts
+++ b/src/server/copy.ts
@@ -43,6 +43,12 @@ export const COPY = {
   chatTitle: "和 Lumi 说话",
   chatHello: "我是 Lumi，你的私人助理。有事随时告诉我。",
   boardTitle: "看板",
+  boardGreeting: (hour: number): string => (hour < 5 ? "晚上好" : hour < 11 ? "早上好" : hour < 18 ? "下午好" : "晚上好"),
+  boardGreetingTail: "交给我吧。",
+  boardStatus: (ready: number, decide: number, watching: number): string =>
+    (ready > 0 ? `我做好了 ${ready} 件，放在泡泡里。` : "做好的你都看过了。") +
+    (decide > 0 ? `有 ${decide} 件要你定。` : "没有要你定的事。") +
+    `我在盯 ${watching} 件。`,
   newsTitle: "AI 早报",
   newsEmpty: "今天的早报还没生成。",
   newsFailed: "新闻生成失败",
diff --git a/src/server/handler.ts b/src/server/handler.ts
index 30ed50b..dc57030 100644
--- a/src/server/handler.ts
+++ b/src/server/handler.ts
@@ -1,3 +1,5 @@
+import { visibleSuggestions } from "../pa/attention.js";
+import { localDate } from "../pa/clock.js";
 import { EMPTY_MEMORY_MD } from "../pa/memory-md.js";
 import { readNewsCard } from "../pa/chat.js";
 import { enqueue, latestListMaterial, newId, type EnqueueInput } from "../pa/index.js";
@@ -65,6 +67,7 @@ export interface AppResponse {
   status: number;
   headers: Record<string, string>;
   body: string;
+  bytes?: Uint8Array;
 }
 
 export interface UndoState {
@@ -82,9 +85,11 @@ export interface HandlerContext {
   readReport: (reportId: string) => Report | null;
   briefingJobState: () => { running: boolean; startedAt: string | null };
   undoState?: UndoState;
+  readAsset?: (name: string) => Uint8Array | null;
 }
 
 const FORM_WAIT_MS = 1000;
+const ASSET_NAME = /^(lumi\.js|sfx\/[a-z]{2,12}\.mp3)$/;
 const BRIEFING_ID = /^b_\d{4}-\d{2}-\d{2}_[a-z0-9]{4}$/;
 const REPORT_ID = /^\d{4}-\d{2}-\d{2}-ai$/;
 const NEWS_CARD_ID = /^[A-Za-z0-9_-]{1,20}$/;
@@ -432,6 +437,23 @@ export function createHandler(ctx: HandlerContext): (req: AppRequest) => Promise
     });
   }
 
+  function boardGreeting(now: Date): { hour: number; ready: number; decide: number; watching: number } {
+    const todos = ctx.store.read("todos", todosFileSchema, { version: 1, items: [] }).items;
+    const goals = ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items;
+    const cards = visibleSuggestions(
+      ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items,
+      todos, ctx.userId, localDate(now), now, goals,
+    );
+    const watching = ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items
+      .filter((item) => item.userId === ctx.userId && item.status === "active").length;
+    return {
+      hour: now.getHours(),
+      ready: cards.filter((card) => card.kind === "ready").length,
+      decide: cards.filter((card) => card.kind !== "ready" && card.kind !== "trim").length,
+      watching,
+    };
+  }
+
   function boardResponse(
     query: URLSearchParams,
     override: TodoDialogState | null,
@@ -452,6 +474,7 @@ export function createHandler(ctx: HandlerContext): (req: AppRequest) => Promise
       reminders: remindersHtml(),
       goals: renderGoalBlock(loadGoals(ctx.store, ctx.userId, now)),
       suggestions: suggestionsHtml(),
+      greeting: boardGreeting(now),
       dialog: todoDialog ?? goals ?? frame.dialog,
       toast: frame.toast,
       top: frame.top,
@@ -706,10 +729,21 @@ export function createHandler(ctx: HandlerContext): (req: AppRequest) => Promise
     return submit({ type: "card_decline", payload: { messageId }, dedupeKey: key }, "/chat", false);
   }
 
+  function assetResponse(method: string, name: string): AppResponse {
+    if (method !== "GET") return methodNotAllowed("GET");
+    const match = ASSET_NAME.exec(name);
+    if (match === null || ctx.readAsset === undefined) return notFound();
+    const bytes = ctx.readAsset(name);
+    if (bytes === null) return notFound();
+    const type = name.endsWith(".js") ? "text/javascript; charset=utf-8" : "audio/mpeg";
+    return { status: 200, headers: { "content-type": type, "cache-control": "no-cache" }, body: "", bytes };
+  }
+
   return async (req) => {
     const method = req.method.toUpperCase();
     if (!allowedHost(header(req.headers, "host"), ctx.port)) return forbidden();
     const target = splitTarget(req.path);
+    if (target.pathname.startsWith("/assets/")) return assetResponse(method, target.pathname.slice("/assets/".length));
     const route = routeOf(target.pathname);
 
     const todoPost = /^\/todos\/(t_[a-z0-9]{12})\/(done|undo-done|tick|edit|reorder|delete|date)$/.exec(target.pathname);
diff --git a/src/server/pages/board.ts b/src/server/pages/board.ts
index 1ddda1f..cf2aaf4 100644
--- a/src/server/pages/board.ts
+++ b/src/server/pages/board.ts
@@ -162,9 +162,13 @@ export function renderNewsBlock(body: string): string {
   ].join("");
 }
 
-export function renderBoardPage(input: Frame & { newsBody: string; drawer?: string; todos?: string; reminders?: string; goals?: string; suggestions?: string; bubble?: Bubble }): string {
+export function renderBoardPage(input: Frame & { newsBody: string; drawer?: string; todos?: string; reminders?: string; goals?: string; suggestions?: string; bubble?: Bubble; greeting?: { hour: number; ready: number; decide: number; watching: number } }): string {
+  const g = input.greeting;
+  const head = g === undefined
+    ? `<h1>${escapeHtml(COPY.boardTitle)}</h1>`
+    : `<h1 class="board-hello">${escapeHtml(COPY.boardGreeting(g.hour))}，<em>${escapeHtml(COPY.boardGreetingTail)}</em></h1><p class="board-status">${escapeHtml(COPY.boardStatus(g.ready, g.decide, g.watching))}</p>`;
   const body = [
-    `<h1>${escapeHtml(COPY.boardTitle)}</h1>`,
+    head,
     input.reminders ?? renderReminders(),
     renderGoals(input.goals ?? ""),
     renderTodos(input.todos ?? ""),
@@ -175,6 +179,7 @@ export function renderBoardPage(input: Frame & { newsBody: string; drawer?: stri
   return renderPage({
     title: COPY.boardTitle,
     nav: "board",
+    page: "board",
     body,
     bubble: input.bubble ?? true,
     dialog: input.dialog,
diff --git a/src/server/pages/layout.ts b/src/server/pages/layout.ts
index 31bafb3..6b74166 100644
--- a/src/server/pages/layout.ts
+++ b/src/server/pages/layout.ts
@@ -2,7 +2,8 @@ import { escapeHtml } from "../../page/render.js";
 import { COPY } from "../copy.js";
 import { themeCss } from "../theme.js";
 
-const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'";
+const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-src 'self'; form-action 'self'";
+const SKY = '<div class="sky" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>';
 
 export type Nav = "board" | "watches" | "about" | "other" | "hidden";
 
@@ -21,6 +22,7 @@ export interface PageInput {
   toast?: string;
   top?: string;
   refresh?: boolean | number;
+  page?: string;
 }
 
 function isGoal(bubble: Bubble): bubble is { kind: "goal"; ctx: string } {
@@ -73,8 +75,10 @@ export function renderPage(input: PageInput): string {
     refresh,
     `<title>${escapeHtml(input.title)}</title>`,
     `<style>${themeCss()}</style>`,
+    '<script src="/assets/lumi.js" defer></script>',
     "</head>",
-    "<body>",
+    `<body data-page="${escapeHtml(input.page ?? input.nav)}">`,
+    SKY,
     `<header><a class="brand" href="/">${escapeHtml(COPY.brand)}</a>${navHtml(input.nav)}</header>`,
     "<main>",
     input.top ?? "",
```

要点:`AppResponse.body` 仍是 string;二进制走新增的可选 `bytes`。`readAsset` 由 `src/cli/main.ts` 注入,读 `new URL("../../public/", import.meta.url)` 下的文件,读不到返回 null。

### 3.3 已有测试的改动(授权)

1. 下面 14 个文件里,每一处 `expect(X).not.toContain("<script")`、`expect(X).not.toMatch(/<script/i)` 改成 `expect(withoutLumiScript(X)).not.…`(其余不变),并在文件顶部加 `import { withoutLumiScript } from "../helpers/page-script.js";`:
   `tests/server/skeleton.test.ts`、`tests/server/goals.test.ts`、`tests/server/watches-page.test.ts`、`tests/server/chat.test.ts`、`tests/server/goal-list.test.ts`、`tests/server/suggestions.test.ts`、`tests/server/handler.test.ts`、`tests/server/chat-steps.test.ts`、`tests/server/news-drawer.test.ts`、`tests/server/memory.test.ts`、`tests/server/watches-records.test.ts`、`tests/server/chat-news.test.ts`、`tests/server/brief.test.ts`、`tests/server/todos.test.ts`
2. `tests/server/watches-page.test.ts` 里 `expect(html.toLowerCase()).not.toContain("</script")` 同样包一层 `withoutLumiScript`
3. 其余四个文件逐字照抄下面的 diff:

```diff
diff --git a/tests/server/ask-top.test.ts b/tests/server/ask-top.test.ts
index 9c6ab29..2aec2fc 100644
--- a/tests/server/ask-top.test.ts
+++ b/tests/server/ask-top.test.ts
@@ -62,5 +62,5 @@ describe("ask bar at top", () => {
     const page = await boot.handler(getRequest(`/?ask=${DONE}`, {}, boot.port));
     expect(page.status).toBe(200);
-    expectAskLeads(page.body, "<h1>看板</h1>");
+    expectAskLeads(page.body, '<h1 class="board-hello">');
   });
 
@@ -119,5 +119,5 @@ describe("ask bar at top", () => {
       const page = await pending;
       expect(page.body).not.toContain(ASKING);
-      expect(mainInner(page.body).startsWith("<h1>看板</h1>")).toBe(true);
+      expect(mainInner(page.body).startsWith('<h1 class="board-hello">')).toBe(true);
     }
   });
diff --git a/tests/server/handler.test.ts b/tests/server/handler.test.ts
index 3c73641..9b676bd 100644
--- a/tests/server/handler.test.ts
+++ b/tests/server/handler.test.ts
@@ -13,7 +13,8 @@ import {
   tagEventAttributes,
 } from "./helpers/harness.js";
+import { withoutLumiScript } from "../helpers/page-script.js";
 
 const CSP =
-  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'";
+  "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-src 'self'; form-action 'self'";
 
 function layoutAssertions(html: string): void {
@@ -309,5 +310,5 @@ describe("server handler", () => {
     const page = await harness.handler(getRequest("/", {}, harness.port));
     expect(page.body).toContain(escaped);
-    expect(page.body).not.toContain("<script");
+    expect(withoutLumiScript(page.body)).not.toContain("<script");
     expect(page.body).not.toContain("<iframe");
     expect(page.body).not.toContain("<img");
diff --git a/tests/server/theme-touchups.test.ts b/tests/server/theme-touchups.test.ts
index c5705d2..ccb135f 100644
--- a/tests/server/theme-touchups.test.ts
+++ b/tests/server/theme-touchups.test.ts
@@ -59,5 +59,5 @@ describe("P-29 视觉小修", () => {
       'it("AC-1: themeCss() 不含任何中文字符"',
       'it("AC-2: themeCss() 不含 url(、@import、@font-face"',
-      'it("AC-3: 深色媒体查询重新定义背景、表面、文字和品牌色"',
+      'it("AC-3: 只有浅色主题（P-31 起取消深色）"',
       'it("AC-4: themeCss() 含窄屏与减少动态效果媒体查询"',
       'it("AC-5: 顶部导航选择器是 body > header，窄屏同样，且没有只写 header 的规则"',
diff --git a/tests/server/theme-visual.test.ts b/tests/server/theme-visual.test.ts
index 2f3cfe2..6f00e05 100644
--- a/tests/server/theme-visual.test.ts
+++ b/tests/server/theme-visual.test.ts
@@ -31,11 +31,8 @@ describe("P-15 商业化视觉", () => {
   });
 
-  it("AC-3: 深色媒体查询重新定义背景、表面、文字和品牌色", () => {
+  it("AC-3: 只有浅色主题（P-31 起取消深色）", () => {
     const css = themeCss();
-    expect(css).toContain("@media (prefers-color-scheme: dark)");
-    const block = braceBlock(css, "@media (prefers-color-scheme: dark)");
-    for (const name of ["--color-bg", "--color-surface", "--color-text", "--color-brand"]) {
-      expect(block).toContain(`${name}:`);
-    }
+    expect(css).not.toContain("prefers-color-scheme: dark");
+    expect(css).toContain("color-scheme: light");
   });
 
@@ -126,5 +123,5 @@ describe("P-27 手机宽度目标行", () => {
       'it("AC-1: themeCss() 不含任何中文字符"',
       'it("AC-2: themeCss() 不含 url(、@import、@font-face"',
-      'it("AC-3: 深色媒体查询重新定义背景、表面、文字和品牌色"',
+      'it("AC-3: 只有浅色主题（P-31 起取消深色）"',
       'it("AC-4: themeCss() 含窄屏与减少动态效果媒体查询"',
       'it("AC-5: 顶部导航选择器是 body > header，窄屏同样，且没有只写 header 的规则"',
```

## 4. 验收标准

- AC-1:`GET /assets/lumi.js` 返回 200,`content-type` 为 `text/javascript; charset=utf-8`,`cache-control` 为 `no-cache`,`bytes` 等于 `readAsset("lumi.js")` 的返回值
- AC-2:`GET /assets/sfx/pop.mp3` 返回 200,`content-type` 为 `audio/mpeg`
- AC-3:`/assets/../package.json`、`/assets/sfx/../lumi.js`、`/assets/lumi.css`、`/assets/sfx/Pop.mp3`、`/assets/sfx/a.mp3`、`/assets/` 返回 404,且不调用 `readAsset`;`readAsset` 未提供或返回 null 时返回 404
- AC-4:`POST /assets/lumi.js` 返回 405;Host 不对时 `/assets/lumi.js` 返回 403
- AC-5:看板、追踪、关于、对话、待办详情、目标详情各页:CSP meta 等于 3.2 节的新 CSP;`<script` 只出现一次,且就是 `<script src="/assets/lumi.js" defer></script>`,位于 `</head>` 之前;不含 ` onclick=`、` onload=`、` onerror=`
- AC-6:各页 `<body data-page="…">` 紧跟 `<div class="sky" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>`;看板为 `data-page="board"`,对话页为 `data-page="hidden"`
- AC-7:`GET /` 的 main 里有 `<h1 class="board-hello">`,问候按服务端当前小时(0–4 晚上好、5–10 早上好、11–17 下午好、18–23 晚上好),后接 `<p class="board-status">`;状态里的三个数分别等于看得见的「已备好」建议数、其余要定的建议数(不含已备好与清理)、该用户进行中的追踪数。测试里的当前时间用 `new Date(年, 月, 日, 时)` 按本地时区构造,不要用带 Z 的字符串
- AC-8:`COPY.boardStatus(0,0,2)` 等于 `做好的你都看过了。没有要你定的事。我在盯 2 件。`;`COPY.boardStatus(1,3,0)` 等于 `我做好了 1 件，放在泡泡里。有 3 件要你定。我在盯 0 件。`
- AC-9:下表每个文件的 SHA-256 等于表中的值(测试里读目标文件算哈希;测试不读 `specs/` 目录)

| 文件 | SHA-256 |
|---|---|
| `src/server/theme.ts` | `4b39a2e05f1ba8ac4040267e9c07a5e74dd8414f46f7489773c98258cbbab45e` |
| `public/lumi.js` | `b7465766993aa20eed828e002731ba3138bf5cf3c7972e094f51d775e57f7c23` |
| `tests/helpers/page-script.ts` | `9c23dca618506be7c405cb7e967af5065ba2fb535a4cec0003ad04effc081b5f` |
| `public/sfx/add.mp3` | `9d696e6f4d7e3418fe804e70a68e70f59f8ff6e4a56d384a34b3b6cb22d5deb7` |
| `public/sfx/ask.mp3` | `b4ce4a95af861bac19c4ff3f5f4b67aa987f35ddecb7c822dfc8656dafd1b91b` |
| `public/sfx/beat.mp3` | `2e94a8ca97ac78bf766aba62e45e7a6853c0bedac80a130848d4568fbb14826c` |
| `public/sfx/check.mp3` | `cacd3536c0ccef1e32fc5e3a3f6ab7d3a95355c6ce7978cf8a1bee582f44d9f6` |
| `public/sfx/close.mp3` | `a83c55f657186c8cb05c409396ed900b37d22bbeccbeb0d117dd7b905f479f04` |
| `public/sfx/decide.mp3` | `34490e352184b3f0b3b336d35fd1442de03461187c9085b1d658217f3346e5a2` |
| `public/sfx/deliver.mp3` | `dae4e0cee963ac5e0f05cfcbf1ab1ce32deae1dbf521119f00fcaa70d3d205a5` |
| `public/sfx/drawer.mp3` | `9a9fd7f7335555a1e662625a39b68beb991a44a0fcb4d6424e1fdea9858a4aa5` |
| `public/sfx/hover.mp3` | `d81f336c6b08e18760ccec4442ef7a05083ed902961423525cf10d92f0534571` |
| `public/sfx/nav.mp3` | `1bef337a13fbda1c14b2cfbfd1cbb08f80dbe3e14012eff879559e178e3f318b` |
| `public/sfx/open.mp3` | `c5c789cf406c46dde0db6d42ad40ec2b5a5806f954a8fe7500dda302de1bb172` |
| `public/sfx/pop.mp3` | `2bb6b3e356997bc3142e5a494439412477d03949553d3ab265d9b5e7591e2a2f` |
| `public/sfx/quiet.mp3` | `f84908ded45cc66c171abd8d88bff3363eb4d0511d9b9f5df52046918d8241a7` |
| `public/sfx/remind.mp3` | `b679732c4113faaf424285900dfb7c46129338d7281c33d0a5ca66f66ed9cab8` |
| `public/sfx/remove.mp3` | `6e4c435c3eb1b6e2aa1784944f05af63aa9d581a116de9a7a6e2fce7a488a7f4` |
| `public/sfx/reply.mp3` | `3d59b1c4f1cc0abd9cdb78fad562950ffc75a41981bda056d9bd7ee05be11204` |
| `public/sfx/save.mp3` | `6a13d0b512991cd3f6c52a0db3b5b04088a03539a4cd7ed3dac1da9194254f62` |
| `public/sfx/select.mp3` | `e7d2a4a3d8d2e12fc55715b4887bf84808ebc37e3090171bd76e1fb9e526afc7` |
| `public/sfx/send.mp3` | `9cf6436f7e070043b4e79f391fb62ad503e85a83268d0048533759b90e3a8d16` |
| `public/sfx/step.mp3` | `05cd43ab4c2c90ac71bb8aee27c1f9c8e072b0fde93d5453bb220c7150fd8846` |
| `public/sfx/undo.mp3` | `30da8f6e206d2a9129ae38325c7eedc3e15a60a007b4a4c89113241f66fc98bb` |
| `public/sfx/wake.mp3` | `c412712560aacde69a4e11a2d27d684417c4c84f18017a27a1b833881421ac91` |
| `public/sfx/watchoff.mp3` | `f5038e5c5b4846a4a2a68713492bf3911ccdf1a5884f20a49c5a47dd911fd448` |
| `public/sfx/watchon.mp3` | `548a19c97a7f2a11621f6e12e50ed1764ae22c301d45f1810d74c4b3552c0889` |
| `public/sfx/work.mp3` | `173a5340859922141bd2a33d6bdb393fc9d81ae43e1fcc64f3a2a156371129ca` |

- AC-10:`themeCss()` 不含 `prefers-color-scheme: dark`,含 `color-scheme: light`;仍不含中文、`url(`、`@import`、`@font-face`
- AC-11:3.3 节以外的已有测试不改,全部通过;pnpm lint、typecheck、test 通过

## 5. 测试要求

- 单元测试:新增 `tests/server/visual-v6.test.ts`,覆盖 AC-1 至 AC-10
- 授权修改的已有测试:3.3 节列出的 17 个文件,只做 3.3 节写明的改动
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/server/theme.ts`、`src/server/handler.ts`、`src/server/copy.ts`、`src/server/pages/layout.ts`、`src/server/pages/board.ts`
- `src/cli/main.ts`、`src/cli/run.ts`、`src/cli/serve.ts`
- `public/**`、`eslint.config.js`
- 测试:`tests/server/visual-v6.test.ts`、`tests/helpers/**`、`tests/server/skeleton.test.ts`、`tests/server/goals.test.ts`、`tests/server/watches-page.test.ts`、`tests/server/chat.test.ts`、`tests/server/goal-list.test.ts`、`tests/server/suggestions.test.ts`、`tests/server/handler.test.ts`、`tests/server/chat-steps.test.ts`、`tests/server/news-drawer.test.ts`、`tests/server/memory.test.ts`、`tests/server/watches-records.test.ts`、`tests/server/chat-news.test.ts`、`tests/server/brief.test.ts`、`tests/server/todos.test.ts`、`tests/server/ask-top.test.ts`、`tests/server/theme-visual.test.ts`、`tests/server/theme-touchups.test.ts`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/schemas/**`、`src/pa/**`、`src/assistant/**`、`src/agent/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 改动行数:3.1 节原样复制的文件(`public/lumi.js` 约 1300 行、`src/server/theme.ts` 约 470 行、25 个音效)不计入「约 400 行」的限制;其余手写改动约 250 行
- 静态资源每次读盘,不缓存在内存;`cache-control: no-cache`
- 不引入任何外部域名:CSP 只放开 `'self'`(图片另允许 `data:`)

## 8. 发布、回滚与线上核实判据

- 云端:Claude 用演示数据和假模型启动服务,桌面 1280×820、手机 390×844 各点一遍:开屏、看板问候与泡泡、悬停提示、拉出对话板块并发消息、专注、要你定的泡泡、追踪、关于、待办详情、目标详情、早报、对话页;控制台无错误
- 本机:用户真模型再走一遍演示
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过;`node --check public/lumi.js` 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
