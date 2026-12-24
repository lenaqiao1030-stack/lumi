import { escapeHtml } from "../../page/render.js";
import { COPY, sentToModels } from "../copy.js";
import { renderPage, type PageInput } from "./layout.js";
import { hint, postForm } from "./parts.js";

/** 记忆不多时框也不大；太长就在框里滚动。一行大约放得下 30 个字 */
function memoryRows(text: string): number {
  const lines = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(Array.from(line).length / 30)), 0);
  return Math.min(16, Math.max(6, lines));
}

export function renderAboutPage(
  input: Pick<PageInput, "dialog" | "toast" | "top"> & {
    text: string;
    loadLines: number;
    csrf: string;
    /** 真实版：内容存在云端，不在你的电脑上 */
    hosted?: boolean;
    /** 真实版：你说的话会发给哪几家的模型 */
    modelNames?: readonly string[];
  },
): string {
  const principles = [
    COPY.principle1,
    COPY.principle2,
    COPY.principle3,
    COPY.principle4,
    input.hosted === true ? COPY.principleRemindHosted : COPY.principleRemind,
    input.hosted === true ? COPY.principle5Hosted : COPY.principle5,
    ...(input.hosted === true ? [sentToModels(input.modelNames ?? [])] : []),
    ...(input.hosted === true ? [COPY.principleNumbers, COPY.principleWrong] : []),
  ]
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join("");
  const form = postForm({
    action: "/about",
    csrf: input.csrf,
    fields: { action: "set_markdown" },
    buttons: [{ label: COPY.memorySave, role: "primary" }],
    body: `<textarea name="text" rows="${String(memoryRows(input.text))}">${escapeHtml(input.text)}</textarea>`,
  });
  const body = [
    `<h1>${escapeHtml(COPY.aboutTitle)}</h1>`,
    `<h2>${escapeHtml(COPY.memoryTitle)}${hint(COPY.memoryFileHint(input.loadLines))}</h2>`,
    form,
    ...(input.hosted === true ? [
      `<h2>${escapeHtml(COPY.recoveryTitle)}</h2>`,
      `<p>${escapeHtml(COPY.recoveryText)}</p>`,
      // 恢复码只在真实版里有，由它自己的入口处理（cloud/http.ts）
      postForm({ action: "/recovery-code", csrf: input.csrf, fields: {}, buttons: [{ label: COPY.recoveryNew, role: "secondary" }] }),
    ] : []),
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
