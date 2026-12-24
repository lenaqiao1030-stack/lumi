import type { Message } from "../schemas/index.js";
import { ANSWERED_MAX, FEEDBACK_KEPT, NO_FEEDBACK, SAID_MAX, feedbackFileSchema, type FeedbackFile, type WrongReason } from "../schemas/feedback.js";
import type { Store } from "../store/index.js";

/** 用户点「不对」：发给开发者的只有这一句、这条回答和原因 */
export interface ReplyFeedback {
  replyId: string;
  reason: WrongReason;
  said: string;
  answered: string;
}

/** 真实版传入：收下和撤回。没存进去就抛错 */
export interface FeedbackBox {
  save(feedback: ReplyFeedback): Promise<void>;
  remove(replyId: string): Promise<void>;
}

const cut = (text: string, max: number): string => Array.from(text).slice(0, max).join("");

const CARD_FIELDS = ["title", "query", "date", "time", "deadline", "until", "remind"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldsOf(data: Record<string, unknown>): string {
  return CARD_FIELDS.flatMap((name) => (typeof data[name] === "string" ? [data[name]] : [])).join(" ");
}

/** 卡片上写了什么，一行：听错的多半在这里 */
function cardLine(message: Message): string {
  const data = message.card?.data;
  if (message.card === null || !isRecord(data)) return "";
  const parts = [fieldsOf(data)];
  if (isRecord(data.changes)) parts.push(fieldsOf(data.changes));
  if (Array.isArray(data.items)) parts.push(...data.items.map((item) => (isRecord(item) ? fieldsOf(item) : "")));
  const text = parts.filter((part) => part !== "").join("；");
  return text === "" ? "" : `[${message.card.kind}] ${text}`;
}

/** 这条回复能不能收：要是 Lumi 答的，而且找得到你说的那一句 */
export function feedbackFor(messages: readonly Message[], replyId: string, reason: WrongReason): ReplyFeedback | null {
  const reply = messages.find((message) => message.id === replyId && message.role === "lumi");
  if (reply === undefined || reply.jobId === null) return null;
  const turn = messages.filter((message) => message.jobId === reply.jobId);
  const said = turn.find((message) => message.role === "user");
  if (said === undefined) return null;
  const answered = turn.filter((message) => message.role === "lumi").flatMap((message) => [message.text, cardLine(message)]).filter((line) => line !== "").join("\n");
  return { replyId, reason, said: cut(said.text, SAID_MAX), answered: cut(answered, ANSWERED_MAX) };
}

const read = (store: Store): FeedbackFile => store.read("feedback", feedbackFileSchema, NO_FEEDBACK);

export const wasTold = (store: Store, replyId: string): boolean => read(store).items.some((item) => item.messageId === replyId);

/** 只记哪条点过，不记说了什么 */
export function markTold(store: Store, replyId: string, reason: WrongReason, now: Date): void {
  if (wasTold(store, replyId)) return;
  const items = [...read(store).items, { messageId: replyId, reason, createdAt: now.toISOString() }].slice(-FEEDBACK_KEPT);
  store.write("feedback", feedbackFileSchema, { version: 1, items });
}

export function unmarkTold(store: Store, replyId: string): void {
  if (!wasTold(store, replyId)) return;
  store.write("feedback", feedbackFileSchema, { version: 1, items: read(store).items.filter((item) => item.messageId !== replyId) });
}
