import { escapeHtml } from "../../page/render.js";
import { COPY } from "../copy.js";
import { renderPage, type PageInput } from "./layout.js";
import { hint } from "./parts.js";

export function renderWatchesPage(frame: Pick<PageInput, "dialog" | "toast" | "top">): string {
  const body = [
    `<h1>${escapeHtml(COPY.watchesTitle)}</h1>`,
    hint(COPY.watchesHint),
    `<p>${escapeHtml(COPY.watchesEmpty)}</p>`,
  ].join("");
  return renderPage({
    title: COPY.watchesTitle,
    nav: "watches",
    body,
    bubble: true,
    dialog: frame.dialog,
    toast: frame.toast,
    top: frame.top,
  });
}
