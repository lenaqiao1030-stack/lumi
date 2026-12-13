// 企业微信通知。未配置 webhook 时不发请求。失败只返回告警文字,不抛出。

import type { LastNotified, NotifyEvent } from "./logic.ts";

export const WECOM_TIMEOUT_MS = 10_000;

const EVENT_LABEL: Record<NotifyEvent, string> = {
  needs_human: "需要你决定",
  ready_to_merge: "可以合并",
  auto_merged: "已自动合并",
  stalled: "卡住",
  accepted: "已验收合并",
};

const CODE_REASON_PREFIXES = [
  "Claude 输出无法解析",
  "3 轮仍未通过",
  "改动超出 spec",
  "轮数无效",
  "没有可发送的修改意见",
  "跟踪状态没有",
  "缺少 CURSOR_API_KEY",
  "Cursor ",
  "回传修改意见失败",
  "main 上找不到",
  "可以合并。",
  "已自动合并",
  "自动合并",
  "跟踪",
  "第一部分已合并",
  "找不到跟踪",
  "查询 Cursor",
  "Cursor 派活失败",
];

export function sameNotification(last: LastNotified | null | undefined, event: NotifyEvent, sha: string): boolean {
  return last != null && last.event === event && last.sha === sha;
}

/** 模型写的 human_question 不进通知,只留代码生成的一句原因。 */
export function notificationReason(action: string, reason: string): string {
  if (action === "auto_merge") return "已自动合并";
  const line = oneLine(reason);
  if (CODE_REASON_PREFIXES.some((prefix) => line.startsWith(prefix))) return line;
  return "需要你决定,请查看对应评论";
}

export function wecomContent(input: {
  event: NotifyEvent;
  spec: string;
  prTitle: string | null;
  link: string;
  linkKind: "pr" | "issue";
  reason: string;
}): string {
  const subject =
    input.linkKind === "pr" ? `PR:${input.prTitle ?? ""}\n${input.link}` : `跟踪 Issue:${input.link}`;
  return [`事件:${EVENT_LABEL[input.event]}`, `spec:${input.spec}`, subject, `原因:${oneLine(input.reason)}`].join("\n");
}

export type WecomDelivery =
  | { kind: "skip" }
  | { kind: "sent"; last: LastNotified }
  | { kind: "warn"; detail: string };

export async function deliverWecom(input: {
  fetch: typeof fetch;
  webhook: string | undefined;
  last: LastNotified | null | undefined;
  event: NotifyEvent;
  sha: string;
  content: string;
}): Promise<WecomDelivery> {
  const webhook = input.webhook?.trim() ?? "";
  if (webhook === "") return { kind: "skip" };
  if (sameNotification(input.last, input.event, input.sha)) return { kind: "skip" };
  const posted = await postWecom(input.fetch, webhook, input.content);
  if (!posted.ok) return { kind: "warn", detail: posted.detail };
  return { kind: "sent", last: { event: input.event, sha: input.sha } };
}

async function postWecom(
  fetchImpl: typeof fetch,
  webhook: string,
  content: string,
): Promise<{ ok: true } | { ok: false; detail: string }> {
  try {
    const response = await fetchImpl(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msgtype: "markdown", markdown: { content } }),
      signal: AbortSignal.timeout(WECOM_TIMEOUT_MS),
    });
    const text = await response.text();
    let body: unknown = null;
    if (text !== "") {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        body = null;
      }
    }
    if (!wecomAccepted(response.status, body)) {
      const code = isRecord(body) && typeof body.errcode === "number" ? body.errcode : response.status;
      return { ok: false, detail: `企业微信通知失败,状态码 ${code}` };
    }
    return { ok: true };
  } catch {
    return { ok: false, detail: "企业微信通知失败,网络错误" };
  }
}

function wecomAccepted(status: number, body: unknown): boolean {
  if (status < 200 || status >= 300) return false;
  return isRecord(body) && body.errcode === 0;
}

function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const chars = [...line];
  if (chars.length <= 180) return line;
  return `${chars.slice(0, 180).join("")}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
