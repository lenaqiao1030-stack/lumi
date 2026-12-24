import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHAT_CASES_PATH, parseChatCases, scoreChatCase, type ChatCase } from "../../src/eval/index.js";
import { chatOutputSchema, type ChatOutput } from "../../src/schemas/chat.js";
import { draft } from "../helpers/does-harness.js";

const cases = parseChatCases(readFileSync(CHAT_CASES_PATH, "utf8"));

function caseOf(id: string): ChatCase {
  const found = cases.find((item) => item.id === id);
  if (found === undefined) throw new Error(`没有用例 ${id}`);
  return found;
}

/** 照着期望写一份回答：说明期望本身是模型填得出来的 */
function perfect(item: ChatCase): ChatOutput {
  const drafts = (item.expect.todos ?? []).map(({ has, ...rest }) => draft(has, rest));
  const card = item.expect.changes === undefined ? drafts[0] ?? null : { kind: "edit", target: "todo", id: item.todos[0]?.id, changes: item.expect.changes };
  return chatOutputSchema.parse({
    reply: (item.expect.replyHas ?? ["好"]).join(""),
    intent: item.expect.intent,
    card,
    more: drafts.slice(1),
    acts: (item.expect.acts ?? []).map((act) => ({ ...act, name: "那件" })),
  });
}

describe("P-69 对话评测集", () => {
  it("AC-9: 每种说法都有用例，期望都填得出来、照着答就全对", () => {
    const kinds = ["two-", "five-", "seven-", "done-", "stop-", "delete-", "remind-at", "remind-before-", "remind-none", "remind-default-", "repeat-daily", "repeat-weekdays", "repeat-weekends", "repeat-picked-days", "repeat-no-time", "repeat-hourly", "repeat-monthly", "repeat-yearly", "repeat-every-other-day"];
    expect(kinds.filter((kind) => !cases.some((item) => item.id.startsWith(kind)))).toEqual([]);
    for (const item of cases) expect([item.id, scoreChatCase(item, perfect(item))]).toEqual([item.id, []]);
  });

  it("AC-9: 几件并成一件、没填动作、提醒填错、编了钟点，都会判错", () => {
    const merged = chatOutputSchema.parse({ reply: "确认后我就记下。", intent: "todo", card: draft("看展，和朋友喝咖啡", { date: "2026-12-12", time: "15:00" }) });
    expect(scoreChatCase(caseOf("two-things"), merged)[0]).toBe("应该有 2 件待办，实际 1 件");
    const silent = chatOutputSchema.parse({ reply: "好。", intent: "answer", card: null });
    expect(scoreChatCase(caseOf("done-one"), silent)).toHaveLength(2);
    const early = chatOutputSchema.parse({ reply: "确认后我就记下。", intent: "todo", card: draft("取蛋糕", { date: "2026-12-13", time: "10:00", remind: "hour_before" }) });
    expect(scoreChatCase(caseOf("remind-at"), early).join()).toContain("remind 应该是");
    const invented = chatOutputSchema.parse({ reply: "确认后我就记下。", intent: "todo", card: draft("背单词", { time: "21:00", repeat: { days: [1, 2, 3, 4, 5, 6, 7], everyMinutes: null, to: null } }) });
    expect(scoreChatCase(caseOf("repeat-no-time"), invented).join()).toContain("time 应该是 null");
  });
});
