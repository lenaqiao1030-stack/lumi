import { readGoalEndCard } from "../../pa/goal-end.js";
import { ALL_CARDS, defaultUntil, GOAL_CONTEXT_MAX, readActedCard, readAllTodosCard, readDeleteCard, remindLabel } from "../../pa/chat.js";
import { nextRepeatRemind, repeatOf, repeatSummary } from "../../pa/repeat.js";
import { draftTodoSchema } from "../../schemas/chat.js";
import { firstCheckSteps, type CheckStepsView } from "../../pa/check-steps.js";
import { localDate } from "../../pa/clock.js";
import { BRIEF_NOTES_MAX } from "../../pa/material.js";
import { everyText } from "../../pa/number-schedule.js";
import { isMarket, numberRuleOf, ruleText, stepOffer } from "../../pa/number-rule.js";
import type { ShownStop } from "../../pa/watch-view.js";
import { nearLabel } from "../../pa/when.js";
import { escapeHtml } from "../../page/render.js";
import type { Goal, Job, Message, Run, Todo, Watch } from "../../schemas/index.js";
import { clock, COPY } from "../copy.js";
import { postForm } from "./parts.js";
import { renderPage, type PageInput } from "./layout.js";
import { deleteNote } from "./todos.js";
import { renderWrong } from "./wrong.js";

export interface ChatPageInput {
  dialog?: string;
  toast?: string;
  top?: string;
  messages: readonly Message[];
  /** 从哪一条开始列；不传、不认识就列最近的 */
  from?: string | null;
  /** 只列到这一条以前：点「看更早的」时只取多出来的那一段 */
  before?: string | null;
  goals: readonly Goal[];
  todos: readonly Todo[];
  watches: readonly Watch[];
  jobs: readonly Job[];
  runs: readonly Run[];
  /** 这件待办的速览里有几条补充；只有挂着没点的「写进速览」才问 */
  notesOf?: (todoId: string) => number;
  stops?: readonly ShownStop[];
  context: { title: string; value: string } | null;
  defaultDays: number;
  /** 盯数字的几天查一次；不传或 0 是不做 */
  numberEveryDays?: number;
  /** ahead：排队等着回答时，前面还有几位 */
  running: { startedAt: string; ahead?: number | null } | null;
  now: Date;
  slowHintSec: number;
  csrf: string;
  undoActive?: (undoId: string) => boolean;
  newsTitle?: (newsId: string) => string | null;
  panel?: boolean;
  /** 真实版：等回答时每秒看一次 */
  hosted?: boolean;
  /** 还在排队、没开始查的追踪 */
  lining?: ReadonlySet<string>;
  /** 真实版传入：这条回复点过「不对」没有 */
  told?: (replyId: string) => boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  return typeof value === "string" ? value : null;
}

function nullableText(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : null;
}

function contextRows(data: Record<string, unknown>): { label: string; text: string }[] {
  const value = data.context;
  if (!Array.isArray(value)) return [];
  const rows: { label: string; text: string }[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const label = item.label;
    const text = item.text;
    if (typeof label !== "string" || typeof text !== "string") continue;
    rows.push({ label, text });
  }
  return rows;
}

function whenLabel(date: string | null, time: string | null, now: Date): string | null {
  return date === null ? null : nearLabel(date, time, now);
}

function line(label: string, value: string): string {
  return `<p><span class="muted">${escapeHtml(label)}</span> ${escapeHtml(value)}</p>`;
}

function viewLink(href: string): string {
  return `<a href="${escapeHtml(href)}">${escapeHtml(COPY.chatView)}</a>`;
}

function cardActions(messageId: string, csrf: string, primary: string, secondary: string, role: "primary" | "danger" = "primary", between = ""): string {
  const confirm = postForm({
    action: `/cards/${messageId}/confirm`,
    csrf,
    fields: {},
    buttons: [{ label: primary, role }],
  });
  const decline = postForm({
    action: `/cards/${messageId}/decline`,
    csrf,
    fields: {},
    buttons: [{ label: secondary, role: "secondary" }],
  });
  return confirm + between + decline;
}

