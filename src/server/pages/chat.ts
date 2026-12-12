import { localDate } from "../../pa/clock.js";
import { timeLabel } from "../../pa/todos.js";
import { escapeHtml } from "../../page/render.js";
import type { Goal, Message, Todo } from "../../schemas/index.js";
import { clock, COPY } from "../copy.js";
import { postForm } from "./parts.js";
import { renderPage, type PageInput } from "./layout.js";

export interface ChatPageInput {
  dialog?: string;
  toast?: string;
  messages: readonly Message[];
  goals: readonly Goal[];
  running: { startedAt: string } | null;
  now: Date;
  slowHintSec: number;
  csrf: string;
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

function compareMessage(left: Message, right: Message): number {
  if (left.createdAt < right.createdAt) return -1;
  if (left.createdAt > right.createdAt) return 1;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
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

function cardActions(messageId: string, csrf: string, primary: string): string {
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
    buttons: [{ label: COPY.chatSkip, role: "secondary" }],
  });
  return confirm + decline;
}

function goalCard(message: Message, data: Record<string, unknown>, csrf: string): string {
  const card = message.card;
  if (card === null || card.kind !== "goal") return "";
  const title = textOf(data, "title") ?? "";
  const deadline = nullableText(data, "deadline");
  const rows = contextRows(data);
  const watch = nullableText(data, "withGoalWatch");
  const parts = [
    line(COPY.chatGoal, title),
    line(COPY.chatDeadline, deadline === null ? COPY.chatNoDeadline : deadline),
  ];
  if (rows.length > 0) {
    parts.push(`<p>${escapeHtml(COPY.chatContext)}</p>`);
    for (const row of rows) {
      parts.push(`<p>${escapeHtml(row.label)}：${escapeHtml(row.text)}</p>`);
    }
  }
  if (watch !== null && watch.length > 0) parts.push(`<p>${escapeHtml(COPY.chatWillWatch)}${escapeHtml(watch)}</p>`);
  if (card.status === "pending") parts.push(cardActions(message.id, csrf, COPY.chatConfirm));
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
  if (card.status === "pending") parts.push(cardActions(message.id, csrf, COPY.chatAddTodo));
  if (card.status === "confirmed") {
    const id = card.resultIds[0];
    const link = typeof id === "string" && id.length > 0 ? viewLink(`/todos/${id}`) : "";
    parts.push(`<p>${escapeHtml(COPY.chatAdded)} ${link}</p>`);
  }
  if (card.status === "declined") parts.push(`<p>${escapeHtml(COPY.chatNotAdded)}</p>`);
  return parts.join("");
}

function renderCard(message: Message, goals: readonly Goal[], now: Date, csrf: string): string {
  const card = message.card;
  if (card === null || !isRecord(card.data)) return "";
  if (card.kind === "goal") return goalCard(message, card.data, csrf);
  if (card.kind === "todo") return todoCard(message, card.data, goals, now, csrf);
  return "";
}

function thinking(running: { startedAt: string }, now: Date, slowHintSec: number): string {
  const started = new Date(running.startedAt).getTime();
  const elapsed = now.getTime() - started;
  const hard = Number.isFinite(elapsed) && elapsed >= slowHintSec * 1000;
  const text = hard ? COPY.chatThinkingHard : COPY.chatThinking;
  return `<p class="msg-lumi">${escapeHtml(text)}</p>`;
}

function sendForm(csrf: string): string {
  return postForm({
    action: "/chat",
    csrf,
    fields: {},
    buttons: [{ label: COPY.chatSend, role: "primary" }],
    body: '<textarea name="text" rows="3" maxlength="500" required></textarea>',
  });
}

export function renderChatPage(input: ChatPageInput): string {
  const visible = [...input.messages].sort(compareMessage).slice(-50);
  const blocks = [
    `<p><a href="/">${escapeHtml(COPY.backBoard)}</a></p>`,
    `<h1>${escapeHtml(COPY.chatTitle)}</h1>`,
    `<p>${escapeHtml(COPY.chatHello)}</p>`,
  ];
  if (visible.length === 0) blocks.push(`<p class="msg-lumi">${escapeHtml(COPY.chatOpening)}</p>`);
  for (const message of visible) {
    const kind = message.role === "user" ? "msg-user" : "msg-lumi";
    blocks.push(`<article class="${kind}"><p>${escapeHtml(message.text)}</p>${renderCard(message, input.goals, input.now, input.csrf)}</article>`);
  }
  if (input.running !== null) blocks.push(thinking(input.running, input.now, input.slowHintSec));
  else blocks.push(sendForm(input.csrf));
  return renderPage({
    title: COPY.chatTitle,
    nav: "hidden",
    body: blocks.join(""),
    bubble: null,
    dialog: input.dialog,
    toast: input.toast,
    refresh: input.running === null ? undefined : 2,
  });
}

export type ChatFrame = Pick<PageInput, "dialog" | "toast">;
