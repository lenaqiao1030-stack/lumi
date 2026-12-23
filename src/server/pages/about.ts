import { escapeHtml } from "../../page/render.js";
import { COPY } from "../copy.js";
import { renderPage, type PageInput } from "./layout.js";
import { hint, postForm } from "./parts.js";

export function renderAboutPage(
  input: Pick<PageInput, "dialog" | "toast" | "top"> & {
    text: string;
    loadLines: number;
    dailyMax: number;
    csrf: string;
    /** 真实版：内容存在云端，不在你的电脑上 */
    hosted?: boolean;
  },
): string {
  const principles = [
    COPY.principle1,
    COPY.principle2(input.dailyMax),
    COPY.principle3,
    COPY.principle4,
    input.hosted === true ? COPY.principle5Hosted : COPY.principle5,
  ]
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join("");
  const form = postForm({
    action: "/about",
    csrf: input.csrf,
    fields: { action: "set_markdown" },
    buttons: [{ label: COPY.memorySave, role: "primary" }],
    body: `<textarea name="text" rows="16">${escapeHtml(input.text)}</textarea>`,
  });
  const body = [
    `<h1>${escapeHtml(COPY.aboutTitle)}</h1>`,
    `<h2>${escapeHtml(COPY.memoryTitle)}${hint(COPY.memoryFileHint(input.loadLines))}</h2>`,
    form,
    `<h2>${escapeHtml(COPY.principlesTitle)}</h2>`,
    `<ol>${principles}</ol>`,
    `<p class="muted">${escapeHtml(COPY.version)}</p>`,
  ].join("");
  return renderPage({
    title: COPY.aboutTitle,
    nav: "about",
    body,
    bubble: true,
    dialog: input.dialog,
    toast: input.toast,
    top: input.top,
  });
}