/** 「提醒 周日 10:00」；重复的写「重复 每天 22:00」和下一次提醒 */
function scheduleRows(data: Record<string, unknown>, now: Date): string[] {
  const repeat = draftTodoSchema.shape.repeat.safeParse(data.repeat);
  if (repeat.success && repeat.data != null) {
    const rule = repeatOf(repeat.data, nullableText(data, "time")).repeat;
    const next = nextRepeatRemind(rule, localDate(now), clock(now));
    return [
      line(COPY.chatRepeat, repeatSummary(rule)),
      line(COPY.todoFieldRemind, next === null ? COPY.todoRemindNone : COPY.todoRemindFrom(nearLabel(next.date, next.time, now))),
    ];
  }
  const when = { date: nullableText(data, "date"), time: nullableText(data, "time") };
  return [line(COPY.todoFieldRemind, remindLabel(when, textOf(data, "remind") ?? "none", now))];
}

function goalCard(message: Message, data: Record<string, unknown>, now: Date, csrf: string): string {
  const card = message.card;
  if (card === null || card.kind !== "goal") return "";
  const title = textOf(data, "title") ?? "";
  const deadline = nullableText(data, "deadline");
  const rows = contextRows(data);
  const watch = nullableText(data, "withGoalWatch");
  const parts = [
    line(COPY.chatGoal, title),
    line(COPY.chatDeadline, deadline === null ? COPY.chatNoDeadline : nearLabel(deadline, null, now)),
  ];
  if (rows.length > 0) {
    parts.push(`<p>${escapeHtml(COPY.chatContext)}</p>`);
    for (const row of rows) {
      parts.push(`<p>${escapeHtml(row.label)}：${escapeHtml(row.text)}</p>`);
    }
  }
  if (watch !== null && watch.length > 0) parts.push(`<p>${escapeHtml(COPY.chatWillWatch)}${escapeHtml(watch)}</p>`);
  if (card.status === "pending") parts.push(cardActions(message.id, csrf, COPY.chatConfirm, COPY.chatSkip));
  if (card.status === "confirmed") {
    const id = card.resultIds[0];
    const link = typeof id === "string" && id.length > 0 ? viewLink(`/goals/${id}`) : "";
    parts.push(`<p>${escapeHtml(COPY.chatGoalSaved)} ${link}</p>`);
  }
  if (card.status === "declined") parts.push(`<p>${escapeHtml(COPY.chatNotSaved)}</p>`);
  return parts.join("");
}

function todoCard(
  message: Message,
  data: Record<string, unknown>,
  goals: readonly Goal[],
  now: Date,
  csrf: string,
): string {
  const card = message.card;
  if (card === null || card.kind !== "todo") return "";
  const title = textOf(data, "title") ?? "";
  const when = whenLabel(nullableText(data, "date"), nullableText(data, "time"), now);
  const titleText = when === null ? title : `${title} ${when}`;
  const goalId = nullableText(data, "goalId");
  const goal = goalId === null ? undefined : goals.find((item) => item.id === goalId);
  const watch = nullableText(data, "watchQuery");
  const parts = [line(COPY.chatYouDo, titleText), ...scheduleRows(data, now)];
  if (goal !== undefined) parts.push(line(COPY.chatLinkedGoal, goal.title));
  if (watch !== null && watch.length > 0) {
    parts.push(`<p>${escapeHtml(COPY.chatGiveLumi)}</p>`);
    parts.push(`<p>${escapeHtml(COPY.chatWatch)}${escapeHtml(watch)}</p>`);
  }
  if (card.status === "pending") parts.push(cardActions(message.id, csrf, COPY.chatAddTodo, COPY.chatSkip));
  if (card.status === "confirmed") {
    const id = card.resultIds[0];
    const link = typeof id === "string" && id.length > 0 ? viewLink(`/todos/${id}`) : "";
    parts.push(`<p>${escapeHtml(COPY.chatAdded)} ${link}</p>`);
  }
  if (card.status === "declined") parts.push(`<p>${escapeHtml(COPY.chatNotAdded)}</p>`);
  return parts.join("");
}

