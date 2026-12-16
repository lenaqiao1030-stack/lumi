import { describe, expect, it } from "vitest";
import { buildChatInput } from "../../src/pa/chat.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { chatOutputSchema } from "../../src/schemas/chat.js";
import { makeMessage } from "../helpers/chat-harness.js";
import {
  NEWS_CARD_ID,
  NEWS_REPORT_ID,
  chatBuildWithReport,
  newsMessageContextId,
  noteTodo,
  sampleNewsReport,
  validNoteOutput,
} from "../helpers/news-note-harness.js";

const NOW = new Date(2026, 11, 16, 9, 0, 0, 0);

describe("P-25 chat schema and input", () => {
  it("AC-2: chatOutputSchema 接受 intent=note 配 note 卡", () => {
    const output = validNoteOutput("t_notenote0001");
    expect(chatOutputSchema.safeParse(output).success).toBe(true);
  });

  it("AC-2: intent 与 note 卡不配对时不合格", () => {
    const note = validNoteOutput("t_notenote0001");
    expect(chatOutputSchema.safeParse({ ...note, intent: "answer", card: note.card }).success).toBe(false);
    expect(chatOutputSchema.safeParse({ ...note, intent: "note", card: null }).success).toBe(false);
    expect(
      chatOutputSchema.safeParse({
        ...note,
        intent: "note",
        card: { kind: "todo", title: "x", date: null, time: null, remind: "none", goalId: null, watchQuery: null },
      }).success,
    ).toBe(false);
  });

  it("AC-2: note 卡 text 超过 60 字不合格", () => {
    const output = validNoteOutput("t_notenote0001", "字".repeat(61));
    expect(chatOutputSchema.safeParse(output).success).toBe(false);
    expect(chatOutputSchema.safeParse(validNoteOutput("t_notenote0001", "字".repeat(60))).success).toBe(true);
  });

  it("AC-6: buildChatInput 对新闻上下文生成规定 entry", () => {
    const reports = new Map([[NEWS_REPORT_ID, sampleNewsReport()]]);
    const message = makeMessage({
      text: "对我面试有没有用",
      context: { kind: "news", id: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID) },
    });
    const input = buildChatInput(
      chatBuildWithReport(reports, { todos: [noteTodo()], messages: [message] }),
      message,
      "j_newschat0001",
      DEFAULT_RULES,
      NOW,
    );
    const entry = (input as { entry?: { label: string; text: string; untrusted: boolean } | null }).entry;
    expect(entry).not.toBeNull();
    expect(entry?.label).toBe("新闻");
    expect(entry?.untrusted).toBe(true);
    expect(entry?.text).toContain("模型公司扩大招聘");
    expect(entry?.text).not.toContain("[s1]");
    expect(entry?.text.length).toBeLessThanOrEqual(400 + "模型公司扩大招聘：".length);
  });

  it("AC-6: 待办、目标、追踪 entry 的 untrusted=false", () => {
    const reports = new Map([[NEWS_REPORT_ID, sampleNewsReport()]]);
    const todo = noteTodo();
    const message = makeMessage({
      text: "改一下",
      context: { kind: "todo", id: todo.id },
    });
    const input = buildChatInput(
      chatBuildWithReport(reports, { todos: [todo], messages: [message] }),
      message,
      "j_newschat0002",
      DEFAULT_RULES,
      NOW,
    );
    const entry = (input as { entry?: { label: string; text: string; untrusted: boolean } | null }).entry;
    expect(entry?.label).toBe("待办");
    expect(entry?.untrusted).toBe(false);
  });
});