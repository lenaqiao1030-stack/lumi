import { escapeHtml } from "../../page/render.js";
import { COPY, dateWeekLabel } from "../copy.js";
import { renderPage, type Bubble, type PageInput } from "./layout.js";

type Frame = Pick<PageInput, "dialog" | "toast" | "top">;

function dayLabel(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (match === null) return day;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  return dateWeekLabel(new Date(year, month - 1, date));
}

function backLink(): string {
  return `<p><a href="/">${escapeHtml(COPY.backBoard)}</a></p>`;
}

export function renderNewsListPage(input: Frame & { items: readonly { id: string; date: string }[] }): string {
  const rows = input.items
    .map((item) => `<li><a href="/news/${escapeHtml(item.id)}">${escapeHtml(dayLabel(item.date))}</a></li>`)
    .join("");
  const list = rows.length === 0 ? "" : `<ul>${rows}</ul>`;
  const body = [backLink(), `<h1>${escapeHtml(COPY.newsTitle)}</h1>`, list].join("");
  return renderPage({
    title: COPY.newsTitle,
    nav: "board",
    body,
    bubble: true,
    dialog: input.dialog,
    toast: input.toast,
    top: input.top,
  });
}

export function renderNewsDetailPage(input: Frame & { date: string; newsBody: string; drawer?: string; bubble?: Bubble }): string {
  const body = [
    `<h1>${escapeHtml(dayLabel(input.date))}</h1>`,
    `<div class="news-body">${input.newsBody}</div>`,
    input.drawer ?? "",
  ].join("");
  return renderPage({
    title: COPY.newsTitle,
    nav: "board",
    body,
    bubble: input.bubble ?? true,
    dialog: input.dialog,
    toast: input.toast,
    top: input.top,
  });
}