function shown(value: string | null, goals: readonly Goal[]): string {
  if (value === null || value.length === 0) return COPY.chatEmpty;
  const goal = goals.find((item) => item.id === value);
  if (goal !== undefined) return goal.title;
  return value;
}

function fieldLabel(key: string): string {
  if (key === "title") return COPY.todoFieldTitle;
  if (key === "date") return COPY.todoFieldDate;
  if (key === "time") return COPY.chatFieldTime;
  if (key === "remind") return COPY.todoFieldRemind;
  if (key === "goalId") return COPY.chatFieldGoal;
  if (key === "deadline") return COPY.chatDeadline;
  if (key === "query") return COPY.chatFieldQuery;
  if (key === "until") return COPY.chatUntil;
  return key;
}

function objectTitle(data: Record<string, unknown>, goals: readonly Goal[], todos: readonly Todo[], watches: readonly Watch[]): string {
  const target = textOf(data, "target");
  const id = textOf(data, "id") ?? "";
  if (target === "todo") return todos.find((item) => item.id === id)?.title ?? id;
  if (target === "goal") return goals.find((item) => item.id === id)?.title ?? id;
  if (target === "watch") return watches.find((item) => item.id === id)?.query ?? id;
  return id;
}

function editRows(data: Record<string, unknown>, goals: readonly Goal[], now: Date): string[] {
  const changes = isRecord(data.changes) ? data.changes : {};
  const from = isRecord(data.from) ? data.from : {};
  const rows: string[] = [];
  const moment = (value: unknown): string | null =>
    isRecord(value) ? remindLabel({ date: nullableText(value, "date"), time: nullableText(value, "time") }, textOf(value, "remind") ?? "none", now) : null;
  const before = moment(data.before);
  const after = moment(data.after);
  const repeats = isRecord(data.repeats) ? data.repeats : null;
  // 只列变了的
  const changed = (label: string, was: string, will: string): void => {
    if (was !== will) rows.push(`<p>${escapeHtml(COPY.chatChanged(label, was, will))}</p>`);
  };
  if (repeats !== null) changed(COPY.chatRepeat, textOf(repeats, "before") ?? "", textOf(repeats, "after") ?? "");
  for (const key of Object.keys(changes)) {
    // 提醒写算出来的时刻，在最后；重复的钟点已经在上面那一行里
    if (key === "remind" || key === "repeat" || (key === "time" && repeats !== null)) continue;
    const show = (value: string | null): string => ((key === "until" || key === "deadline" || key === "date") && value !== null ? nearLabel(value, null, now) : shown(value, goals));
    const was = show(nullableText(from, key));
    const afterValue = changes[key];
    const will = show(afterValue === null || typeof afterValue === "string" ? afterValue : null);
    changed(fieldLabel(key), was, will);
  }
  if (before !== null && after !== null) changed(COPY.todoFieldRemind, before, after);
  else if (after !== null) rows.push(line(COPY.todoFieldRemind, after));
  return rows;
}

function watchCard(message: Message, data: Record<string, unknown>, now: Date, defaultDays: number, everyDays: number, csrf: string, active: boolean): string {
  const card = message.card;
  if (card === null || card.kind !== "watch") return "";
  const query = textOf(data, "query") ?? "";
  const until = nullableText(data, "until") ?? defaultUntil(now, defaultDays);
  const rule = everyDays > 0 ? numberRuleOf(query) : null;
  const parts = [line(COPY.chatTrack, rule === null ? query : rule.subject)];
  if (rule !== null) parts.push(line(COPY.numberWhen, ruleText(rule)));
  parts.push(line(COPY.chatUntil, nearLabel(until, null, now)));
  if (rule !== null) parts.push(`<p class="muted">${escapeHtml((isMarket(rule) ? COPY.numberMarket : COPY.numberDaily)(everyText(everyDays)))}</p>`);
  const offer = rule === null ? null : stepOffer(rule);
  const step = offer === null ? "" : postForm({ action: `/cards/${message.id}/confirm`, csrf, fields: { step: "1" }, buttons: [{ label: offer, role: "secondary" }] });
  if (card.status === "pending") parts.push(cardActions(message.id, csrf, COPY.chatStartWatch, COPY.chatSkip, "primary", step));
  if (card.status === "confirmed") parts.push(`<p>${escapeHtml(COPY.chatWatchStarted)} ${viewLink("/watches")}</p>${active ? step : ""}`);
  if (card.status === "declined") parts.push(`<p>${escapeHtml(COPY.chatWatchSkipped)}</p>`);
  return parts.join("");
}

