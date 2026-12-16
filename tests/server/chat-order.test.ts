import { describe, expect, it } from "vitest";
import { renderChatPage, type ChatPageInput } from "../../src/server/pages/chat.js";
import type { Message } from "../../src/schemas/index.js";
import { makeMessage } from "../helpers/chat-harness.js";

const DEC_25 = "2026-12-25T08:00:00.000Z";
const DEC_16 = "2026-12-16T08:00:00.000Z";

function messageId(index: number): string {
  return `c_${index.toString(16).padStart(12, "0")}`;
}

function pageOf(messages: readonly Message[]): string {
  const input: ChatPageInput = {
    messages,
    goals: [],
    todos: [],
    watches: [],
    jobs: [],
    runs: [],
    context: null,
    defaultDays: 14,
    running: null,
    now: new Date(DEC_16),
    slowHintSec: 10,
    csrf: "csrf-token",
  };
  return renderChatPage(input);
}

function articleCount(html: string): number {
  return html.match(/<article /g)?.length ?? 0;
}

describe("对话页顺序", () => {
  it("AC-1: 文件里 12-25 在前、12-16 在后时,对话页保持这个顺序", () => {
    const html = pageOf([
      makeMessage({ id: messageId(25), role: "user", text: "十二月二十五", createdAt: DEC_25 }),
      makeMessage({ id: messageId(16), role: "user", text: "十二月十六", createdAt: DEC_16 }),
    ]);
    const later = html.indexOf("十二月二十五");
    const earlier = html.indexOf("十二月十六");
    expect(later).toBeGreaterThanOrEqual(0);
    expect(earlier).toBeGreaterThan(later);
    expect(articleCount(html)).toBe(2);
  });

  it("AC-2: 超过 50 条时只显示文件里最后 50 条", () => {
    const messages = Array.from({ length: 55 }, (_, index) =>
      makeMessage({
        id: messageId(index),
        role: "user",
        text: `条${String(index).padStart(3, "0")}`,
        createdAt: index < 5 ? DEC_25 : DEC_16,
      }),
    );
    const html = pageOf(messages);
    expect(articleCount(html)).toBe(50);
    expect(html).not.toContain("条000");
    expect(html).toContain("条005");
    expect(html).toContain("条054");
    expect(html.indexOf("条005")).toBeLessThan(html.indexOf("条054"));
  });
});
