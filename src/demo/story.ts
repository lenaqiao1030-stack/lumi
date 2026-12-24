import { localDate } from "../pa/clock.js";
import { escapeHtml } from "../page/render.js";
import {
  materialsFileSchema, runsFileSchema, suggestionsFileSchema, todosFileSchema, watchesFileSchema,
  type Run, type Suggestion,
} from "../schemas/index.js";
import type { AppRequest, AppResponse } from "../server/handler.js";
import { postForm, toast } from "../server/pages/parts.js";
import type { Store } from "../store/index.js";
import { DEMO_NEWS } from "./news.js";
import { IDS, QUERY, STORY_DAY } from "./seed.js";
import type { Story } from "./state.js";
import { URLS } from "./web.js";

/**
 * 只在演示站有的一层:在产品自己的看板上加「你不在的三天」、关注方向和「资料变了」。
 * 页面上都写明「演示」。所有数字从数据里数出来。
 */

export const TOPICS = ["智能体", "记忆", "竞品动态"] as const;
const NONE = { version: 1 as const, items: [] };
const SOURCE_ACT = /^\/demo-source\/(change|keep|open)$/;

export interface StoryContext {
  store: Store;
  story: Story;
  now: () => Date;
  csrf: string;
}

function ownRuns(store: Store): Run[] {
  return store.read("runs", runsFileSchema, NONE).items;
}

/** 评审引用的数据:查到原文改了的那一次 */
function changedRun(store: Store): Run | undefined {
  return ownRuns(store).find((run) => run.watchId === IDS.cited && run.outcome === "relevant");
}

/** 晚上查到的,第二天早上再说 */
function changeTold(ctx: Pick<StoryContext, "store" | "now">): boolean {
  const run = changedRun(ctx.store);
  return run !== undefined && localDate(ctx.now()) > localDate(new Date(run.createdAt));
}

function reviewOpen(store: Store): boolean {
  return store.read("todos", todosFileSchema, NONE).items.some((todo) => todo.id === IDS.review && todo.status === "open");
}

/** 查过几次、问过几次:只数真的查了、真的摆到你面前的 */
export function tally(ctx: Pick<StoryContext, "store" | "story" | "now">): { checks: number; asks: number } {
  const shown = ctx.store
    .read("suggestions", suggestionsFileSchema, NONE)
    .items.filter((item: Suggestion) => (item.kind === "time_change" || item.kind === "overdue") && item.shownAt !== null);
  return { checks: ownRuns(ctx.store).length, asks: shown.length + (changeTold(ctx) ? 1 : 0) + ctx.story.asked.length };
}

function statusLine(ctx: StoryContext, ready: number, decide: number): string {
  const today = localDate(ctx.now());
  const first = today === STORY_DAY;
  const before = ownRuns(ctx.store).filter((run) => !first || localDate(new Date(run.createdAt)) < STORY_DAY).length;
  const parts = [first ? `你不在的三天，我查了 ${String(before)} 次。` : `到今天，我一共查了 ${String(before)} 次。`];
  if (ready > 0 && decide > 0) parts.push(`做好 ${String(ready)} 份清单，有 ${String(decide)} 件要你定。`);
  else if (decide > 0) parts.push(`有 ${String(decide)} 件要你定。`);
  else parts.push(ready > 0 ? `做好 ${String(ready)} 份清单，没有要你定的事。` : "没有要你定的事。");
  return parts.map((part) => `<span>${part}</span>`).join("");
}

function sourceArticle(ctx: StoryContext): string {
  if (ctx.story.source !== "open" || !changeTold(ctx) || !reviewOpen(ctx.store)) return "";
  const act = (action: string, label: string, role: "primary" | "secondary"): string =>
    postForm({ action: `/demo-source/${action}`, csrf: ctx.csrf, fields: {}, buttons: [{ label, role }] });
  return [
    `<article class="suggestion" data-id="demo_source" data-kind="source" data-todo="${IDS.review}" data-title="评审引用的数据" data-moved="原文改了">`,
    "<p>待确认 · 评审引用的数据</p><p>你引用的 62%，原文改成了 48%。换成新的？</p>",
    `<p>演示设定（模拟）：<a href="${URLS.survey}" target="_blank" rel="noopener noreferrer">来源</a>和数字都不是真的</p>`,
    act("change", "换成新的", "primary"),
    act("keep", "保留旧的", "secondary"),
    "</article>",
  ].join("");
}

