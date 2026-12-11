import { escapeHtml } from "../../page/render.js";
import { COPY } from "../copy.js";
import { renderPage, type Bubble, type PageInput } from "./layout.js";

type Frame = Pick<PageInput, "dialog" | "toast">;

export function renderReminders(): string {
  return "";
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

export function renderBoardPage(input: Frame & { newsBody: string; todos?: string; goals?: string; bubble?: Bubble }): string {
  const body = [
    `<h1>${escapeHtml(COPY.boardTitle)}</h1>`,
    renderReminders(),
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
  });
}
