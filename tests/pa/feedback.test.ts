import { describe, expect, it } from "vitest";
import { feedbackFor } from "../../src/pa/feedback.js";
import { makeMessage } from "../helpers/chat-harness.js";

const JOB = "j_000000000001";
describe("P-75 「不对」发出去的内容", () => {
  it("AC-9: 最多 500 字和 1,000 字；别的对话一句都不带", () => {
    const messages = [
      makeMessage({ id: "c_000000000001", role: "user", text: "上一句", jobId: "j_000000000009" }),
      makeMessage({ id: "c_000000000002", role: "user", text: "猫".repeat(500), jobId: JOB }),
      ...["3", "4", "5"].map((n) => makeMessage({ id: `c_00000000000${n}`, role: "lumi", text: "狗".repeat(480), jobId: JOB })),
    ];
    const found = feedbackFor(messages, "c_000000000005", "other");
    expect([Array.from(found?.said ?? "").length, Array.from(found?.answered ?? "").length]).toEqual([500, 1000]);
    expect(JSON.stringify(found)).not.toContain("上一句");
  });

  it("AC-9: 卡片上写的也带上；不是 Lumi 的回复、不是答你的不收", () => {
    const card = { kind: "todo", status: "pending" as const, data: { title: "看牙", date: "2026-12-26", time: "15:00" }, resultIds: [] };
    const messages = [
      makeMessage({ id: "c_000000000001", role: "user", text: "周日看牙", jobId: JOB }),
      makeMessage({ id: "c_000000000002", role: "lumi", text: "看看对不对", card, jobId: JOB }),
      makeMessage({ id: "c_000000000003", role: "lumi", text: "在这儿", jobId: null }),
    ];
    expect(feedbackFor(messages, "c_000000000002", "misheard")?.answered).toBe("看看对不对\n[todo] 看牙 2026-12-26 15:00");
    expect(feedbackFor(messages, "c_000000000001", "misheard")).toBeNull();
    expect(feedbackFor(messages, "c_000000000003", "misheard")).toBeNull();
  });
});