function editCard(
  message: Message,
  data: Record<string, unknown>,
  goals: readonly Goal[],
  todos: readonly Todo[],
  watches: readonly Watch[],
  now: Date,
  csrf: string,
): string {
  const card = message.card;
  if (card === null || card.kind !== "edit") return "";
  const target = textOf(data, "target");
  const id = textOf(data, "id") ?? "";
  const href = target === "goal" ? `/goals/${id}` : target === "todo" ? `/todos/${id}` : "/watches";
  const parts = [line(COPY.chatEdit, objectTitle(data, goals, todos, watches)), ...editRows(data, goals, now)];
  if (card.status === "pending") parts.push(cardActions(message.id, csrf, COPY.chatConfirm, COPY.chatKeep));
  if (card.status === "confirmed") parts.push(`<p>${escapeHtml(COPY.chatEdited)} ${viewLink(href)}</p>`);
  if (card.status === "declined") parts.push(`<p>${escapeHtml(COPY.chatKeep)}</p>`);
  return parts.join("");
}

/** 满了：说清楚，链到能去掉一条的地方；去掉以后这句自己就没了 */
function fullLine(text: string, href: string, link: string): string {
  return `<p class="muted">${escapeHtml(text)} <a href="${escapeHtml(href)}">${escapeHtml(link)}</a></p>`;
}

function progressCard(message: Message, data: Record<string, unknown>, goals: readonly Goal[], now: Date, csrf: string): string {
  const card = message.card;
  if (card === null || card.kind !== "progress") return "";
  const added = isRecord(data.contextAdd) ? data.contextAdd : {};
  const label = textOf(added, "label") ?? "";
  const text = textOf(added, "text") ?? "";
  const goalId = textOf(data, "goalId") ?? "";
  const parts = [`<p>${escapeHtml(COPY.chatProgress)}</p>`, `<p>${escapeHtml(label)}：${escapeHtml(text)}</p>`];
  const items = Array.isArray(data.youDo) ? data.youDo : [];
  if (items.length > 0) {
    parts.push(`<p>${escapeHtml(COPY.chatYouDo)}</p>`);
    for (const item of items) {
      if (!isRecord(item)) continue;
      const title = textOf(item, "title") ?? "";
      const when = whenLabel(nullableText(item, "date"), nullableText(item, "time"), now);
      parts.push(`<p>${escapeHtml(when === null ? title : `${title} ${when}`)}</p>`, ...scheduleRows(item, now));
    }
  }
  if (card.status === "pending") {
    if ((goals.find((goal) => goal.id === goalId)?.context.length ?? 0) >= GOAL_CONTEXT_MAX) parts.push(fullLine(COPY.contextFull(GOAL_CONTEXT_MAX), `/goals/${goalId}?dialog=edit:${goalId}`, COPY.contextTrim));
    parts.push(cardActions(message.id, csrf, COPY.chatNote, COPY.chatSkip));
  }
  if (card.status === "confirmed") parts.push(`<p>${escapeHtml(COPY.chatNoted)} ${viewLink(`/goals/${goalId}`)}</p>`);
  if (card.status === "declined") parts.push(`<p>${escapeHtml(COPY.chatNotSaved)}</p>`);
  return parts.join("");
}

