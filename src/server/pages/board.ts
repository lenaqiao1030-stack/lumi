import { idleDayCount, sameTodoTimes, visibleSuggestions } from "../../pa/attention.js";
import { reminderText } from "../../pa/away.js";
import type { NumberHit } from "../../pa/watch-view.js";
import { localDate } from "../../pa/clock.js";
import { escapeHtml } from "../../page/render.js";
import type { Goal, Notice, Run, Suggestion, Todo } from "../../schemas/index.js";
import { COPY } from "../copy.js";
import { renderDateLink } from "./date-link.js";
import { renderDecideArticle, renderGoalDueArticle } from "./decide.js";
import { renderPage, type Bubble, type PageInput } from "./layout.js";
import { postForm } from "./parts.js";

type Frame = Pick<PageInput, "dialog" | "toast" | "top">;

/** 先摆出来几条提醒;其余的写明还有几条,点开看全 */
const REMINDERS_SHOWN = 3;
/** 最急的几件变成泡泡,和 public/lumi.js 的 SLOTS 一样多 */
const BUBBLES = 3;
/** 泡泡之外,列表里先摆出来几件 */
const LISTED = 3;

function folded(items: readonly string[], label: (count: number) => string): string {
  if (items.length === 0) return "";
  return `<details class="more"><summary>${escapeHtml(label(items.length))}</summary>${items.join("")}</details>`;
}

export interface ReminderView {
  id: string;
  kind: Notice["kind"];
  title: string;
  todoId: string;
}

/** 真实版:没关的一直在,直到关掉、做完,或者事情本身过去了 */
export function keptReminders(notices: readonly Notice[], todos: readonly Todo[], userId: string, now: Date): ReminderView[] {
  const own = new Map(todos.filter((todo) => todo.userId === userId).map((todo) => [todo.id, todo]));
  return notices
    .filter((item) => item.userId === userId && item.dismissedAt === null)
    .sort((left, right) => (left.scheduledFor === right.scheduledFor ? (left.id < right.id ? 1 : -1) : left.scheduledFor < right.scheduledFor ? 1 : -1))
    .flatMap((item) => {
      const title = reminderText(item, own.get(item.todoId), now);
      return title === null ? [] : [{ id: item.id, kind: item.kind, title, todoId: item.todoId }];
    });
}

export function boardReminders(notices: readonly Notice[], userId: string, now: Date): ReminderView[] {
  const today = localDate(now);
  return notices
    .filter((item) => item.userId === userId && item.dismissedAt === null && localDate(new Date(item.createdAt)) === today)
    .sort((left, right) => {
      if (left.createdAt === right.createdAt) return left.id < right.id ? 1 : -1;
      return left.createdAt < right.createdAt ? 1 : -1;
    })
    .map((item) => ({ id: item.id, kind: item.kind, title: item.title, todoId: item.todoId }));
}

/** 盯的数到了：写清从多少到多少，能去看记录，能点掉 */
function hitRow(hit: NumberHit, csrf: string): string {
  const close = postForm({
    action: "/notices/" + hit.noticeId + "/dismiss",
    csrf,
    fields: { ret: "/" },
    buttons: [{ label: COPY.remindClose, role: "secondary", ariaLabel: COPY.remindCloseLabel }],
  });
  return `<div class="reminder"><span class="muted">${escapeHtml(COPY.numberHit)}</span><p>${escapeHtml(hit.text)} <a href="/watches">${escapeHtml(COPY.numberSee)}</a></p>${close}</div>`;
}

