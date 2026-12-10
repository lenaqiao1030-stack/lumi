import { escapeHtml } from "../../page/render.js";
import { COPY } from "../copy.js";
import { renderPage, type PageInput } from "./layout.js";

export function renderChatPage(frame: Pick<PageInput, "dialog" | "toast">): string {
  const body = [
    `<p><a href="/">${escapeHtml(COPY.backBoard)}</a></p>`,
    `<h1>${escapeHtml(COPY.chatTitle)}</h1>`,
    `<p>${escapeHtml(COPY.chatHello)}</p>`,
  ].join("");
  return renderPage({
    title: COPY.chatTitle,
    nav: "hidden",
    body,
    bubble: null,
    dialog: frame.dialog,
    toast: frame.toast,
  });
}
