import { escapeHtml } from "../../page/render.js";
import { renderPage, type Nav, type PageInput } from "./layout.js";

export function renderStatusPage(
  message: string,
  nav: Nav,
  frame: Pick<PageInput, "dialog" | "toast"> = {},
): string {
  return renderPage({
    title: message,
    nav,
    body: `<p>${escapeHtml(message)}</p>`,
    bubble: true,
    dialog: frame.dialog,
    toast: frame.toast,
  });
}
