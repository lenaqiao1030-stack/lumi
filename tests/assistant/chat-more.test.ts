import { describe, expect, it } from "vitest";
import { runChat } from "../../src/assistant/chat.js";
import { buildChatInput } from "../../src/pa/chat.js";
import { FakeModelClient, textResponse } from "../helpers/fake-model.js";
import { baseCallDeps, testRules } from "../helpers/harness-test-kit.js";
import {
  GOAL_A,
  chatBuildData,
  makeGoal,
  makeMessage,
  makeTodo,
  validTodoOutput,
} from "../helpers/chat-harness.js";

const NOW = new Date(2026, 11, 12, 8, 0, 0, 0);

describe("assistant chat more", () => {
  it("AC-2: system 含新规则关键词;有入口对象时 user 含编号与标题", async () => {
    const goal = makeGoal({ id: GOAL_A, title: "找工作" });
    const todo = makeTodo({ id: "t_abcabcabcabc", title: "写简历", goalId: GOAL_A });
    const message = makeMessage({
      text: "把这个改到周四",
      context: { kind: "todo", id: todo.id },
    });
    const input = buildChatInput(chatBuildData({ goals: [goal], todos: [todo], messages: [message] }), message, "j_test00000001", testRules(), NOW);
    const model = new FakeModelClient([textResponse(JSON.stringify({ ...validTodoOutput(), autoWatch: null }))]);
    await runChat(input, baseCallDeps({ model, now: () => NOW }));
    const req = model.requests[0];
    expect(req?.system).toContain("追踪卡");
    expect(req?.system).toContain("修改确认卡");
    expect(req?.system).toContain("进展确认卡");
    expect(req?.system).toContain("autoWatch");
    const user = req?.messages[0]?.content ?? "";
    expect(user).toContain(todo.id);
    expect(user).toContain(todo.title);
  });
});