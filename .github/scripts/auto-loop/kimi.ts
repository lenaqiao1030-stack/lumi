// Kimi 审查评论的纯逻辑:标记、阻塞数量、失败评论。不访问网络。

import { redactSecrets } from "./logic.ts";

export type KimiBlockers = number | "unknown";
export type KimiReviewStatus = "ok" | "failed";

const OLD_MARKER = "<!-- kimi-review -->";
const NEW_MARKER =
  /<!-- kimi-review sha=[0-9a-f]{40} status=(?:ok|failed) blockers=(?:\d+|unknown) -->/;

export function normalizeSha(sha: string): string | null {
  if (!/^[0-9a-fA-F]{40}$/.test(sha)) return null;
  return sha.toLowerCase();
}

/** 失败评论的 blockers 固定为 unknown。 */
export function kimiMarker(sha: string, status: KimiReviewStatus, blockers: KimiBlockers): string {
  const shown = status === "failed" || blockers === "unknown" ? "unknown" : String(blockers);
  return `<!-- kimi-review sha=${sha} status=${status} blockers=${shown} -->`;
}

/**
 * 回复里恰好一行 `KIMI_BLOCKERS: <非负整数>`,且这一行是去掉末尾单个换行后的最后一行。
 * 缺失、重复、不在最后一行或格式不符,都是 unknown。
 */
export function parseKimiBlockers(review: string): KimiBlockers {
  const normalized = review.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const body = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  if (body === "") return "unknown";
  const lines = body.split("\n");
  let seen = 0;
  for (const line of lines) {
    if (line.includes("KIMI_BLOCKERS:")) seen += 1;
  }
  if (seen !== 1) return "unknown";
  const last = lines[lines.length - 1] ?? "";
  const match = /^KIMI_BLOCKERS: ([0-9]+)$/.exec(last);
  const digits = match?.[1];
  if (digits === undefined) return "unknown";
  if (digits.length > 1 && digits.startsWith("0")) return "unknown";
  const value = Number(digits);
  if (!Number.isSafeInteger(value) || value < 0) return "unknown";
  return value;
}

export function isKimiReviewComment(body: string): boolean {
  return body.includes(OLD_MARKER) || NEW_MARKER.test(body);
}

export function findExistingKimiComment<T extends { userLogin: string | null; body: string }>(
  comments: readonly T[],
): T | null {
  for (const comment of comments) {
    if (comment.userLogin !== "github-actions[bot]") continue;
    if (isKimiReviewComment(comment.body)) return comment;
  }
  return null;
}

export function publicFailureReason(reason: string, secrets: readonly string[]): string {
  const redacted = redactSecrets(reason, secrets).replace(/\s+/g, " ").replaceAll("-->", "").trim();
  return redacted === "" ? "未知错误" : redacted;
}

export type KimiFailureOutcome = {
  comment: string | null;
  publicReason: string;
  exitCode: 0;
};

/** 失败也只评论,不把 CI 置红。还没有合法 head SHA 时发不出带 SHA 的评论。 */
export function kimiFailureOutcome(
  sha: string | null,
  reason: string,
  secrets: readonly string[],
): KimiFailureOutcome {
  const publicReason = publicFailureReason(reason, secrets);
  const normalized = sha === null ? null : normalizeSha(sha);
  if (normalized === null) return { comment: null, publicReason, exitCode: 0 };
  return {
    comment: `${kimiMarker(normalized, "failed", "unknown")}\nKimi 审查失败:${publicReason}`,
    publicReason,
    exitCode: 0,
  };
}