export function renderReminders(items: readonly ReminderView[] = [], csrf = "", hits: readonly NumberHit[] = []): string {
  if (items.length + hits.length === 0) return "";
  const many = items.length + hits.length > REMINDERS_SHOWN;
  const reminders = items.map((item) => {
    const tick =
      item.kind === "repeat"
        ? postForm({
            action: "/todos/" + item.todoId + "/tick",
            csrf,
            fields: { ret: "/", noticeId: item.id },
            buttons: [{ label: COPY.remindDone, role: "primary" }],
          })
        : "";
    const close = postForm({
      action: "/notices/" + item.id + "/dismiss",
      csrf,
      fields: { ret: "/" },
      buttons: [{ label: COPY.remindClose, role: "secondary", ariaLabel: COPY.remindCloseLabel }],
    });
    // 条数多时一条条关,看板不整页刷新,展开的不会收回去
    const buttons = many ? (tick + close).replaceAll("<form ", "<form data-live ") : tick + close;
    return `<div class="reminder"><span class="muted">${escapeHtml(COPY.remindLabel)}</span><p>${escapeHtml(item.title)}</p>${buttons}</div>`;
  });
  const told = hits.map((hit) => (many ? hitRow(hit, csrf).replaceAll("<form ", "<form data-live ") : hitRow(hit, csrf)));
  const rows = [...told, ...reminders];
  return `<section class="reminders">${rows.slice(0, REMINDERS_SHOWN).join("")}${folded(rows.slice(REMINDERS_SHOWN), COPY.remindMore)}</section>`;
}

export function renderGoals(section = ""): string {
  return section;
}

export function renderTodos(section = ""): string {
  return section;
}

export function renderSuggestions(section = ""): string {
  return section;
}

function readyCard(card: Suggestion, label: string, csrf: string): string {
  const view = postForm({
    action: "/suggestions/" + card.id + "/view",
    csrf,
    fields: { ret: "/" },
    buttons: [{ label: COPY.suggestView, role: "secondary" }],
  });
  return `<li class="board-card"><span>${escapeHtml(label)}</span>${view}</li>`;
}

function trimCard(card: Suggestion, todo: Todo, now: Date, csrf: string): string {
  if (card.proposedDate === null) return "";
  const retain = postForm({
    action: "/suggestions/" + card.id + "/retain",
    csrf,
    fields: { ret: "/" },
    buttons: [{ label: COPY.suggestRetain, role: "secondary" }],
  });
  const label = COPY.suggestTrim + " · " + COPY.suggestIdle(idleDayCount(todo.lastTouchedAt, now));
  const change = renderDateLink({ todo, date: card.proposedDate, time: null, now, csrf, ret: "/" });
  const remove = escapeHtml("/?dialog=delete:" + todo.id);
  return `<li class="board-card"><span>${escapeHtml(label)}</span>${change}<a href="${remove}">${escapeHtml(COPY.todoDelete)}</a>${retain}</li>`;
}

export interface SuggestionInput {
  suggestions: readonly Suggestion[];
  todos: readonly Todo[];
  runs: readonly Run[];
  userId: string;
  now: Date;
  csrf: string;
  goals?: readonly Goal[];
}

function visibleCards(input: SuggestionInput): Suggestion[] {
  return visibleSuggestions(input.suggestions, input.todos, input.userId, localDate(input.now), input.now, input.goals);
}

/** 要你定的：放在看板最上面，有脚本时变成泡泡。 */
export function renderSuggestionSection(input: SuggestionInput, ask = ""): string {
  const articles: string[] = [];
  const cards = visibleCards(input);
  const grouped = new Set<string>();
  for (const card of cards) {
    if (grouped.has(card.id)) continue;
    if (card.kind === "goal_due") {
      const goal = input.goals?.find((item) => item.id === card.goalId && item.userId === input.userId);
      if (goal !== undefined) articles.push(renderGoalDueArticle(card, goal, input));
      continue;
    }
    const todo = input.todos.find((item) => item.id === card.todoId && item.userId === input.userId);
    if (todo === undefined) continue;
    const times = sameTodoTimes(card, cards);
    for (const one of times) grouped.add(one.id);
    const html = renderDecideArticle(card, todo, input, times);
    if (html.length > 0) articles.push(html);
  }
  if (articles.length === 0 && ask.length === 0) return "";
  // 泡泡放不下时写明一共几件;「怎么样了」让最急的几件先当泡泡,自己排在它们后面
  const full = articles.length >= BUBBLES;
  return [
    `<section class="suggestions"><h2>${escapeHtml(COPY.suggestTitle)}</h2>`,
    articles.length > BUBBLES ? `<p class="suggest-count">${escapeHtml(COPY.suggestCount(articles.length))}</p>` : "",
    full ? "" : ask,
    ...articles.slice(0, BUBBLES),
    full ? ask : "",
    ...articles.slice(BUBBLES, BUBBLES + LISTED),
    folded(articles.slice(BUBBLES + LISTED), COPY.suggestMore),
    "</section>",
  ].join("");
}