function noteCard(
  message: Message,
  data: Record<string, unknown>,
  todos: readonly Todo[],
  newsTitle: (newsId: string) => string | null,
  notesOf: (todoId: string) => number,
  csrf: string,
): string {
  const card = message.card;
  if (card === null || card.kind !== "note") return "";
  const todoId = textOf(data, "todoId") ?? "";
  const text = textOf(data, "text") ?? "";
  const newsId = textOf(data, "newsId") ?? "";
  const title = todos.find((item) => item.id === todoId)?.title ?? "";
  const parts: string[] = [];
  if (card.status === "pending") {
    parts.push(`<p>${escapeHtml(COPY.noteInto(title))}</p>`);
    parts.push(`<p>${escapeHtml(text)}</p>`);
    parts.push(`<p>${escapeHtml(COPY.noteSource(newsTitle(newsId) ?? ""))}</p>`);
    if (notesOf(todoId) >= BRIEF_NOTES_MAX) parts.push(fullLine(COPY.notesFull(BRIEF_NOTES_MAX), `/todos/${todoId}#notes`, COPY.notesTrim));
    parts.push(cardActions(message.id, csrf, COPY.noteWrite, COPY.noteSkip));
  }
  if (card.status === "confirmed") {
    parts.push(`<p>${escapeHtml(COPY.noteSaved)} ${viewLink(`/todos/${todoId}`)}</p>`);
  }
  if (card.status === "declined") parts.push(`<p>${escapeHtml(COPY.noteSkipped)}</p>`);
  return parts.join("");
}

function autoWatchCard(message: Message, data: Record<string, unknown>, watches: readonly Watch[], csrf: string): string {
  const card = message.card;
  if (card === null || card.kind !== "auto_watch") return "";
  const query = textOf(data, "query") ?? "";
  const reason = textOf(data, "reason") ?? "";
  const watchId = card.resultIds[0];
  const watch = typeof watchId === "string" ? watches.find((item) => item.id === watchId) : undefined;
  const parts = [line(COPY.chatAutoTitle, query), line(COPY.chatReason, reason)];
  if (watch !== undefined && watch.status === "active") {
    parts.push(postForm({
      action: `/watches/${watch.id}/remove`,
      csrf,
      fields: { ret: "/chat" },
      buttons: [{ label: COPY.chatRemove, role: "secondary" }],
    }));
  } else {
    parts.push(`<p>${escapeHtml(COPY.chatRemoved)}</p>`);
  }
  return parts.join("");
}

function undoButton(undoId: string | undefined, csrf: string, undoActive: (undoId: string) => boolean): string {
  if (undoId === undefined || !undoActive(undoId)) return "";
  // 和底部提示条一样，到时间自己收起来：看得见就一定撤得了
  return `<div class="undo-brief">${postForm({ action: `/undo/${undoId}`, csrf, fields: { ret: "/chat" }, buttons: [{ label: COPY.undo, role: "secondary" }] })}</div>`;
}

/** 已经做了的：做了什么在上面那句里，这里只放「撤销」 */
function actedCard(message: Message, csrf: string, undoActive: (undoId: string) => boolean): string {
  if (message.card?.status === "declined") return `<p>${escapeHtml(COPY.chatUndone)}</p>`;
  return undoButton(readActedCard(message.card?.data)?.undoId, csrf, undoActive);
}

function deleteCard(message: Message, csrf: string, undoActive: (undoId: string) => boolean): string {
  const card = message.card;
  const data = readDeleteCard(card?.data);
  if (card === null || data === null) return "";
  const parts = data.items.flatMap((item) => {
    const note = deleteNote({ activeWatches: item.watches, materialTitles: item.materials });
    return [line(COPY.todoDelete, item.title), ...(note === null ? [] : [`<p class="muted">${escapeHtml(note)}</p>`])];
  });
  if (card.status === "pending") parts.push(cardActions(message.id, csrf, COPY.todoDelete, COPY.chatKeep, "danger"));
  if (card.status === "confirmed") parts.push(`<p>${escapeHtml(COPY.chatDeleted)}</p>`, undoButton(data.undoId, csrf, undoActive));
  if (card.status === "declined") parts.push(`<p>${escapeHtml(data.undoId === undefined ? COPY.chatKeep : COPY.chatUndone)}</p>`);
  return parts.join("");
}

