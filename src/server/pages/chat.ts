import { localDate } from "../../pa/clock.js";
import { defaultUntil } from "../../pa/chat.js";
import { firstCheckSteps, type CheckStepsView } from "../../pa/check-steps.js";
import type { ShownStop } from "../../pa/watch-view.js";
import { timeLabel } from "../../pa/todos.js";
import { escapeHtml } from "../../page/render.js";
import type { Goal, Job, Message, Run, Todo, Watch } from "../../schemas/index.js";
import { clock, COPY, dayLabel } from "../copy.js";
import { postForm } from "./parts.js";
import { renderPage, type PageInput } from "./layout.js";

export interface ChatPageInput {
  dialog?: string;
  toast?: string;
  top?: string;
  messages: readonly Message[];
  goals: readonly Goal[];
  todos: readonly Todo[];
  watches: readonly Watch[];
  jobs: readonly Job[];
  runs: readonly Run[];
  stops?: readonly ShownStop[];
  context: { title: string; value: string } | null;
  defaultDays: number;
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
  if (date === null) return null;
  const iso = now.toISOString();
  const stub: Todo = {
    id: "t_aaaaaaaaaaaa",
    userId: "me",
    title: "事项",
    kind: "once",
    date,
    time,
    remind: "none",
    repeat: null,
    repeatLog: null,
    goalId: null,
    order: 0,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: iso,
    trimAsked: false,
    sourceMessageId: null,
    createdAt: iso,
  };
  return timeLabel(stub, localDate(now), clock(now))?.text ?? null;
}

function line(label: string, value: string): string {
  return `<p><span class="muted">${escapeHtml(label)}</span> ${escapeHtml(value)}</p>`;
}

function viewLink(href: string): string {
  return `<a href="${escapeHtml(href)}">${escapeHtml(COPY.chatView)}</a>`;
}

function cardActions(messageId: string, csrf: string, primary: string, secondary: string): string {
  const confirm = postForm({
    action: `/cards/${messageId}/confirm`,
    csrf,
    fields: {},
    buttons: [{ label: primary, role: "primary" }],
  });
  const decline = postForm({
    action: `/cards/${messageId}/decline`,
    csrf,
    fields: {},
    buttons: [{ label: secondary, role: "secondary" }],
  });
  return confirm + decline;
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
    line(COPY.chatDeadline, deadline === null ? COPY.chatNoDeadline : dayLabel(deadline, now)),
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
  const parts = [line(COPY.chatYouDo, titleText)];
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
  if (value === "same_day_0800") return COPY.todoRemindSameDay;
  if (value === "hour_before") return COPY.todoRemindHour;
  if (value === "prev_day_2000") return COPY.todoRemindPrevDay;
  if (value === "none") return COPY.todoRemindNone;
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
  for (const key of Object.keys(changes)) {
    const show = (value: string | null): string => ((key === "until" || key === "deadline" || key === "date") && value !== null ? dayLabel(value, now) : shown(value, goals));
    const before = show(nullableText(from, key));
    const afterValue = changes[key];
    const after = show(afterValue === null || typeof afterValue === "string" ? afterValue : null);
    rows.push(`<p>${escapeHtml(COPY.chatChanged(fieldLabel(key), before, after))}</p>`);
  }
  return rows;
}

function watchCard(message: Message, data: Record<string, unknown>, now: Date, defaultDays: number, csrf: string): string {
  const card = message.card;
  if (card === null || card.kind !== "watch") return "";
  const query = textOf(data, "query") ?? "";
  const until = nullableText(data, "until") ?? defaultUntil(now, defaultDays);
  const parts = [line(COPY.chatTrack, query), line(COPY.chatUntil, dayLabel(until, now))];
  if (card.status === "pending") parts.push(cardActions(message.id, csrf, COPY.chatStartWatch, COPY.chatSkip));
  if (card.status === "confirmed") parts.push(`<p>${escapeHtml(COPY.chatWatchStarted)} ${viewLink("/watches")}</p>`);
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

function progressCard(message: Message, data: Record<string, unknown>, now: Date, csrf: string): string {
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
      parts.push(`<p>${escapeHtml(when === null ? title : `${title} ${when}`)}</p>`);
    }
  }
  if (card.status === "pending") parts.push(cardActions(message.id, csrf, COPY.chatNote, COPY.chatSkip));
  if (card.status === "confirmed") parts.push(`<p>${escapeHtml(COPY.chatNoted)} ${viewLink(`/goals/${goalId}`)}</p>`);
  if (card.status === "declined") parts.push(`<p>${escapeHtml(COPY.chatNotSaved)}</p>`);
  return parts.join("");
}

