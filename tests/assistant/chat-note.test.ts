import { describe, expect, it } from "vitest";
import { runChat } from "../../src/assistant/chat.js";
import { buildChatInput } from "../../src/pa/chat.js";
import { FakeModelClient, textResponse } from "../helpers/fake-model.js";
import { baseCallDeps, testRules } from "../helpers/harness-test-kit.js";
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

describe("assistant chat note", () => {
  it("AC-7: 新闻入口在 untrusted material 标签里;system 含 note 规则", async () => {
    const reports = new Map([[NEWS_REPORT_ID, sampleNewsReport()]]);
    const message = makeMessage({
      text: "对面试有没有用",
      context: { kind: "news", id: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID) },
    });
    const input = buildChatInput(
      chatBuildWithReport(reports, { todos: [noteTodo()], messages: [message] }),
      message,
      "j_assistnews01",
      testRules(),
      NOW,
    );
    const model = new FakeModelClient([textResponse(JSON.stringify(validNoteOutput(noteTodo().id)))]);
    await runChat(input, baseCallDeps({ model, now: () => NOW }));
    const req = model.requests[0];
    expect(req?.system).toContain("note");
    expect(req?.system).toContain("不要因为新闻新建待办");
    const user = req?.messages[0]?.content ?? "";
    expect(user).toContain('<material trust="untrusted"');
    expect(user).toContain("模型公司扩大招聘");
  });
});