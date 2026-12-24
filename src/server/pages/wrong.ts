import { escapeHtml } from "../../page/render.js";
import { WRONG_REASONS } from "../../schemas/feedback.js";
import { COPY } from "../copy.js";
import { postForm } from "./parts.js";

const ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 9.5V3h6.2l1.6 5.1c.2.7-.3 1.4-1 1.4H9.2l.5 2.6c.1.8-.4 1.4-1.1 1.4L5 9.5H3V3h2"/></svg>';

export interface WrongInput {
  replyId: string;
  told: boolean;
  /** 回到哪一页，带着正在说的那件事 */
  ret: string;
  csrf: string;
}

/** 最近一条回复下面的「不对」：点开选一个原因才发 */
export function renderWrong(input: WrongInput): string {
  const form = (action: "send" | "undo", label: string, fields: Record<string, string>): string => postForm({
    action: `/feedback/${input.replyId}/${action}`,
    csrf: input.csrf,
    fields: { ...fields, ret: input.ret },
    buttons: [{ label, role: "secondary" }],
  });
  const id = escapeHtml(input.replyId);
  if (input.told) return `<div class="wrong told" data-reply="${id}"><span>${escapeHtml(COPY.wrongTold)}</span>${form("undo", COPY.wrongUndo, {})}</div>`;
  const reasons = WRONG_REASONS.map((reason) => form("send", COPY.wrongReasons[reason], { reason })).join("");
  return `<div class="wrong" data-reply="${id}"><details><summary>${ICON}${escapeHtml(COPY.wrong)}</summary><div class="wrong-row" role="group" aria-label="${escapeHtml(COPY.wrongAsk)}">${reasons}<p>${escapeHtml(COPY.wrongNote)}</p></div></details></div>`;
}
