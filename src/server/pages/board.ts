import { idleDayCount, visibleSuggestions } from "../../pa/attention.js";
import { localDate } from "../../pa/clock.js";
import { escapeHtml } from "../../page/render.js";
import type { Goal, Notice, Run, Suggestion, Todo } from "../../schemas/index.js";
import { COPY, dateLabel } from "../copy.js";
import { renderPage, type Bubble, type PageInput } from "./layout.js";
import { postForm } from "./parts.js";

type Frame = Pick<PageInput, "dialog" | "toast" | "top">;

export interface ReminderView {
  id: string;
  kind: Notice["kind"];
  title: string;
  todoId: string;
}

export function boardReminders(notices: readonly Notice[], userId: string, now: Date): ReminderView[] {
  const today = localDate(now);
  return notices
    .filter((item) => item.userId === userId && item.dismissedAt === null && localDate(new Date(item.createdAt)) === today)
    .sort((left, right) => {
      if (left.createdAt === right.createdAt) return left.id < right.id ? 1 : -1;
      return left.createdAt < right.createdAt ? 1 : -1;
    })
    .slice(0, 3)
    .map((item) => ({ id: item.id, kind: item.kind, title: item.title, todoId: item.todoId }));
}

export function renderReminders(items: readonly ReminderView[] = [], csrf = ""): string {
  if (items.length === 0) return "";
  const rows = items.map((item) => {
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
    return `<div class="reminder"><span class="muted">${escapeHtml(COPY.remindLabel)}</span><p>${escapeHtml(item.title)}</p>${tick}${close}</div>`;
  });
  return `<section class="reminders">${rows.join("")}</section>`;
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

function changeHref(todoId: string, date: string, time: string | null): string {
  const href = "/?dialog=date:" + todoId + "&d=" + date;
  if (time === null || time.length === 0) return href;
  return href + "&t=" + time;
}

function sourceTitle(runId: string | null, runs: readonly Run[], userId: string): string | null {
  if (runId === null) return null;
  const run = runs.find((item) => item.id === runId && item.userId === userId);
  const title = run?.sources[0]?.title;
  if (title === undefined || title.length === 0) return null;
  return title;
}

function proposedLabel(date: string, time: string | null): string {
  const [year, month, day] = date.split("-").map(Number);
  const label = dateLabel(new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1));
  return time === null || time.length === 0 ? label : label + " " + time;
}

function decideArticle(card: Suggestion, todo: Todo, source: string | null, csrf: string): string {
  if (card.kind !== "time_change" || card.proposedDate === null) return "";
  const href = changeHref(todo.id, card.proposedDate, card.proposedTime);
  const moved = COPY.suggestMoved(proposedLabel(card.proposedDate, card.proposedTime));
  const sourceLine = source === null ? "" : `<p>${escapeHtml(COPY.suggestSource(source))}</p>`;
  const keep = postForm({
    action: "/suggestions/" + card.id + "/keep",
    csrf,
    fields: { ret: "/" },
    buttons: [{ label: COPY.suggestKeep, role: "secondary" }],
  });
  return `<article class="suggestion" data-title="${escapeHtml(todo.title)}" data-moved="${escapeHtml(moved)}"><p>${escapeHtml(COPY.suggestPending(todo.title))}</p><p>${escapeHtml(card.headline)}</p>${sourceLine}<p><a href="${escapeHtml(href)}">${escapeHtml(COPY.suggestChangeDate)}</a></p>${keep}</article>`;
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
  const href = escapeHtml(changeHref(todo.id, card.proposedDate, null));
  const remove = escapeHtml("/?dialog=delete:" + todo.id);
  return `<li class="board-card"><span>${escapeHtml(label)}</span><a href="${href}">${escapeHtml(COPY.suggestChangeDate)}</a><a href="${remove}">${escapeHtml(COPY.todoDelete)}</a>${retain}</li>`;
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
export function renderSuggestionSection(input: SuggestionInput): string {
  const articles: string[] = [];
  for (const card of visibleCards(input)) {
    const todo = input.todos.find((item) => item.id === card.todoId && item.userId === input.userId);
    if (todo === undefined) continue;
    const html = decideArticle(card, todo, sourceTitle(card.runId, input.runs, input.userId), input.csrf);
    if (html.length > 0) articles.push(html);
  }
  if (articles.length === 0) return "";
  return `<section class="suggestions"><h2>${escapeHtml(COPY.suggestTitle)}</h2>${articles.join("")}</section>`;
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

export function renderBoardPage(input: Frame & { newsBody: string; drawer?: string; todos?: string; reminders?: string; goals?: string; suggestions?: string; bubble?: Bubble; greeting?: { hour: number; ready: number; decide: number; watching: number } }): string {
  const g = input.greeting;
  const head = g === undefined
    ? `<h1>${escapeHtml(COPY.boardTitle)}</h1>`
    : `<h1 class="board-hello">${escapeHtml(COPY.boardGreeting(g.hour))}，<em>${escapeHtml(COPY.boardGreetingTail)}</em></h1><p class="board-status">${escapeHtml(COPY.boardStatus(g.ready, g.decide, g.watching))}</p>`;
  const body = [
    head,
    input.reminders ?? renderReminders(),
    renderSuggestions(input.suggestions ?? ""),
    renderGoals(input.goals ?? ""),
    renderTodos(input.todos ?? ""),
    renderNewsBlock(input.newsBody),
    input.drawer ?? "",
  ].join("");
  return renderPage({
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
