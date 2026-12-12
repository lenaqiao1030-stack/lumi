import { describe, expect, it } from "vitest";
import { chatOutputSchema } from "../../src/schemas/chat.js";

function goalCard() {
  return {
    kind: "goal" as const,
    title: "拿到 offer",
    deadline: "2026-12-31",
    context: [{ label: "城市", text: "上海" }],
    withGoalWatch: null,
  };
}

function todoCard() {
  return {
    kind: "todo" as const,
    title: "去面试",
    date: "2026-12-17",
    time: "10:00",
    remind: "none" as const,
    goalId: null,
    watchQuery: null,
  };
}

describe("chat output schema", () => {
  it("AC-1: intent 与卡片种类匹配且 reply 在限制内时通过校验", () => {
    expect(
      chatOutputSchema.safeParse({ reply: "请确认目标。", intent: "goal", card: goalCard() }).success,
    ).toBe(true);
    expect(
      chatOutputSchema.safeParse({ reply: "请确认待办。", intent: "todo", card: todoCard() }).success,
    ).toBe(true);
    expect(chatOutputSchema.safeParse({ reply: "好的。", intent: "answer", card: null }).success).toBe(true);
    expect(chatOutputSchema.safeParse({ reply: "做不到。", intent: "refuse", card: null }).success).toBe(true);
  });

  it("AC-1: intent 与卡片不配或 reply 超长时不通过校验", () => {
    expect(chatOutputSchema.safeParse({ reply: "好", intent: "todo", card: null }).success).toBe(false);
    expect(chatOutputSchema.safeParse({ reply: "好", intent: "answer", card: todoCard() }).success).toBe(false);
    expect(chatOutputSchema.safeParse({ reply: "好", intent: "goal", card: todoCard() }).success).toBe(false);
    const longReply = "长".repeat(301);
    expect(chatOutputSchema.safeParse({ reply: longReply, intent: "answer", card: null }).success).toBe(false);
  });
});