/** 有关的在前,再看选了哪些方向;同一档里保持早报原来的顺序 */
export function newsOrder(topics: readonly string[]): number[] {
  const rank = (index: number): number => {
    const item = DEMO_NEWS[index];
    if (item === undefined) return 2;
    if (item.goal) return 0;
    return item.tag !== null && topics.includes(item.tag) ? 1 : 2;
  };
  return DEMO_NEWS.map((_, index) => index).sort((left, right) => rank(left) - rank(right) || left - right);
}

function decorateNews(html: string, ctx: StoryContext): string {
  const list = /<ul class="news-list">([\s\S]*?)<\/ul>/.exec(html);
  if (list === null) return html;
  const items = (list[1] ?? "").split("</li>").filter((item) => item.length > 0);
  const chips = TOPICS.map((topic) => {
    const on = ctx.story.topics.includes(topic);
    return postForm({ action: "/demo-topic", csrf: ctx.csrf, fields: { topic }, buttons: [{ label: topic, role: "secondary", pressed: on, ariaLabel: `${on ? "不再关注" : "关注"}${topic}` }] })
      .replace("<form ", "<form data-live ");
  }).join("");
  const more = '<details><summary>+ 关注方向</summary><p>演示里先放这三个方向，真实版还没有这个功能。</p></details>';
  if (items.length !== DEMO_NEWS.length) return html;
  const rows = newsOrder(ctx.story.topics).map((index) => {
    const news = DEMO_NEWS[index];
    const on = news?.tag !== null && ctx.story.topics.includes(news?.tag ?? "");
    const tag = news?.tag == null ? "" : `<span class="tag${on ? " on" : ""}">${news.tag}</span>`;
    const mine = news?.goal === true ? '<span class="tag mine">和你的目标有关</span>' : "";
    return (items[index] ?? "").replace("<li>", `<li${news?.goal === true ? ' class="mine"' : ""}>`).replace("</a>", `</a>${mine}${tag}`) + "</li>";
  });
  const mine = DEMO_NEWS.filter((item) => item.goal).length;
  return html.replace(list[0], [
    `<div class="topics">${chips}${more}<span class="muted">关注方向 · 演示</span></div>`,
    `<p class="muted">今天 ${String(items.length)} 条，${String(mine)} 条和你有关</p>`,
    `<ul class="news-list">${rows.join("")}</ul>`,
  ].join(""));
}

const SHORT: Record<string, string> = { [QUERY.signup]: "大会报名页", [QUERY.talk]: "分享活动页", [QUERY.rivals]: "竞品更新", [QUERY.cited]: "评审数据" };
const TAGS = { relevant: "有变化", weak: "看过了", no_change: "没有新消息" } as const;