function noteCard(
  message: Message,
  data: Record<string, unknown>,
  todos: readonly Todo[],
  newsTitle: (newsId: string) => string | null,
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

function memoryCard(kind: string, data: unknown, csrf: string, undoActive: (undoId: string) => boolean): string {
  const parts: string[] = [];
  if (kind === "forgotten") parts.push(`<p class="muted">${escapeHtml(COPY.memoryUntouched)}</p>`);
  const undoId = isRecord(data) && typeof data.undoId === "string" ? data.undoId : null;
  if (undoId !== null && undoActive(undoId)) {
    parts.push(postForm({
      action: `/undo/${undoId}`,
      csrf,
      fields: { ret: "/chat" },
      buttons: [{ label: COPY.undo, role: "secondary" }],
    }));
  }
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
  csrf: string,
  undoActive: (undoId: string) => boolean,
  steps: StepSource,
  newsTitle: (newsId: string) => string | null,
): string {
  const card = message.card;
  if (card === null) return "";
  let body = "";
  if (card.kind === "memory_saved" || card.kind === "forgotten") body = memoryCard(card.kind, card.data, csrf, undoActive);
  else if (!isRecord(card.data)) body = "";
  else if (card.kind === "goal") body = goalCard(message, card.data, now, csrf);
  else if (card.kind === "todo") body = todoCard(message, card.data, goals, now, csrf);
  else if (card.kind === "watch") body = watchCard(message, card.data, now, defaultDays, csrf);
  else if (card.kind === "edit") body = editCard(message, card.data, goals, todos, watches, now, csrf);
  else if (card.kind === "progress") body = progressCard(message, card.data, now, csrf);
  else if (card.kind === "note") body = noteCard(message, card.data, todos, newsTitle, csrf);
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

function sendForm(csrf: string, ctx: string | null): string {
  return postForm({
    action: "/chat",
    csrf,
    fields: ctx === null ? {} : { ctx },
    buttons: [{ label: COPY.chatSend, role: "primary" }],
    body: '<textarea name="text" rows="3" maxlength="500" required></textarea>',
  });
}

export function renderChatPage(input: ChatPageInput): string {
  const undoActive = input.undoActive ?? (() => false);
  const newsTitle = input.newsTitle ?? (() => null);
  const visible = input.messages.slice(-50);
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
    `<p><a href="/">${escapeHtml(COPY.backBoard)}</a></p>`,
    `<h1>${escapeHtml(COPY.chatTitle)}</h1>`,
  ];
  if (input.context !== null) {
    blocks.push(`<p>${escapeHtml(COPY.chatAbout(input.context.title))} <a href="/chat">${escapeHtml(COPY.chatClose)}</a></p>`);
  }
  blocks.push(`<p>${escapeHtml(COPY.chatHello)}</p>`);
  if (visible.length === 0) blocks.push(`<p class="msg-lumi">${escapeHtml(COPY.chatOpening)}</p>`);
  for (const message of visible) {
    const kind = message.role === "user" ? "msg-user" : "msg-lumi";
    const card = renderCard(
      message,
      input.goals,
      input.todos,
      input.watches,
      input.now,
      input.defaultDays,
      input.csrf,
      undoActive,
      steps,
      newsTitle,
    );
    blocks.push(`<article class="${kind}"><p>${escapeHtml(message.text)}</p>${card}</article>`);
  }
  if (input.running !== null) blocks.push(thinking(input.running, input.now, input.slowHintSec));
  else blocks.push(sendForm(input.csrf, input.context?.value ?? null));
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
  });
}

export type ChatFrame = Pick<PageInput, "dialog" | "toast" | "top">;
