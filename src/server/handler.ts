import { countDecisions, visibleSuggestions } from "../pa/attention.js";
import { localDate } from "../pa/clock.js";
import { feedbackFor, markTold, unmarkTold, wasTold, type FeedbackBox } from "../pa/feedback.js";
import { dropBriefNote } from "../pa/material.js";
import { EMPTY_MEMORY_MD } from "../pa/memory-md.js";
import { readNewsCard, readWatchCard } from "../pa/chat.js";
import { enqueue, isLiveBriefTodo, latestListMaterial, newId, type EnqueueInput } from "../pa/index.js";
import type { LiveWork, ShownStop } from "../pa/watch-view.js";
import { relateNews, type NewsRelation } from "../pa/news-related.js";
import { numbersOn, type Rules } from "../pa/rules.js";
import {
  briefingsFileSchema,
  eventsFileSchema,
  goalsFileSchema,
  jobsFileSchema,
  stopsFileSchema,
  materialsFileSchema,
  messagesFileSchema,
  noticesFileSchema,
  runsFileSchema,
  suggestionsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Briefing,
  type Material,
  type Report,
} from "../schemas/index.js";
import { wrongReasonSchema } from "../schemas/feedback.js";
import type { Store } from "../store/index.js";
import { COPY, dateLabel } from "./copy.js";
import { renderAboutPage } from "./pages/about.js";
import { boardReminders, keptReminders, renderAttachedCards, renderBoardPage, renderReminders, renderSuggestionSection, type SuggestionInput } from "./pages/board.js";
import { numberHits } from "../pa/watch-view.js";
import { withStep } from "../pa/number-rule.js";
import { renderChatPage } from "./pages/chat.js";
import { renderAskArticle } from "./pages/decide.js";
import { renderDemoPage } from "./pages/demo.js";
import { renderNewsDetailPage, renderNewsListPage } from "./pages/news.js";
import { renderNewsDrawer, renderNewsList } from "./pages/news-drawer.js";
import { dialog, noteToast, postForm, renderAskBar, toast } from "./pages/parts.js";
import { renderStatusPage } from "./pages/status.js";
import {
  loadGoals,
  readGoalDate,
  readGoalEdit,
  renderGoalBlock,
  renderGoalDetailPage,
  renderGoalDialog,
  renderGoalTodoSection,
  type GoalDialogState,
} from "./pages/goals.js";
import {
  loadTodoPage,
  readDateChange,
  readOnceEdit,
  readRepeatEdit,
  renderTodoBlock,
  renderTodoDetailPage,
  renderTodoDialog,
  valuesFromRow,
  type EditValues,
  type FieldErrors,
  type TodoDialogState,
  type TodoPageData,
  type TodoRow,
} from "./pages/todos.js";
import { renderWatchesPage } from "./pages/watches.js";

export interface AppRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body: string;
}

export interface AppResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  bytes?: Uint8Array;
}

export interface UndoState {
  /** leftMs：快照还留多久；不写就当一直在 */
  isActive(undoId: string, now: Date): { text: string; leftMs?: number } | null;
}

export interface HandlerContext {
  store: Store;
  clock: { now(): Date };
  userId: string;
  port: number;
  csrfToken: string;
  /** 真实版传 true:内容存在云端;看板也说「正在查…」 */
  hosted?: boolean;
  /** 真实版传 true:什么都还没有时,看板先说怎么开始 */
  guideStart?: boolean;
  /** 真实版传入:今天的早报是不是正在写 */
  newsWriting?: () => boolean;
  /** 备稿期间不展示这个北京日期起的记录。 */
  newsHiddenFrom?: () => string | undefined;
  /** 真实版没开早报时传 true:看板不放早报这张卡;有往期才留一个入口 */
  newsOff?: boolean;
  /** 真实版：用户的话会发给哪几家的模型 */
  modelNames?: readonly string[];
  /** 今天对方坏的次数太多：停在那里的追踪写这个原因，不说额度用完 */
  tooManyFailures?: () => boolean;
  /** 真实版传 true:早报里和你的目标、待办、追踪有关的排最前并标出来 */
  newsForYou?: boolean;
  /** 真实版传入：人多时在排队的对话和检查 */
  turns?: { chatAhead(): number | null; lining(): ReadonlySet<string> };
  /** 真实版传入：收「不对」。不传就没有这个按钮 */
  feedback?: FeedbackBox;
  rules: Rules;
  worker: { kick(): void; waitFor(eventId: string, timeoutMs: number): Promise<void>; queued?(): string[] };
  readReport: (reportId: string) => Report | null;
  briefingJobState: () => { running: boolean; startedAt: string | null };
  undoState?: UndoState;
  readAsset?: (name: string) => Uint8Array | null;
}

const FORM_WAIT_MS = 1000;
/** 网慢时页面到得晚、点了也到得晚：快照剩下的时间要比提示条多出这么多，才把「撤销」摆出来 */
const UNDO_SLACK_MS = 7000;
const ASSET_NAME = /^(lumi\.js|sfx\/[a-z]{2,12}\.mp3)$/;
const BRIEFING_ID = /^b_\d{4}-\d{2}-\d{2}_[a-z0-9]{4}$/;
const REPORT_ID = /^\d{4}-\d{2}-\d{2}-ai$/;
const NEWS_CARD_ID = /^[A-Za-z0-9_-]{1,20}$/;
const TEST_DIALOG = /^test(?::[A-Za-z0-9_-]+)?$/;

type Route =
  | { kind: "board" }
  | { kind: "watches" }
  | { kind: "about" }
  | { kind: "chat" }
  | { kind: "news" }
  | { kind: "news-detail"; id: string }
  | { kind: "demo" }
  | { kind: "briefings" }
  | { kind: "briefings-detail"; id: string }
  | { kind: "generate" }
  | { kind: "unknown" };