/** 结束目标：写清会停掉哪些追踪、会留下哪些待办 */
function goalEndCard(message: Message, csrf: string): string {
  const card = message.card;
  const data = readGoalEndCard(card?.data);
  if (card === null || data === null) return "";
  const achieved = data.how === "achieved";
  const parts = data.items.flatMap((item) => [
    line(COPY.chatGoal, item.title),
    ...(item.watches.length === 0 ? [] : [line(COPY.goalEndWatches, COPY.goalEndNames(item.watches))]),
    ...(item.todos.length === 0 ? [] : [line(COPY.goalEndTodos, COPY.goalEndNames(item.todos))]),
  ]);
  if (card.status === "pending") {
    parts.push(`<p class="muted">${escapeHtml(COPY.goalEndMoves)}</p>`, cardActions(message.id, csrf, achieved ? COPY.goalAchieve : COPY.goalEnd, COPY.chatKeep, achieved ? "primary" : "danger"));
  }
  const id = card.resultIds.length === 1 ? card.resultIds[0] : undefined;
  if (card.status === "confirmed") parts.push(`<p>${escapeHtml(achieved ? COPY.goalAchievedDone : COPY.goalEndDone)}${id === undefined ? "" : ` ${viewLink(`/goals/${id}`)}`}</p>`);
  if (card.status === "declined") parts.push(`<p>${escapeHtml(data.gone === true ? COPY.goalEndGone : COPY.chatKeep)}</p>`);
  return parts.join("");
}

/** 几件一起记、一起改时最下面那条：还有没选的才有按钮 */
function allTodosCard(message: Message, messages: readonly Message[], csrf: string): string {
  const ids = new Set(readAllTodosCard(message.card?.data));
  const states = messages.flatMap((item) => (ids.has(item.id) && item.card !== null ? [item.card.status] : []));
  const edits = message.card?.kind === "edit_all";
  if (states.includes("pending")) return edits ? cardActions(message.id, csrf, COPY.chatEditAll, COPY.chatEditNone) : cardActions(message.id, csrf, COPY.chatAddAll, COPY.chatAddNone);
  const added = states.filter((status) => status === "confirmed").length;
  if (edits) return `<p>${escapeHtml(added === 0 ? COPY.chatEditedNone : COPY.chatEditedSome(added, states.length - added))}</p>`;
  return `<p>${escapeHtml(added === 0 ? COPY.chatNotAdded : COPY.chatAddedSome(added, states.length - added))}</p>`;
}

function memoryCard(kind: string, data: unknown, csrf: string, undoActive: (undoId: string) => boolean): string {
  const parts: string[] = [];
  if (kind === "forgotten") parts.push(`<p class="muted">${escapeHtml(COPY.memoryUntouched)}</p>`);
  const undoId = isRecord(data) && typeof data.undoId === "string" ? data.undoId : null;
  if (undoId !== null) parts.push(undoButton(undoId, csrf, undoActive));
  return parts.join("");
}

interface StepSource {
  watches: readonly Watch[];
  jobs: readonly Job[];
  runs: readonly Run[];
  stops: readonly ShownStop[];
  resumes: boolean;
  lining: ReadonlySet<string> | undefined;
  now: Date;
  noteLive(): void;
}

function stepsList(view: CheckStepsView): string {
  const items = view.steps
    .map((step) => {
      const cls = step.state === "done" ? "step-done" : "step-doing";
      return `<li class="${cls}">${escapeHtml(step.text)}</li>`;
    })
    .join("");
  return `<ol class="steps">${items}</ol>`;
}

