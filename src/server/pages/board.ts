import { localDate } from "../../pa/clock.js";
import { escapeHtml } from "../../page/render.js";
import type { Notice } from "../../schemas/index.js";
import { COPY } from "../copy.js";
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

export function renderSuggestions(): string {
  return "";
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

export function renderBoardPage(input: Frame & { newsBody: string; todos?: string; reminders?: string; goals?: string; bubble?: Bubble }): string {
  const body = [
    `<h1>${escapeHtml(COPY.boardTitle)}</h1>`,
    input.reminders ?? renderReminders(),
    renderGoals(input.goals ?? ""),
    renderTodos(input.todos ?? ""),
    renderSuggestions(),
    renderNewsBlock(input.newsBody),
  ].join("");
  return renderPage({
    title: COPY.boardTitle,
    nav: "board",
    body,
    bubble: input.bubble ?? true,
    dialog: input.dialog,
    toast: input.toast,
    top: input.top,
  });
}
