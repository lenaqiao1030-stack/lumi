import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { enqueue, markDone, markFailed, nextPending, pendingCount } from "../../src/pa/index.js";
import type { Event, EventsFile } from "../../src/schemas/index.js";

const NOW = new Date(2026, 11, 10, 8, 0, 0);
const LATER = new Date(2026, 11, 10, 9, 0, 0);

function emptyFile(): EventsFile {
  return { version: 1, items: [] };
}

function textInput(dedupeKey?: string) {
  return {
    userId: "u1",
    type: "chat_send" as const,
    payload: { text: "记得买牛奶", context: null },
    ...(dedupeKey === undefined ? {} : { dedupeKey }),
  };
}

function pending(id: string, createdAt: Date, status: Event["status"] = "pending"): Event {
  return {
    id,
    userId: "u1",
    dedupeKey: null,
    status,
    createdAt: createdAt.toISOString(),
    processedAt: null,
    type: "generate_briefing",
    payload: {},
  };
}

describe("inbox", () => {
  it("AC-10: 相同 dedupeKey 不重复入队;failed 后允许再建;payload 不合法时文件不变", () => {
    const first = enqueue(emptyFile(), textInput("k1"), NOW, () => 0);
    expect(first.created).toBe(true);
    expect(first.file.items).toHaveLength(1);
    const second = enqueue(first.file, textInput("k1"), LATER, () => 0);
    expect(second.created).toBe(false);
    expect(second.file.items).toHaveLength(1);
    expect(second.event.id).toBe(first.event.id);
    expect(second.file).toBe(first.file);

    const done = markDone(first.file, first.event.id, NOW);
    const afterDone = enqueue(done, textInput("k1"), LATER, () => 0);
    expect(afterDone.created).toBe(false);
    expect(afterDone.file.items).toHaveLength(1);

    const failed = markFailed(first.file, first.event.id, NOW, "失败");
    const again = enqueue(failed, textInput("k1"), LATER, () => 0);
    expect(again.created).toBe(true);
    expect(again.file.items).toHaveLength(2);
    const third = enqueue(again.file, textInput("k1"), LATER, () => 0);
    expect(third.created).toBe(false);
    expect(third.event.id).toBe(again.event.id);

    const otherUser = enqueue(first.file, { ...textInput("k1"), userId: "u2" }, LATER, () => 0);
    expect(otherUser.created).toBe(true);
    expect(otherUser.file.items).toHaveLength(2);
    expect(otherUser.event).not.toBe(first.event);
    expect(otherUser.event.userId).toBe("u2");
    expect(otherUser.file.items[0]).toBe(first.event);
    expect(otherUser.event.payload).toEqual({ text: "记得买牛奶", context: null });

    const withoutKey = enqueue(emptyFile(), { userId: "u1", type: "generate_briefing", payload: {} }, NOW, () => 0);
    const another = enqueue(withoutKey.file, { userId: "u1", type: "generate_briefing", payload: {} }, LATER, () => 0);
    expect(another.created).toBe(true);
    expect(another.file.items).toHaveLength(2);

    const snapshot = structuredClone(first.file);
    expect(() =>
      enqueue(first.file, { userId: "u1", type: "chat_send", payload: { text: "", context: null } }, NOW),
    ).toThrow(ZodError);
    expect(first.file).toEqual(snapshot);
    expect(() =>
      enqueue(first.file, { userId: "u1", type: "notice_dismiss", payload: { text: "不匹配", context: null } }, NOW),
    ).toThrow(ZodError);
    expect(first.file.items).toHaveLength(1);
  });

  it("AC-11: nextPending 先按 createdAt 再按 id;markDone 与 markFailed 只作用于 pending,error 截断到 500 字", () => {
    const early = new Date(2026, 11, 10, 7, 0, 0);
    const same = new Date(2026, 11, 10, 9, 0, 0);
    const file: EventsFile = {
      version: 1,
      items: [
        pending("e_bbbbbbbbbbbb", same),
        pending("e_aaaaaaaaaaaa", same),
        pending("e_cccccccccccc", early, "done"),
        pending("e_dddddddddddd", new Date(early.getTime() - 60_000)),
      ],
    };
    expect(pendingCount(file)).toBe(3);
    expect(nextPending(file)?.id).toBe("e_dddddddddddd");

    const marked = markDone(file, "e_dddddddddddd", same);
    expect(marked).not.toBe(file);
    expect(file.items[0]?.status).toBe("pending");
    expect(marked.items.find((item) => item.id === "e_dddddddddddd")).toMatchObject({
      status: "done",
      processedAt: same.toISOString(),
    });
    expect(nextPending(marked)?.id).toBe("e_aaaaaaaaaaaa");
    expect(pendingCount(marked)).toBe(2);

    const errorText = `错${"👍".repeat(500)}`;
    expect(Array.from(errorText).length).toBe(501);
    const failed = markFailed(marked, "e_aaaaaaaaaaaa", same, errorText);
    const failedEvent = failed.items.find((item) => item.id === "e_aaaaaaaaaaaa");
    expect(failedEvent?.status).toBe("failed");
    expect(failedEvent?.error).toBe(`错${"👍".repeat(499)}`);
    expect(Array.from(failedEvent?.error ?? "").length).toBe(500);
    expect(nextPending(failed)?.id).toBe("e_bbbbbbbbbbbb");

    const exact = "字".repeat(500);
    expect(markFailed(marked, "e_bbbbbbbbbbbb", same, exact).items.find((item) => item.id === "e_bbbbbbbbbbbb")?.error).toBe(
      exact,
    );

    const snapshot = structuredClone(failed);
    expect(() => markDone(failed, "e_aaaaaaaaaaaa", same)).toThrow(/不是 pending/);
    expect(() => markFailed(failed, "e_cccccccccccc", same, "x")).toThrow(/不是 pending/);
    expect(() => markDone(failed, "e_missing00000", same)).toThrow(/不存在/);
    expect(failed).toEqual(snapshot);
  });
});
