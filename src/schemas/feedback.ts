import { z } from "zod";

/** 「不对」的四种原因 */
export const WRONG_REASONS = ["misheard", "misremembered", "undone", "other"] as const;
export const wrongReasonSchema = z.enum(WRONG_REASONS);
export type WrongReason = z.infer<typeof wrongReasonSchema>;

export const SAID_MAX = 500;
export const ANSWERED_MAX = 1_000;
/** 各访客留最近这么多条标记 */
export const FEEDBACK_KEPT = 200;

/** 存在访客自己的数据里，只记哪条回复点过；说过的话在 reply_feedback 表里 */
export const feedbackFileSchema = z.strictObject({
  version: z.literal(1),
  items: z.array(z.strictObject({ messageId: z.string(), reason: wrongReasonSchema, createdAt: z.string() })),
});
export type FeedbackFile = z.infer<typeof feedbackFileSchema>;

export const NO_FEEDBACK: FeedbackFile = { version: 1, items: [] };
