import { randomBytes } from "node:crypto";
import { escapeHtml } from "../../page/render.js";
import { COPY } from "../copy.js";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

const BUTTON_CLASS = {
  primary: "btn-primary",
  secondary: "btn-secondary",
  danger: "btn-danger",
  menu: "menu-item",
  "menu-danger": "menu-item-danger",
} as const;

export type ButtonRole = keyof typeof BUTTON_CLASS;

export interface FormButton {
  label: string;
  role: ButtonRole;
  ariaLabel?: string;
  pressed?: boolean;
}

function newNonce(): string {
  const bytes = randomBytes(12);
  let out = "";
  for (let index = 0; index < 12; index += 1) {
    out += ALPHABET[(bytes[index] ?? 0) % ALPHABET.length];
  }
  return out;
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
}

export function hint(text: string): string {
  return `<details class="hint"><summary aria-label="${escapeHtml(COPY.hintLabel)}">?</summary><p>${escapeHtml(text)}</p></details>`;
}

export function dialog(input: {
  id: string;
  title: string;
  body: string;
  actions: string;
  closeHref: string;
  closeLabel?: string;
}): string {
  const titleId = escapeHtml(input.id) + "-title";
  const href = escapeHtml(input.closeHref);
  return [
    `<a class="backdrop" href="${href}"></a>`,
    `<div role="dialog" aria-modal="true" aria-labelledby="${titleId}">`,
    `<h2 id="${titleId}">${escapeHtml(input.title)}</h2>`,
    input.body,
    input.actions,
    `<a href="${href}">${escapeHtml(input.closeLabel ?? COPY.cancel)}</a>`,
    "</div>",
  ].join("");
}

export function renderAskBar(input: { goalId: string; csrf: string; skipHref: string }): string {
  const form = postForm({
    action: "/chat",
    csrf: input.csrf,
    fields: { ctx: "goal:" + input.goalId },
    buttons: [{ label: COPY.chatSend, role: "primary" }],
    body: `<input name="text" maxlength="500" required>`,
  });
  const skip = `<a href="${escapeHtml(input.skipHref)}">${escapeHtml(COPY.askSkip)}</a>`;
  return `<div class="ask"><p>${escapeHtml(COPY.askHow)}</p>${form}${skip}</div>`;
}

export function toast(input: { text: string; undoId: string; seconds: number; form: string }): string {
  const seconds = Number.isInteger(input.seconds) && input.seconds > 0 ? input.seconds : 0;
  return `<div class="toast" data-undo="${escapeHtml(input.undoId)}" style="animation-delay: ${seconds}s"><p>${escapeHtml(input.text)}</p>${input.form}</div>`;
}

/** 只说一句，没有按钮 */
export function noteToast(text: string, seconds: number): string {
  return `<div class="toast" role="status" style="animation-delay: ${seconds}s"><p>${escapeHtml(text)}</p></div>`;
}

export function postForm(input: {
  action: string;
  csrf: string;
  fields: Record<string, string>;
  buttons: readonly FormButton[];
  body?: string;
}): string {
  const buttons = [...input.buttons].sort((left, right) => {
    if (left.role === "primary" && right.role !== "primary") return -1;
    if (right.role === "primary" && left.role !== "primary") return 1;
    return 0;
  });
  const fields = [
    hidden("csrf", input.csrf),
    hidden("nonce", newNonce()),
    ...Object.entries(input.fields).map(([name, value]) => hidden(name, value)),
  ];
  const controls = buttons
    .map((button) => {
      const aria = button.ariaLabel === undefined ? "" : ` aria-label="${escapeHtml(button.ariaLabel)}"`;
      const pressed = button.pressed === true ? ' aria-pressed="true"' : "";
      return `<button class="${BUTTON_CLASS[button.role]}" type="submit"${aria}${pressed}>${escapeHtml(button.label)}</button>`;
    })
    .join("");
  return `<form method="post" action="${escapeHtml(input.action)}">${fields.join("")}${input.body ?? ""}${controls}</form>`;
}