function checkStepsHtml(message: Message, source: StepSource): string {
  const card = message.card;
  if (card === null || card.status !== "confirmed") return "";
  if (card.kind !== "todo" && card.kind !== "goal" && card.kind !== "watch") return "";
  const blocks: string[] = [];
  for (const id of card.resultIds) {
    if (!id.startsWith("w_")) continue;
    const watch = source.watches.find((item) => item.id === id);
    if (watch === undefined) continue;
    const view = firstCheckSteps(watch, source.jobs, source.runs, source.now, 10, source.stops, source.resumes, source.lining?.has(id) === true);
    if (view === null) continue;
    if (view.live) source.noteLive();
    blocks.push(stepsList(view));
  }
  return blocks.join("");
}

function renderCard(
  message: Message,
  goals: readonly Goal[],
  todos: readonly Todo[],
  watches: readonly Watch[],
  now: Date,
  defaultDays: number,
  everyDays: number,
  csrf: string,
  undoActive: (undoId: string) => boolean,
  steps: StepSource,
  newsTitle: (newsId: string) => string | null,
  notesOf: (todoId: string) => number,
  messages: readonly Message[],
): string {
  const card = message.card;
  if (card === null) return "";
  let body = "";
  if (card.kind === "acted") return actedCard(message, csrf, undoActive);
  if (card.kind === "delete") return deleteCard(message, csrf, undoActive);
  if (card.kind === "goal_end") return goalEndCard(message, csrf);
  if (ALL_CARDS.has(card.kind)) return allTodosCard(message, messages, csrf);
  if (card.kind === "memory_saved" || card.kind === "forgotten") body = memoryCard(card.kind, card.data, csrf, undoActive);
  else if (!isRecord(card.data)) body = "";
  else if (card.kind === "goal") body = goalCard(message, card.data, now, csrf);
  else if (card.kind === "todo") body = todoCard(message, card.data, goals, now, csrf);
  else if (card.kind === "watch") body = watchCard(message, card.data, now, defaultDays, everyDays, csrf, watches.some((watch) => watch.id === card.resultIds[0] && watch.status === "active"));
  else if (card.kind === "edit") body = editCard(message, card.data, goals, todos, watches, now, csrf);
  else if (card.kind === "progress") body = progressCard(message, card.data, goals, now, csrf);
  else if (card.kind === "note") body = noteCard(message, card.data, todos, newsTitle, notesOf, csrf);
  else if (card.kind === "auto_watch") body = autoWatchCard(message, card.data, watches, csrf);
  return body + checkStepsHtml(message, steps);
}

function thinking(running: { startedAt: string; ahead?: number | null }, now: Date, slowHintSec: number): string {
  if (typeof running.ahead === "number") return `<p class="msg-lumi"><span class="step-doing">${escapeHtml(COPY.chatAhead(running.ahead))}</span></p>`;
  const started = new Date(running.startedAt).getTime();
  const elapsed = now.getTime() - started;
  const hard = Number.isFinite(elapsed) && elapsed >= slowHintSec * 1000;
  const text = hard ? COPY.chatThinkingHard : COPY.chatThinking;
  return `<p class="msg-lumi">${escapeHtml(text)}</p>`;
}

/** waiting：Lumi 还在答，先能打字，不能发 */
function sendForm(csrf: string, ctx: string | null, waiting = false): string {
  const form = postForm({
    action: "/chat",
    csrf,
    fields: ctx === null ? {} : { ctx },
    buttons: [{ label: COPY.chatSend, role: "primary" }],
    body: '<textarea name="text" rows="3" maxlength="500" required></textarea>',
  });
  return waiting ? form.replace("<button ", "<button disabled ") : form;
}

/** 一次列几条 */
const PAGE = 50;

/** 列哪一段；早的那 50 条只在你点「看更早的」时才画 */
function pageOf(input: Pick<ChatPageInput, "messages" | "from" | "before">): { start: number; end: number } {
  const { messages } = input;
  const at = (id: string | null | undefined): number => (id == null ? -1 : messages.findIndex((message) => message.id === id));
  const from = at(input.from);
  const before = at(input.before);
  return { start: from === -1 ? Math.max(0, messages.length - PAGE) : from, end: from !== -1 && before > from ? before : messages.length };
}