/** 不急的：已备好与建议清理，按待办编号或目标编号挂在那一行下面。 */
export function renderAttachedCards(input: SuggestionInput): Map<string, string> {
  const cards = new Map<string, string>();
  const add = (id: string, html: string): void => {
    if (html.length > 0) cards.set(id, (cards.get(id) ?? "") + html);
  };
  for (const card of visibleCards(input)) {
    if (card.kind === "ready" && card.todoId === null && card.goalId !== null) {
      add(card.goalId, readyCard(card, COPY.suggestListReady, input.csrf));
      continue;
    }
    const todo = input.todos.find((item) => item.id === card.todoId && item.userId === input.userId);
    if (todo === undefined) continue;
    if (card.kind === "ready") add(todo.id, readyCard(card, COPY.suggestBriefReady, input.csrf));
    if (card.kind === "trim") add(todo.id, trimCard(card, todo, input.now, input.csrf));
  }
  return cards;
}

export function renderNewsBlock(body: string): string {
  return [
    '<section class="news">',
    '<div class="news-head">',
    `<h2>${escapeHtml(COPY.newsTitle)}</h2>`,
    `<a href="/news">${escapeHtml(COPY.newsArchive)}</a>`,
    "</div>",
    `<div class="news-body">${body}</div>`,
    `<details><summary>${escapeHtml(COPY.subscribeSummary)}</summary>${escapeHtml(COPY.subscribeBody)}</details>`,
    "</section>",
  ].join("");
}

/** 真实版第一次打开、什么都还没有时，先告诉你怎么开始 */
function startSection(): string {
  return `<section class="start"><h2>${escapeHtml(COPY.boardStartTitle)}</h2><p>${escapeHtml(COPY.boardStartText)}</p><p><a class="btn-primary" data-talk href="/chat">${escapeHtml(COPY.boardStartTalk)}</a></p></section>`;
}

export function renderBoardPage(input: Frame & { newsBody: string | null; drawer?: string; todos?: string; reminders?: string; goals?: string; suggestions?: string; bubble?: Bubble; greeting?: { hour: number; ready: number; decide: number; watching: number; everReady: boolean }; start?: boolean; /** 有正在查的 */ checking?: boolean; /** 都还在排队 */ lining?: boolean }): string {
  const g = input.greeting;
  const head = g === undefined
    ? `<h1>${escapeHtml(COPY.boardTitle)}</h1>`
    : `<h1 class="board-hello">${escapeHtml(COPY.boardGreeting(g.hour))}，<em>${escapeHtml(COPY.boardGreetingTail)}</em></h1><p class="board-status">${escapeHtml(input.start === true ? COPY.boardStart : COPY.boardStatus(g.ready, g.decide, g.watching, g.everReady) + (input.lining === true ? COPY.stepLining : input.checking === true ? COPY.watchChecking : ""))}</p>`;
  const body = [
    head,
    input.start === true ? startSection() : "",
    input.reminders ?? renderReminders(),
    renderSuggestions(input.suggestions ?? ""),
    renderGoals(input.goals ?? ""),
    renderTodos(input.todos ?? ""),
    input.newsBody !== null ? renderNewsBlock(input.newsBody) : "",
    input.drawer ?? "",
  ].join("");
  return renderPage({
    live: input.checking,
    title: COPY.boardTitle,
    nav: "board",
    page: "board",
    body,
    bubble: input.bubble ?? true,
    dialog: input.dialog,
    toast: input.toast,
    top: input.top,
  });
}