function header(headers: Record<string, string | undefined>, name: string): string | undefined {
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function html(status: number, body: string, extra: Record<string, string> = {}): AppResponse {
  return { status, headers: { "content-type": "text/html; charset=utf-8", ...extra }, body };
}

function redirect(status: number, location: string): AppResponse {
  return { status, headers: { location }, body: "" };
}

function allowedHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function allowedOrigin(origin: string | undefined, port: number): boolean {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

function splitTarget(path: string): { pathname: string; query: URLSearchParams } {
  const index = path.indexOf("?");
  if (index === -1) return { pathname: path, query: new URLSearchParams() };
  return { pathname: path.slice(0, index), query: new URLSearchParams(path.slice(index + 1)) };
}

function tail(path: string, prefix: string): string | null {
  if (!path.startsWith(prefix)) return null;
  const id = path.slice(prefix.length);
  if (id.length === 0 || id.includes("/")) return null;
  return id;
}

function routeOf(pathname: string): Route {
  if (pathname === "/") return { kind: "board" };
  if (pathname === "/watches") return { kind: "watches" };
  if (pathname === "/about") return { kind: "about" };
  if (pathname === "/chat") return { kind: "chat" };
  if (pathname === "/news") return { kind: "news" };
  if (pathname === "/demo") return { kind: "demo" };
  if (pathname === "/briefings") return { kind: "briefings" };
  if (pathname === "/briefings/generate") return { kind: "generate" };
  const newsId = tail(pathname, "/news/");
  if (newsId !== null) return { kind: "news-detail", id: newsId };
  const briefingId = tail(pathname, "/briefings/");
  if (briefingId !== null) return { kind: "briefings-detail", id: briefingId };
  return { kind: "unknown" };
}

function hasControl(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function safeRet(raw: string | null): string {
  if (raw === null || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return "/";
  if (hasControl(raw)) return "/";
  let url: URL;
  try {
    url = new URL(raw, "http://127.0.0.1");
  } catch {
    return "/";
  }
  if (url.origin !== "http://127.0.0.1") return "/";
  if (!url.pathname.startsWith("/") || url.pathname.startsWith("//")) return "/";
  return url.pathname + url.search;
}

function without(pathname: string, query: URLSearchParams, key: string): string {
  const next = new URLSearchParams(query);
  next.delete(key);
  const text = next.toString();
  return text.length === 0 ? pathname : pathname + "?" + text;
}

function ownBriefings(items: readonly Briefing[], userId: string): Briefing[] {
  return items.filter((item) => item.userId === userId);
}

function byNewest(items: readonly Briefing[]): Briefing[] {
  return [...items].sort((left, right) => {
    if (left.date !== right.date) return left.date < right.date ? 1 : -1;
    if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
    return 0;
  });
}

export function createHandler(ctx: HandlerContext): (req: AppRequest) => Promise<AppResponse> {
  function readBriefings(): Briefing[] {
    const file = ctx.store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    const from = ctx.newsHiddenFrom?.();
    const mine = ownBriefings(file.items, ctx.userId);
    return byNewest(from === undefined ? mine : mine.filter((item) => item.date < from));
  }

  function loadReport(reportId: string | null): Report | null {
    if (reportId === null || !REPORT_ID.test(reportId)) return null;
    return ctx.readReport(reportId);
  }

  function newsParagraph(text: string): string {
    return `<p>${text}</p>`;
  }

  function forbidden(): AppResponse {
    return html(403, renderStatusPage(COPY.forbidden, "other"));
  }

  function notFound(): AppResponse {
    return html(404, renderStatusPage(COPY.notFound, "other"));
  }

  function methodNotAllowed(allow: string): AppResponse {
    return html(405, renderStatusPage(COPY.methodNotAllowed, "other"), { allow });
  }

  function frameFor(pathname: string, query: URLSearchParams): { dialog?: string; toast?: string; top?: string } {
    const frame: { dialog?: string; toast?: string; top?: string } = {};
    const rawDialog = query.get("dialog");
    if (rawDialog !== null && TEST_DIALOG.test(rawDialog)) {
      frame.dialog = dialog({
        id: "preview",
        title: COPY.dialogTitle,
        body: "",
        actions: "",
        closeHref: without(pathname, query, "dialog"),
      });
    }
    const undoId = query.get("undo");
    if (undoId !== null && ctx.undoState !== undefined) {
      const active = undoShown(undoId);
      if (active !== null) {
        frame.toast = toast({
          text: active.text,
          undoId,
          seconds: ctx.rules.undo.seconds,
          form: postForm({
            action: "/undo/" + encodeURIComponent(undoId),
            csrf: ctx.csrfToken,
            fields: { ret: without(pathname, query, "undo") },
            buttons: [{ label: COPY.undo, role: "secondary" }],
          }),
        });
      }
    }
    if (query.get("undone") === "late") frame.toast = noteToast(COPY.undoLate, ctx.rules.undo.seconds);
    const goalId = askGoalId(query.get("ask"));
    if (goalId !== null && pathname !== "/") {
      const bar = renderAskBar({ goalId, csrf: ctx.csrfToken, skipHref: without(pathname, query, "ask") });
      frame.top = bar;
    }
    return frame;
  }

  /** 「撤销」还能不能摆出来：摆出来以后，直到它自己收起，点了都有用 */
  function undoShown(undoId: string): { text: string } | null {
    const active = ctx.undoState?.isActive(undoId, ctx.clock.now()) ?? null;
    return active === null || (active.leftMs ?? Infinity) < ctx.rules.undo.seconds * 1000 + UNDO_SLACK_MS ? null : active;
  }

  function readOwnTodo(id: string) {
    return ctx.store.read("todos", todosFileSchema, { version: 1, items: [] }).items.find((item) => item.id === id && item.userId === ctx.userId);
  }

  function readOwnGoal(id: string) {
    return ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items.find((item) => item.id === id && item.userId === ctx.userId);
  }

  function readOwnWatch(id: string) {
    return ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items.find((item) => item.id === id && item.userId === ctx.userId);
  }

  function askGoalId(todoId: string | null): string | null {
    if (todoId === null || !/^t_[a-z0-9]{12}$/.test(todoId)) return null;
    const todo = readOwnTodo(todoId);
    if (todo === undefined || todo.status !== "done" || todo.goalId === null) return null;
    const goal = readOwnGoal(todo.goalId);
    if (goal === undefined || goal.status !== "active") return null;
    return goal.id;
  }

  function boardAsk(query: URLSearchParams): string {
    const goalId = askGoalId(query.get("ask"));
    const todo = goalId === null ? undefined : readOwnTodo(query.get("ask") ?? "");
    if (goalId === null || todo === undefined) return "";
    return renderAskArticle({ goalId, todo, csrf: ctx.csrfToken, skipHref: without("/", query, "ask") });
  }

  function resolveCtx(raw: string | null): { kind: "todo" | "goal" | "watch" | "news"; id: string; title: string } | null {
    if (raw === null) return null;
    if (raw.startsWith("news:")) {
      const id = raw.slice("news:".length);
      const news = readNewsCard(id, (reportId) => loadReport(reportId));
      if (news === null) return null;
      return { kind: "news", id, title: news.card.title };
    }
    const match = /^(todo|goal|watch):((?:t|g|w)_[a-z0-9]{12})$/.exec(raw);
    const kind = match?.[1];
    const id = match?.[2];
    if (kind === undefined || id === undefined) return null;
    if (kind === "todo" && id.startsWith("t_")) {
      const todo = readOwnTodo(id);
      return todo === undefined ? null : { kind, id, title: todo.title };
    }
    if (kind === "goal" && id.startsWith("g_")) {
      const goal = readOwnGoal(id);
      return goal === undefined ? null : { kind, id, title: goal.title };
    }
    if (kind === "watch" && id.startsWith("w_")) {
      const watch = readOwnWatch(id);
      return watch === undefined ? null : { kind, id, title: watch.query };
    }
    return null;
  }

  function appendQuery(path: string, key: string, value: string): string {
    return path + (path.includes("?") ? "&" : "?") + key + "=" + encodeURIComponent(value);
  }

  async function enqueueGenerate(fields: URLSearchParams): Promise<AppResponse> {
    const file = ctx.store.read("events", eventsFileSchema, { version: 1, items: [] });
    const nonce = fields.get("nonce");
    const dedupeKey = nonce === null || nonce.length === 0 ? null : "form:" + nonce;
    const next = enqueue(
      file,
      { userId: ctx.userId, type: "generate_briefing", payload: {}, dedupeKey },
      ctx.clock.now(),
    );
    if (next.created) ctx.store.write("events", eventsFileSchema, next.file);
    ctx.worker.kick();
    await ctx.worker.waitFor(next.event.id, FORM_WAIT_MS);
    return redirect(303, safeRet(fields.get("ret")));
  }

  const FORM_NONCE = /^[a-z0-9]{12}$/;

  /** 打开页面时现算，只用这位访客自己的数据，不写回早报 */
  function relatedNews(report: Report): Map<string, NewsRelation> {
    if (ctx.newsForYou !== true) return new Map();
    return relateNews(report.cards, {
      goals: ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items,
      todos: ctx.store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
      watches: ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items,
      userId: ctx.userId,
    });
  }

  function newsDrawer(report: Report, closeHref: string, query: URLSearchParams): string {
    const cardId = query.get("news");
    if (cardId === null || cardId.length === 0) return "";
    return renderNewsDrawer(report, cardId, closeHref, relatedNews(report)) ?? "";
  }

  function newsBubble(reportId: string, report: Report, query: URLSearchParams): true | { label: string; ctx: string } {
    const cardId = query.get("news");
    if (cardId === null || !NEWS_CARD_ID.test(cardId)) return true;
    const card = report.cards.find((item) => item.id === cardId);
    if (card === undefined) return true;
    return { label: card.title, ctx: `news:${reportId}:${card.id}` };
  }

  /** 今天的还在写：说一声，下面接着放最近一份能看的 */
  function writingNews(query: URLSearchParams): ReturnType<typeof boardNews> {
    for (const item of readBriefings()) {
      const report = loadReport(item.reportId);
      if (report === null || item.reportId === null) continue;
      const older = COPY.newsWritingOlder(dateLabel(new Date(item.date + "T00:00:00")));
      return {
        body: newsParagraph(COPY.newsWriting + older) + renderNewsList(report, "/", relatedNews(report)),
        drawer: newsDrawer(report, without("/", query, "news"), query),
        bubble: newsBubble(item.reportId, report, query),
      };
    }
    return { body: newsParagraph(COPY.newsWriting), drawer: "", bubble: true };
  }

  function boardNews(query: URLSearchParams): { body: string | null; drawer: string; bubble: true | { label: string; ctx: string } } {
    // 早报关着、今天也没有：看板上不放这张卡，往期从 /news 看
    if (ctx.newsOff === true && readBriefings()[0]?.date !== localDate(ctx.clock.now())) return { body: null, drawer: "", bubble: true };
    if (ctx.newsWriting?.() === true) return writingNews(query);
    const items = readBriefings();
    const latest = ctx.newsHiddenFrom?.() ? items.find((item) => item.reportId !== null) : items[0];
    if (latest === undefined) return { body: newsParagraph(COPY.newsEmpty), drawer: "", bubble: true };
    const report = loadReport(latest.reportId);
    if (report === null || latest.reportId === null) {
      return { body: newsParagraph(latest.date < localDate(ctx.clock.now()) ? COPY.newsEmpty : COPY.newsFailed), drawer: "", bubble: true };
    }
    return {
      body: renderNewsList(report, "/", relatedNews(report)),
      drawer: newsDrawer(report, without("/", query, "news"), query),
      bubble: newsBubble(latest.reportId, report, query),
    };
  }

  function withUndo(ret: string, undoId: string | null): string {
    const path = safeRet(ret);
    if (undoId === null) return path;
    return path + (path.includes("?") ? "&" : "?") + "undo=" + encodeURIComponent(undoId);
  }

  function badForm(): AppResponse {
    return html(400, renderStatusPage(COPY.todoBadForm, "board"));
  }

  function dialogFromQuery(data: TodoPageData, query: URLSearchParams): TodoDialogState | null {
    const raw = query.get("dialog");
    if (raw === null) return null;
    const match = /^(edit|delete|date):(t_[a-z0-9]{12})$/.exec(raw);
    const kind = match?.[1];
    const id = match?.[2];
    if ((kind !== "edit" && kind !== "delete" && kind !== "date") || id === undefined) return null;
    const row = data.rows.get(id);
    if (row === undefined) return null;
    const values = valuesFromRow(row);
    if (kind === "date") {
      const date = query.get("d");
      const time = query.get("t");
      if (date !== null) values.date = date;
      if (time !== null) values.time = time;
    }
    return { kind, row, values, errors: {} };
  }

  function dialogHtml(data: TodoPageData, pathname: string, query: URLSearchParams, override: TodoDialogState | null): string | undefined {
    const state = override ?? dialogFromQuery(data, query);
    if (state === null) return undefined;
    const ret = pathname.startsWith("/todos/") || pathname.startsWith("/goals/") ? pathname : "/";
    return renderTodoDialog({
      state,
      csrf: ctx.csrfToken,
      ret,
      closeHref: without(pathname, query, "dialog"),
      goals: data.goals,
    });
  }

  function remindersHtml(): string {
    const file = ctx.store.read("notices", noticesFileSchema, { version: 1, items: [] });
    const now = ctx.clock.now();
    const rows = ctx.hosted === true
      ? keptReminders(file.items, ctx.store.read("todos", todosFileSchema, { version: 1, items: [] }).items, ctx.userId, now)
      : boardReminders(file.items, ctx.userId, now);
    const none = { version: 1 as const, items: [] };
    const hits = numberHits(ctx.store.read("watches", watchesFileSchema, none).items, ctx.store.read("runs", runsFileSchema, none).items, ctx.userId, now);
    return renderReminders(rows, ctx.csrfToken, hits);
  }

  function suggestionInput(now: Date): SuggestionInput {
    return {
      suggestions: ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items,
      todos: ctx.store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
      runs: ctx.store.read("runs", runsFileSchema, { version: 1, items: [] }).items,
      goals: ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items,
      userId: ctx.userId,
      now,
      csrf: ctx.csrfToken,
    };
  }

  function goalDialog(pathname: string, query: URLSearchParams, override: GoalDialogState | null): string | undefined {
    const page = pathname.startsWith("/goals/") ? pathname : "/";
    return renderGoalDialog({
      views: loadGoals(ctx.store, ctx.userId, ctx.clock.now()),
      csrf: ctx.csrfToken,
      ret: page,
      closeHref: without(page, override === null ? query : new URLSearchParams(), "dialog"),
      raw: override === null ? query.get("dialog") : null,
      date: query.get("d"),
      override,
    });
  }

  function boardWork(): { checking: boolean; lining: boolean } {
    const { checking, lining } = liveWork();
    const some = ctx.hosted === true && checking.size > 0;
    return { checking: some, lining: some && [...checking].every((id) => lining?.has(id) === true) };
  }

  /** 正在查的、排着队的、到点了还没轮到的，加上额度停下的 */
  function liveWork(): LiveWork {
    const checking = new Set(ctx.worker.queued?.() ?? []);
    for (const job of ctx.store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items) {
      if (job.userId === ctx.userId && job.status === "running" && (job.kind === "check" || job.kind === "material") && job.targetId !== null) checking.add(job.targetId);
    }
    for (const event of ctx.store.read("events", eventsFileSchema, { version: 1, items: [] }).items) {
      if (event.userId !== ctx.userId || event.status !== "pending" || event.type !== "timer_due" || event.payload.targetId === null) continue;
      if (event.payload.kind === "watch" || event.payload.kind === "brief" || event.payload.kind === "list") checking.add(event.payload.targetId);
    }
    return { checking, lining: ctx.turns?.lining(), stops: ownStops(), missed: missedMaterials() };
  }

  /** 最近一次备资料没查成、之后还会再查的。真实版不补目标清单（P-53），所以那边不算目标 */
  function missedMaterials(): Set<string> {
    const none = { version: 1 as const, items: [] };
    const last = new Map<string, boolean>();
    for (const job of ctx.store.read("jobs", jobsFileSchema, none).items) {
      if (job.userId === ctx.userId && job.kind === "material" && job.targetId !== null) last.set(job.targetId, job.status === "failed");
    }
    const watches = ctx.store.read("watches", watchesFileSchema, none).items;
    const again = new Set([
      ...ctx.store.read("todos", todosFileSchema, none).items.filter((item) => isLiveBriefTodo(item, watches) && (item.date ?? "") >= localDate(ctx.clock.now())).map((item) => item.id),
      ...(ctx.hosted === true ? [] : ctx.store.read("goals", goalsFileSchema, none).items.filter((item) => item.status === "active").map((item) => item.id)),
    ]);
    return new Set([...last].filter(([id, failed]) => failed && again.has(id)).map(([id]) => id));
  }

  function ownStops(): ShownStop[] {
    const own = ctx.store.read("stops", stopsFileSchema, { version: 1, items: [] }).items.filter((item) => item.userId === ctx.userId);
    return ctx.tooManyFailures?.() === true ? own.map((item) => (item.reason === "today" ? { ...item, reason: "failures" } : item)) : own;
  }

  /** 一件事都还没交给 Lumi */
  function nothingYet(): boolean {
    const none = { version: 1 as const, items: [] };
    return ctx.store.read("todos", todosFileSchema, none).items.length === 0
      && ctx.store.read("goals", goalsFileSchema, none).items.length === 0
      && ctx.store.read("watches", watchesFileSchema, none).items.length === 0;
  }

  function boardGreeting(now: Date): { hour: number; ready: number; decide: number; watching: number; everReady: boolean } {
    const todos = ctx.store.read("todos", todosFileSchema, { version: 1, items: [] }).items;
    const goals = ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items;
    const suggestions = ctx.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    const cards = visibleSuggestions(suggestions, todos, ctx.userId, localDate(now), now, goals);
    const watching = ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items
      .filter((item) => item.userId === ctx.userId && item.status === "active").length;
    return {
      hour: now.getHours(),
      ready: cards.filter((card) => card.kind === "ready").length,
      decide: countDecisions(cards),
      watching,
      everReady: suggestions.some((item) => item.userId === ctx.userId && item.kind === "ready"),
    };
  }

  function boardResponse(
    query: URLSearchParams,
    override: TodoDialogState | null,
    status = 200,
    goalOverride: GoalDialogState | null = null,
  ): AppResponse {
    const now = ctx.clock.now();
    const data = loadTodoPage(ctx.store, ctx.userId, now);
    const frame = frameFor("/", query);
    const todoDialog = dialogHtml(data, "/", query, override);
    const goals = goalDialog("/", goalOverride === null ? query : new URLSearchParams(), goalOverride);
    const news = boardNews(query);
    const suggestions = suggestionInput(now);
    const cards = renderAttachedCards(suggestions);
    return html(status, renderBoardPage({
      newsBody: news.body,
      drawer: news.drawer,
      bubble: news.bubble,
      todos: renderTodoBlock(data, ctx.csrfToken, now, cards),
      reminders: remindersHtml(),
      goals: renderGoalBlock(loadGoals(ctx.store, ctx.userId, now), cards),
      suggestions: renderSuggestionSection(suggestions, boardAsk(query)),
      greeting: boardGreeting(now),
      ...boardWork(),
      start: ctx.guideStart === true && nothingYet(),
      dialog: todoDialog ?? goals ?? frame.dialog,
      toast: frame.toast,
      top: frame.top,
    }));
  }

  function goalDetailResponse(
    id: string,
    query: URLSearchParams,
    todoOverride: TodoDialogState | null,
    goalOverride: GoalDialogState | null,
    status = 200,
  ): AppResponse {
    const now = ctx.clock.now();
    const views = loadGoals(ctx.store, ctx.userId, now);
    const shown = views.find((item) => item.goal.id === id);
    if (shown === undefined) return notFound();
    const path = "/goals/" + id;
    const data = loadTodoPage(ctx.store, ctx.userId, now);
    const frame = frameFor(path, query);
    const todoDialog = todoOverride === null
      ? dialogHtml(data, path, query, null)
      : renderTodoDialog({ state: todoOverride, csrf: ctx.csrfToken, ret: path, closeHref: path, goals: data.goals });
    const customGoal = goalDialog(path, query, goalOverride);
    const picked = todoOverride !== null ? todoDialog : goalOverride !== null ? customGoal : todoDialog ?? customGoal ?? frame.dialog;
    const listMaterial = latestListMaterial(
      { id, userId: ctx.userId },
      ctx.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items,
    );
    return html(status, renderGoalDetailPage({
      shown,
      todoHtml: renderGoalTodoSection(data, id, ctx.csrfToken, path, now),
      csrf: ctx.csrfToken,
      listMaterial: listMaterial ?? null,
      live: liveWork(),
      now,
      dialog: picked,
      toast: frame.toast,
      top: frame.top,
    }));
  }

  function briefOf(todoId: string): Material | undefined {
    return ctx.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items.find((item) => item.userId === ctx.userId && item.todoId === todoId && item.type === "brief");
  }

  function notesOf(todoId: string): { text: string }[] {
    const content = briefOf(todoId)?.content;
    return content?.type === "brief" ? content.notes ?? [] : [];
  }

  function noteState(row: TodoRow, query: URLSearchParams): TodoDialogState | null {
    const at = Number(/^note:(\d{1,2})$/.exec(query.get("dialog") ?? "")?.[1] ?? "-1");
    const note = notesOf(row.id)[at];
    return note === undefined ? null : { kind: "note", row, values: valuesFromRow(row), errors: {}, note: { at, text: note.text } };
  }

  /** 去掉速览里的一条补充。直接改资料，不进事件：旧版本不认识新的事件 */
  function dropNote(todoId: string, fields: URLSearchParams): AppResponse {
    const old = briefOf(todoId);
    if (old !== undefined) {
      const next = dropBriefNote(old, Number(fields.get("at") ?? "-1"), fields.get("text") ?? "");
      const file = ctx.store.read("materials", materialsFileSchema, { version: 1, items: [] });
      if (next !== old) ctx.store.write("materials", materialsFileSchema, { version: 1, items: file.items.flatMap((item) => (item.id !== old.id ? [item] : next === null ? [] : [next])) });
    }
    return redirect(303, `/todos/${todoId}`);
  }

  function detailResponse(id: string, query: URLSearchParams, override: TodoDialogState | null, status = 200): AppResponse {
    const now = ctx.clock.now();
    const data = loadTodoPage(ctx.store, ctx.userId, now);
    const row = data.rows.get(id);
    if (row === undefined) return notFound();
    const path = "/todos/" + id;
    const frame = frameFor(path, query);
    const custom = dialogHtml(data, path, query, override ?? noteState(row, query));
    const watches = ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
    const runs = ctx.store.read("runs", runsFileSchema, { version: 1, items: [] }).items;
    const materials = ctx.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items;
    return html(status, renderTodoDetailPage({
      row,
      csrf: ctx.csrfToken,
      userId: ctx.userId,
      now,
      watches,
      runs,
      materials,
      live: liveWork(),
      dialog: custom ?? frame.dialog,
      toast: frame.toast,
      top: frame.top,
    }));
  }

  function invalidDialog(kind: "edit" | "date", row: TodoRow, ret: string, query: URLSearchParams, values: EditValues, errors: FieldErrors): AppResponse {
    const state: TodoDialogState = { kind, row, values, errors };
    const goalId = /^\/goals\/(g_[a-z0-9]{12})$/.exec(ret)?.[1];
    if (goalId !== undefined) return goalDetailResponse(goalId, new URLSearchParams(), state, null, 400);
    if (ret.startsWith("/todos/" + row.id)) return detailResponse(row.id, query, state, 400);
    return boardResponse(query, state, 400);
  }

  async function runEvent(input: Omit<EnqueueInput, "userId">) {
    const now = ctx.clock.now();
    let file = ctx.store.read("events", eventsFileSchema, { version: 1, items: [] });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const random = () => {
        const raw = Math.random() + attempt / 36;
        return raw - Math.floor(raw);
      };
      const next = enqueue(file, { ...input, userId: ctx.userId }, now, random);
      const clash = next.created && file.items.some((item) => item.id === next.event.id);
      if (!clash) {
        if (next.created) ctx.store.write("events", eventsFileSchema, next.file);
        ctx.worker.kick();
        await ctx.worker.waitFor(next.event.id, FORM_WAIT_MS);
        return ctx.store.read("events", eventsFileSchema, { version: 1, items: [] }).items.find((item) => item.id === next.event.id) ?? next.event;
      }
      file = ctx.store.read("events", eventsFileSchema, { version: 1, items: [] });
    }
    return null;
  }

  async function submit(input: Omit<EnqueueInput, "userId">, ret: string, withUndoFlag: boolean): Promise<AppResponse> {
    const event = await runEvent(input);
    if (event === null) return html(500, renderStatusPage(COPY.notFound, "other"));
    const undoId = withUndoFlag && (event.type === "todo_done" || event.type === "todo_delete" || event.type === "date_change") ? event.payload.undoId ?? null : null;
    return redirect(303, withUndo(ret, undoId));
  }

  function goalInvalid(id: string, ret: string, state: GoalDialogState): AppResponse {
    if (ret.startsWith("/goals/" + id)) return goalDetailResponse(id, new URLSearchParams(), null, state, 400);
    return boardResponse(new URLSearchParams(), null, 400, state);
  }

  async function postGoal(id: string, action: string, fields: URLSearchParams): Promise<AppResponse> {
    const shown = loadGoals(ctx.store, ctx.userId, ctx.clock.now()).find((item) => item.goal.id === id);
    if (shown === undefined) return notFound();
    const page = "/goals/" + id;
    const ret = safeRet(fields.get("ret"));
    const key = "form:" + (fields.get("nonce") ?? "");
    if (action === "edit") {
      const parsed = readGoalEdit(fields);
      if (parsed.fields === null) return goalInvalid(id, ret, { kind: "edit", id, values: parsed.values, errors: parsed.errors });
      return submit({ type: "goal_edit", payload: { goalId: id, fields: parsed.fields }, dedupeKey: key }, page, false);
    }
    if (action === "abandon") {
      return submit({ type: "goal_abandon", payload: { goalId: id }, dedupeKey: key }, page, false);
    }
    if (action === "date") {
      const parsed = readGoalDate(fields, shown.goal.deadline ?? "");
      if (parsed.date === null) return goalInvalid(id, ret, { kind: "date", id, values: parsed.values, errors: parsed.errors });
      return submit({
        type: "date_change",
        payload: { target: { kind: "goal", id }, date: parsed.date, time: null },
        dedupeKey: key,
      }, ret, false);
    }
    const event = await runEvent({ type: "goal_achieve", payload: { goalId: id }, dedupeKey: key });
    if (event === null) return html(500, renderStatusPage(COPY.notFound, "other"));
    return redirect(303, event.status === "done" ? `${page}?dialog=achieved:${id}` : page);
  }

  async function postTodo(id: string, action: string, fields: URLSearchParams, query: URLSearchParams): Promise<AppResponse> {
    const data = loadTodoPage(ctx.store, ctx.userId, ctx.clock.now());
    const row = data.rows.get(id);
    if (row === undefined) return notFound();
    const ret = safeRet(fields.get("ret"));
    const key = "form:" + (fields.get("nonce") ?? "");
    if (action === "done") {
      const undoId = newId("u");
      const event = await runEvent({ type: "todo_done", payload: { todoId: id, undoId }, dedupeKey: key });
      if (event === null || event.type !== "todo_done") return html(500, renderStatusPage(COPY.notFound, "other"));
      let location = withUndo(ret, event.payload.undoId);
      if (askGoalId(id) !== null) location = appendQuery(location, "ask", id);
      return redirect(303, location);
    }
    if (action === "undo-done") {
      return submit({ type: "todo_undo", payload: { todoId: id }, dedupeKey: key }, ret, false);
    }
    if (action === "delete") {
      return submit({ type: "todo_delete", payload: { todoId: id, undoId: newId("u") }, dedupeKey: key }, "/", true);
    }
    if (action === "tick") {
      const raw = fields.get("noticeId");
      if (raw !== null && raw.length > 0 && !/^n_[a-z0-9]{12}$/.test(raw)) return badForm();
      const noticeId = raw === null || raw.length === 0 ? null : raw;
      return submit({ type: "repeat_tick", payload: { todoId: id, noticeId }, dedupeKey: key }, ret, false);
    }
    if (action === "reorder") {
      const dir = fields.get("dir");
      const index = data.open.findIndex((item) => item.id === id);
      if (index < 0 || (dir !== "up" && dir !== "down")) return redirect(303, ret);
      const toIndex = dir === "up" ? index - 1 : index + 1;
      if (toIndex < 0 || toIndex >= data.open.length) return redirect(303, ret);
      return submit({ type: "todo_reorder", payload: { todoId: id, toIndex }, dedupeKey: key }, ret, false);
    }
    if (action === "edit") {
      const parsed = row.kind === "repeat" ? readRepeatEdit(fields, valuesFromRow(row)) : readOnceEdit(fields, valuesFromRow(row));
      if (parsed.fields === null) return invalidDialog("edit", row, ret, query, parsed.values, parsed.errors);
      return submit({ type: "todo_edit", payload: { todoId: id, fields: parsed.fields }, dedupeKey: key }, ret, false);
    }
    const parsed = readDateChange(fields, valuesFromRow(row));
    if (parsed.fields === null) return invalidDialog("date", row, ret, query, parsed.values, parsed.errors);
    return submit({
      type: "date_change",
      payload: { target: { kind: "todo", id }, date: parsed.fields.date, time: parsed.fields.time, undoId: newId("u") },
      dedupeKey: key,
    }, ret, true);
  }

  function chatPage(frame: { dialog?: string; toast?: string; top?: string }, query: URLSearchParams, panel: boolean) {
    const now = ctx.clock.now();
    const messages = ctx.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.filter((item) => item.userId === ctx.userId);
    const goals = ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items.filter((item) => item.userId === ctx.userId);
    const todos = ctx.store.read("todos", todosFileSchema, { version: 1, items: [] }).items.filter((item) => item.userId === ctx.userId);
    const watches = ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items.filter((item) => item.userId === ctx.userId);
    const jobs = ctx.store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items.filter((item) => item.userId === ctx.userId);
    const runs = ctx.store.read("runs", runsFileSchema, { version: 1, items: [] }).items.filter((item) => item.userId === ctx.userId);
    const resolved = resolveCtx(query.get("ctx"));
    const running = jobs
      .filter((item) => item.kind === "chat" && item.status === "running")
      .sort((left, right) => (left.startedAt < right.startedAt ? 1 : left.startedAt > right.startedAt ? -1 : 0))[0];
    return renderChatPage({
      ...frame,
      messages,
      from: query.get("from"),
      before: query.get("before"),
      goals,
      todos,
      watches,
      jobs,
      runs,
      stops: ownStops(),
      notesOf: (todoId) => notesOf(todoId).length,
      context: resolved === null ? null : { title: resolved.title, value: `${resolved.kind}:${resolved.id}` },
      newsTitle: (newsId) => readNewsCard(newsId, (reportId) => loadReport(reportId))?.card.title ?? null,
      defaultDays: ctx.rules.watch.defaultDays,
      numberEveryDays: ctx.rules.watch.numberEveryDays,
      running: running === undefined ? null : { startedAt: running.startedAt, ahead: ctx.turns?.chatAhead() },
      lining: ctx.turns?.lining(),
      now,
      slowHintSec: ctx.rules.assistant.slowHintSec,
      csrf: ctx.csrfToken,
      undoActive: (undoId) => undoShown(undoId) !== null,
      panel,
      hosted: ctx.hosted,
      told: ctx.feedback === undefined ? undefined : (replyId) => wasTold(ctx.store, replyId),
    });
  }

  async function postAbout(fields: URLSearchParams): Promise<AppResponse> {
    if (fields.get("action") !== "set_markdown") return badForm();
    const text = fields.get("text") ?? "";
    if (textChars(text) > 65536) return badForm();
    return submit(
      {
        type: "memory_edit",
        payload: { action: "set_markdown", text },
        dedupeKey: "form:" + fields.get("nonce"),
      },
      "/about",
      false,
    );
  }

  function textChars(text: string): number {
    return Array.from(text).length;
  }

  async function postChat(fields: URLSearchParams): Promise<AppResponse> {
    // 整页提交时浏览器把换行写成 \r\n
    const text = (fields.get("text") ?? "").replace(/\r\n?/g, "\n").trim();
    if (text.length === 0 || textChars(text) > 500) return badForm();
    const resolved = resolveCtx(fields.get("ctx"));
    const context = resolved === null ? null : { kind: resolved.kind, id: resolved.id };
    const back = resolved === null ? "/chat" : `/chat?ctx=${resolved.kind}:${resolved.id}`;
    return submit(
      { type: "chat_send", payload: { text, context }, dedupeKey: "form:" + fields.get("nonce") },
      back,
      false,
    );
  }

  /** 先存到开发者那边，存好了才说「已收到」；撤回先删那边的 */
  async function postFeedback(box: FeedbackBox, replyId: string, action: string, fields: URLSearchParams): Promise<AppResponse> {
    const back = redirect(303, safeRet(fields.get("ret")));
    try {
      if (action === "undo") {
        await box.remove(replyId);
        unmarkTold(ctx.store, replyId);
        return back;
      }
      const reason = wrongReasonSchema.safeParse(fields.get("reason"));
      if (!reason.success) return badForm();
      const messages = ctx.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.filter((item) => item.userId === ctx.userId);
      const feedback = feedbackFor(messages, replyId, reason.data);
      if (feedback === null) return notFound();
      if (wasTold(ctx.store, replyId)) return back;
      await box.save(feedback);
      markTold(ctx.store, replyId, reason.data, ctx.clock.now());
      return back;
    } catch {
      return html(503, renderStatusPage(COPY.wrongFailed, "other"));
    }
  }

  /** 点了「跌 1% 才说」：把条件写进追踪那句话里 */
  function stepEdit(messageId: string): { query: string } | null {
    if (!numbersOn(ctx.rules)) return null;
    const card = ctx.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.find((item) => item.id === messageId && item.userId === ctx.userId)?.card;
    const watch = card?.kind === "watch" ? readWatchCard(card.data) : null;
    const query = watch === null ? null : withStep(watch.query);
    return query === null ? null : { query };
  }

  async function postCard(messageId: string, action: "confirm" | "decline", fields: URLSearchParams): Promise<AppResponse> {
    const key = "form:" + (fields.get("nonce") ?? "");
    if (action === "confirm") {
      return submit({ type: "card_confirm", payload: { messageId, edits: fields.get("step") === "1" ? stepEdit(messageId) : null }, dedupeKey: key }, "/chat", false);
    }
    return submit({ type: "card_decline", payload: { messageId }, dedupeKey: key }, "/chat", false);
  }

  function assetResponse(method: string, name: string): AppResponse {
    if (method !== "GET") return methodNotAllowed("GET");
    const match = ASSET_NAME.exec(name);
    if (match === null || ctx.readAsset === undefined) return notFound();
    const bytes = ctx.readAsset(name);
    if (bytes === null) return notFound();
    const type = name.endsWith(".js") ? "text/javascript; charset=utf-8" : "audio/mpeg";
    return { status: 200, headers: { "content-type": type, "cache-control": "no-cache" }, body: "", bytes };
  }

  return async (req) => {
    const method = req.method.toUpperCase();
    if (!allowedHost(header(req.headers, "host"), ctx.port)) return forbidden();
    const target = splitTarget(req.path);
    if (target.pathname.startsWith("/assets/")) return assetResponse(method, target.pathname.slice("/assets/".length));
    const route = routeOf(target.pathname);

    const todoPost = /^\/todos\/(t_[a-z0-9]{12})\/(done|undo-done|tick|edit|reorder|delete|date|note)$/.exec(target.pathname);
    const todoGet = /^\/todos\/(t_[a-z0-9]{12})$/.exec(target.pathname);
    const goalPost = /^\/goals\/(g_[a-z0-9]{12})\/(edit|achieve|abandon|date)$/.exec(target.pathname);
    const goalGet = /^\/goals\/(g_[a-z0-9]{12})$/.exec(target.pathname);
    const undoPost = /^\/undo\/(u_[a-z0-9]{12})$/.exec(target.pathname);
    const noticePost = /^\/notices\/(n_[a-z0-9]{12})\/dismiss$/.exec(target.pathname);
    const clockPost = target.pathname === "/clock";
    const suggestionPost = /^\/suggestions\/(s_[a-z0-9]{12})\/(keep|retain|view|replay)$/.exec(target.pathname);

    if (method === "POST") {
      if (!allowedOrigin(header(req.headers, "origin"), ctx.port)) return forbidden();
      const fields = new URLSearchParams(req.body);
      const csrf = fields.get("csrf");
      if (csrf === null || csrf !== ctx.csrfToken) return forbidden();
      const cardPost = /^\/cards\/([^/]+)\/(confirm|decline)$/.exec(target.pathname);
      const watchRemove = /^\/watches\/(w_[a-z0-9]{12})\/remove$/.exec(target.pathname);
      const watchStop = /^\/watches\/(w_[a-z0-9]{12})\/stop$/.exec(target.pathname);
      const watchPost = watchRemove ?? watchStop;
      const chatPost = target.pathname === "/chat";
      if (todoPost !== null || undoPost !== null || goalPost !== null || noticePost !== null || clockPost || chatPost || cardPost !== null || watchPost !== null || suggestionPost !== null || route.kind === "about") {
        const nonce = fields.get("nonce");
        if (nonce === null || !FORM_NONCE.test(nonce)) return badForm();
      }
      if (chatPost) return postChat(fields);
      const wrongPost = /^\/feedback\/(c_[a-z0-9]{12})\/(send|undo)$/.exec(target.pathname);
      if (wrongPost !== null && ctx.feedback !== undefined) return postFeedback(ctx.feedback, wrongPost[1] ?? "", wrongPost[2] ?? "", fields);
      if (route.kind === "about") return postAbout(fields);
      if (watchPost !== null) {
        const watchId = watchPost[1];
        if (watchId === undefined) return notFound();
        const undoId = newId("u");
        const type = watchStop !== null ? "watch_stop" : "watch_remove";
        const event = await runEvent({ type, payload: { watchId, undoId }, dedupeKey: "form:" + fields.get("nonce") });
        if (event === null || (event.type !== "watch_stop" && event.type !== "watch_remove")) {
          return html(500, renderStatusPage(COPY.notFound, "other"));
        }
        const ret = safeRet(fields.get("ret"));
        // 同一次点击重交时，用第一遍留下的那份快照
        const kept = event.payload.undoId;
        const active = kept === null ? null : ctx.undoState?.isActive(kept, ctx.clock.now()) ?? null;
        return redirect(303, active === null ? ret : withUndo(ret, kept));
      }
      if (cardPost !== null) {
        const id = cardPost[1];
        const action = cardPost[2];
        if (id === undefined || (action !== "confirm" && action !== "decline")) return notFound();
        if (!/^c_[a-z0-9]{12}$/.test(id)) return notFound();
        return postCard(id, action, fields);
      }
      if (todoPost !== null) {
        const id = todoPost[1];
        const action = todoPost[2];
        if (id === undefined || action === undefined) return notFound();
        if (action === "note") return dropNote(id, fields);
        return postTodo(id, action, fields, target.query);
      }
      if (goalPost !== null) {
        const id = goalPost[1];
        const action = goalPost[2];
        if (id === undefined || action === undefined) return notFound();
        return postGoal(id, action, fields);
      }
      if (undoPost !== null) {
        const id = undoPost[1];
        if (id === undefined) return notFound();
        const key = "form:" + fields.get("nonce");
        const ret = safeRet(fields.get("ret"));
        // 同一次点击又交了一遍（回答在路上断了）：第一遍已经撤销好，不能说晚了
        const again = ctx.store.read("events", eventsFileSchema, { version: 1, items: [] }).items.some((item) => item.dedupeKey === key && item.userId === ctx.userId);
        if (!again && ctx.undoState?.isActive(id, ctx.clock.now()) === null) return redirect(303, appendQuery(ret, "undone", "late"));
        return submit({ type: "undo", payload: { undoId: id }, dedupeKey: key }, ret, false);
      }
      if (noticePost !== null) {
        const id = noticePost[1];
        if (id === undefined) return notFound();
        const notices = ctx.store.read("notices", noticesFileSchema, { version: 1, items: [] });
        const found = notices.items.some((item) => item.id === id && item.userId === ctx.userId);
        if (!found) return notFound();
        return submit(
          { type: "notice_dismiss", payload: { noticeId: id }, dedupeKey: "form:" + fields.get("nonce") },
          safeRet(fields.get("ret")),
          false,
        );
      }
      if (clockPost) {
        const action = fields.get("action");
        if (action !== "plus_day" && action !== "next_due" && action !== "reset") return badForm();
        const ret = fields.get("ret");
        return submit(
          { type: "clock", payload: { action }, dedupeKey: "form:" + fields.get("nonce") },
          ret === null || ret.length === 0 ? "/demo" : safeRet(ret),
          false,
        );
      }
      if (suggestionPost !== null) {
        const id = suggestionPost[1];
        const action = suggestionPost[2];
        if (id === undefined || (action !== "keep" && action !== "retain" && action !== "view" && action !== "replay")) return notFound();
        const card = ctx.store
          .read("suggestions", suggestionsFileSchema, { version: 1, items: [] })
          .items.find((item) => item.id === id && item.userId === ctx.userId);
        if (card === undefined) return notFound();
        if (action === "view") {
          await runEvent({
            type: "suggestion_act",
            payload: { suggestionId: id, action },
            dedupeKey: "form:" + fields.get("nonce"),
          });
          if (card.kind === "ready" && card.todoId !== null) return redirect(303, "/todos/" + card.todoId);
          if (card.kind === "ready" && card.goalId !== null) return redirect(303, "/goals/" + card.goalId);
          return redirect(303, safeRet(fields.get("ret")));
        }
        if (action === "retain") {
          return submit(
            { type: "suggestion_act", payload: { suggestionId: id, action }, dedupeKey: "form:" + fields.get("nonce") },
            safeRet(fields.get("ret")),
            false,
          );
        }
        const event = await runEvent({ type: "suggestion_act", payload: { suggestionId: id, action, undoId: newId("u") }, dedupeKey: "form:" + fields.get("nonce") });
        const undoId = event?.type === "suggestion_act" ? event.payload.undoId ?? "" : "";
        const active = ctx.undoState?.isActive(undoId, ctx.clock.now()) ?? null;
        return redirect(303, withUndo(safeRet(fields.get("ret")), active === null ? null : undoId));
      }
      if (route.kind === "generate") return enqueueGenerate(fields);
      if (route.kind === "unknown") return notFound();
      return methodNotAllowed("GET");
    }

    if (todoPost !== null || undoPost !== null || goalPost !== null || noticePost !== null || clockPost || suggestionPost !== null) {
      return methodNotAllowed("POST");
    }
    if (todoGet !== null) {
      if (method !== "GET") return methodNotAllowed("GET");
      const id = todoGet[1];
      if (id === undefined) return notFound();
      return detailResponse(id, target.query, null);
    }
    if (goalGet !== null) {
      if (method !== "GET") return methodNotAllowed("GET");
      const id = goalGet[1];
      if (id === undefined) return notFound();
      return goalDetailResponse(id, target.query, null, null);
    }
    if (route.kind === "unknown") return notFound();
    if (method !== "GET") return methodNotAllowed(route.kind === "generate" ? "POST" : "GET");
    if (route.kind === "briefings") return redirect(301, "/news");
    if (route.kind === "briefings-detail") return redirect(301, "/news/" + encodeURIComponent(route.id));

    const frame = frameFor(target.pathname, target.query);
    if (route.kind === "board") return boardResponse(target.query, null);
    if (route.kind === "watches") {
      return html(200, renderWatchesPage({
        watches: ctx.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items,
        todos: ctx.store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
        goals: ctx.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items,
        runs: ctx.store.read("runs", runsFileSchema, { version: 1, items: [] }).items,
        live: liveWork(),
        every: ctx.rules.watch,
        userId: ctx.userId,
        now: ctx.clock.now(),
        csrf: ctx.csrfToken,
        dialog: frame.dialog,
        toast: frame.toast,
        top: frame.top,
      }));
    }
    if (route.kind === "about") {
      const text = ctx.store.readText?.("memory_md", EMPTY_MEMORY_MD) ?? EMPTY_MEMORY_MD;
      return html(
        200,
        renderAboutPage({
          ...frame,
          text,
          loadLines: ctx.rules.memory.loadLines,
          csrf: ctx.csrfToken,
          hosted: ctx.hosted,
          modelNames: ctx.modelNames,
        }),
      );
    }
    if (route.kind === "chat") return html(200, chatPage(frame, target.query, header(req.headers, "sec-fetch-dest") === "iframe"));
    if (route.kind === "news") {
      const items = readBriefings().map((item) => ({ id: item.id, date: item.date }));
      return html(200, renderNewsListPage({ ...frame, items }));
    }
    if (route.kind === "news-detail") {
      if (!BRIEFING_ID.test(route.id)) return notFound();
      const found = readBriefings().find((item) => item.id === route.id);
      if (found === undefined) return notFound();
      const path = "/news/" + found.id;
      const report = loadReport(found.reportId);
      const newsBody = report === null ? newsParagraph(found.date < localDate(ctx.clock.now()) ? COPY.newsFailedPast : COPY.newsFailed) : renderNewsList(report, path, relatedNews(report));
      const drawer = report === null ? "" : newsDrawer(report, without(path, target.query, "news"), target.query);
      const bubble = report === null || found.reportId === null ? true : newsBubble(found.reportId, report, target.query);
      return html(200, renderNewsDetailPage({ ...frame, date: found.date, newsBody, drawer, bubble }));
    }
    if (route.kind === "demo") {
      const job = ctx.briefingJobState();
      return html(
        200,
        renderDemoPage({
          ...frame,
          now: ctx.clock.now(),
          running: job.running,
          startedAt: job.startedAt,
          csrf: ctx.csrfToken,
        }),
      );
    }
    return methodNotAllowed("POST");
  };
}