function olderLink(messages: readonly Message[], start: number, ctx: string | null): string {
  const first = messages[start];
  const from = messages[Math.max(0, start - PAGE)];
  if (start === 0 || first === undefined || from === undefined) return "";
  return `<p class="chat-older" data-older><a href="${escapeHtml(`/chat?${ctx === null ? "" : `ctx=${ctx}&`}from=${from.id}#${first.id}`)}">${escapeHtml(COPY.chatOlder)}</a></p>`;
}

export function renderChatPage(input: ChatPageInput): string {
  const undoActive = input.undoActive ?? (() => false);
  const newsTitle = input.newsTitle ?? (() => null);
  const { start, end } = pageOf(input);
  const visible = input.messages.slice(start, end);
  let stepsLive = false;
  const steps: StepSource = {
    watches: input.watches,
    jobs: input.jobs,
    runs: input.runs,
    stops: input.stops ?? [],
    resumes: input.hosted === true,
    lining: input.lining,
    now: input.now,
    noteLive() {
      stepsLive = true;
    },
  };
  const blocks = [
    // 真实版：返回一直固定在顶上，输入框一直在底部（theme.ts 的 .chat-top）
    input.hosted === true ? `<p class="chat-top"><a href="/">${escapeHtml(COPY.chatBack)}</a></p>` : `<p><a href="/">${escapeHtml(COPY.backBoard)}</a></p>`,
    `<h1>${escapeHtml(COPY.chatTitle)}</h1>`,
  ];
  if (input.context !== null) {
    blocks.push(`<p>${escapeHtml(COPY.chatAbout(input.context.title))} <a href="/chat">${escapeHtml(COPY.chatClose)}</a></p>`);
  }
  blocks.push(`<p>${escapeHtml(COPY.chatHello)}</p>`);
  if (visible.length === 0) blocks.push(`<p class="msg-lumi">${escapeHtml(COPY.chatOpening)}</p>`);
  blocks.push(olderLink(input.messages, start, input.context?.value ?? null));
  for (const message of visible) {
    const kind = message.role === "user" ? "msg-user" : "msg-lumi";
    const card = renderCard(
      message,
      input.goals,
      input.todos,
      input.watches,
      input.now,
      input.defaultDays,
      input.numberEveryDays ?? 0,
      input.csrf,
      undoActive,
      steps,
      newsTitle,
      input.notesOf ?? (() => 0),
      input.messages,
    );
    // 几张卡一起出时，上面那句只有标题，卡里第一行就是它，不写两遍。分隔线只画在开头那一段下面，放一个看不见的占位，就没有线
    const bare = card !== "" && (message.card?.kind === "todo" || message.card?.kind === "edit") && /^「[^\n]*」$/.test(message.text);
    const open = `<article class="${kind}" id="${escapeHtml(message.id)}">`;
    blocks.push(bare ? `${open}<span hidden></span>${card}</article>` : `${open}<p>${escapeHtml(message.text)}</p>${card}</article>`);
  }
  const last = visible.at(-1);
  if (input.told !== undefined && input.running === null && last?.role === "lumi" && last.jobId !== null) {
    blocks.push(renderWrong({ replyId: last.id, told: input.told(last.id), ret: input.context === null ? "/chat" : `/chat?ctx=${input.context.value}`, csrf: input.csrf }));
  }
  if (input.running !== null) blocks.push(thinking(input.running, input.now, input.slowHintSec));
  if (input.running === null || input.hosted === true) blocks.push(sendForm(input.csrf, input.context?.value ?? null, input.running !== null));
  return renderPage({
    title: COPY.chatTitle,
    nav: "hidden",
    body: blocks.join(""),
    bubble: null,
    dialog: input.dialog,
    toast: input.toast,
    top: input.top,
    refresh: input.running !== null && input.hosted === true ? 1 : input.running !== null || stepsLive ? 2 : undefined,
    panel: input.panel,
    hosted: input.hosted,
  });
}

export type ChatFrame = Pick<PageInput, "dialog" | "toast" | "top">;