/** 给自动演示用的数字和追踪记录;页面上不显示 */
function facts(ctx: StoryContext): string {
  const { checks, asks } = tally(ctx);
  const names = new Map(ctx.store.read("watches", watchesFileSchema, NONE).items.map((watch) => [watch.id, SHORT[watch.query] ?? Array.from(watch.query).slice(0, 14).join("")]));
  const rows = ownRuns(ctx.store).map((run) => {
    const when = new Date(run.createdAt);
    const label = `周${"日一二三四五六"[when.getDay()] ?? ""} ${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
    return `<li data-when="${label}" data-tag="${TAGS[run.outcome ?? "no_change"]}">${escapeHtml(names.get(run.watchId) ?? "")}</li>`;
  });
  return `<ol class="demo-facts" hidden data-checks="${String(checks)}" data-asks="${String(asks)}" data-now="${localDate(ctx.now())}">${rows.join("")}</ol>`;
}

/** 演示的节奏是排好的:过期的那件放在改期的后面,第一个泡泡一直是报名 */
function storyOrder(html: string): string {
  const late = /<article class="suggestion"[^>]*data-kind="overdue"[\s\S]*?<\/article>/.exec(html)?.[0];
  if (late === undefined) return html;
  return html.replace(late, "").replace(/<section class="suggestions">[\s\S]*?(?=<\/section>)/, (section) => section + late);
}

function decorate(body: string, ctx: StoryContext, query: URLSearchParams): string {
  if (!body.includes('<body data-page="board">')) return body;
  const asked = /<article[^>]*data-kind="done" data-todo="(t_[a-z0-9]{12})"/.exec(body)?.[1];
  if (asked !== undefined && !ctx.story.asked.includes(asked)) ctx.story.asked.push(asked);
  let html = storyOrder(body);
  const source = sourceArticle(ctx);
  if (source !== "") {
    html = html.includes('<section class="suggestions">')
      ? html.replace(/(<section class="suggestions"><h2>[^<]*<\/h2>)/, `$1${source}`)
      : html.replace('<section class="goals">', `<section class="suggestions"><h2>Lumi 的建议</h2>${source}</section><section class="goals">`);
  }
  const count = (pattern: RegExp): number => html.match(pattern)?.length ?? 0;
  const ready = count(/已备好 · (?:清单|速览)/g);
  const decide = count(/<article class="suggestion"[^>]*data-kind="(?!done)/g);
  const watching = ctx.store.read("watches", watchesFileSchema, NONE).items.filter((item) => item.status === "active").length;
  html = html
    .replace(/<p class="board-status">[^<]*<\/p>/, `<p class="board-status" data-watching="${String(watching)}">${statusLine(ctx, ready, decide)}</p>`)
    .replace("已备好 · 清单", "已备好 · 记忆纠错清单");
  html = decorateNews(html, ctx).replace(/<details><summary>\+ 新建订阅<\/summary>[^<]*<\/details>/, "");
  const said = query.get("said");
  if ((said === "change" && ctx.story.source === "changed") || (said === "keep" && ctx.story.source === "kept")) {
    const undo = postForm({ action: "/demo-source/open", csrf: ctx.csrf, fields: {}, buttons: [{ label: "撤销", role: "secondary" }] });
    const text = said === "change" ? "评审速览里的数字换成了 48%（模拟）" : "评审速览里仍是 62%（模拟）";
    html = html.replace("</main>", `</main>\n${toast({ text, undoId: "demo", seconds: 5, form: undo.replace("<form ", "<form data-live ") })}`);
  }
  return html.replace("</main>", `${facts(ctx)}</main>`);
}

function setCited(store: Store, text: string): void {
  const file = store.read("materials", materialsFileSchema, NONE);
  store.write("materials", materialsFileSchema, {
    version: 1,
    items: file.items.map((item) =>
      item.id === IDS.survey && item.content.type === "brief"
        ? { ...item, content: { ...item.content, recent: item.content.recent.map((row, index) => (index === 0 ? { ...row, text } : row)) } }
        : item,
    ),
  });
}

function back(location: string): AppResponse {
  return { status: 303, headers: { location }, body: "" };
}

/** 演示自己的提交;不归这里管的返回 null。来源和口令照产品的规矩查 */
function submitDemo(req: AppRequest, path: string, ctx: StoryContext, origin: string): AppResponse | null {
  const source = SOURCE_ACT.exec(path)?.[1];
  if (source === undefined && path !== "/demo-topic") return null;
  if (req.method !== "POST") return { status: 405, headers: { allow: "POST" }, body: "" };
  const fields = new URLSearchParams(req.body);
  if (req.headers.origin !== origin || fields.get("csrf") !== ctx.csrf) return { status: 403, headers: {}, body: "" };
  if (source === undefined) {
    const topic = TOPICS.find((item) => item === fields.get("topic"));
    if (topic === undefined) return { status: 400, headers: {}, body: "" };
    const on = ctx.story.topics.includes(topic);
    ctx.story.topics = TOPICS.filter((item) => (item === topic ? !on : ctx.story.topics.includes(item)));
    return back("/");
  }
  if (!changeTold(ctx)) return back("/");
  ctx.story.source = source === "change" ? "changed" : source === "keep" ? "kept" : "open";
  setCited(ctx.store, source === "change" ? "演示设定（模拟）：48% 的用户说，记错了不知道去哪改" : "演示设定（模拟）：62% 的用户说，记错了不知道去哪改");
  return back(source === "open" ? "/" : `/?said=${source}`);
}

export function withStory(handler: (req: AppRequest) => Promise<AppResponse>, ctx: StoryContext, origin: string) {
  return async (req: AppRequest): Promise<AppResponse> => {
    const [path = "/", query = ""] = req.path.split("?");
    const own = submitDemo(req, path, ctx, origin);
    if (own !== null) return own;
    const response = await handler(req);
    if (response.bytes !== undefined || response.status !== 200) return response;
    return { ...response, body: decorate(response.body, ctx, new URLSearchParams(query)) };
  };
}
