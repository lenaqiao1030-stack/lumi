import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChat } from "../../src/assistant/chat.js";
import { chatOutputSchema } from "../../src/schemas/chat.js";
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
import { buildChatInput } from "../../src/pa/chat.js";

const NOW = new Date(2026, 11, 12, 8, 0, 0, 0);

function chatInput() {
  return buildChatInput(
    chatBuildData({
      goals: [makeGoal({ id: GOAL_A, title: "找工作" })],
      todos: [makeTodo({ id: "t_abcabcabcabc", title: "写简历", goalId: GOAL_A })],
      messages: [makeMessage({ text: "下周三去面试" })],
    }),
    makeMessage({ text: "下周三去面试" }),
    "j_test00000001",
    testRules(),
    NOW,
  );
}

describe("assistant chat", () => {
  it("AC-2: runChat 请求含规则关键词与任务上下文", async () => {
    const model = new FakeModelClient([
      textResponse(JSON.stringify(validTodoOutput())),
    ]);
    await runChat(chatInput(), baseCallDeps({ model, now: () => NOW }));
    const req = model.requests[0];
    expect(req?.system).toContain("不推荐");
    expect(req?.system).toContain("做不到");
    const user = req?.messages[0]?.content ?? "";
    expect(user).toContain("2026-12-12");
    expect(user).toMatch(/周[一二三四五六日]/);
    expect(user).toContain(GOAL_A);
    expect(user).toContain("t_abcabcabcabc");
    expect(user).toContain("下周三去面试");
  });

  it("AC-3: 合格 JSON 返回 ok,连续两次不合格返回 ok false", async () => {
    const okModel = new FakeModelClient([textResponse(JSON.stringify(validTodoOutput()))]);
    const ok = await runChat(chatInput(), baseCallDeps({ model: okModel, now: () => NOW }));
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.output.intent).toBe("todo");

    const bad = JSON.stringify({ reply: "x", intent: "todo", card: null });
    const failModel = new FakeModelClient([textResponse(bad), textResponse(bad)]);
    const failed = await runChat(
      chatInput(),
      baseCallDeps({ model: failModel, rules: testRules({ repairRetries: 1 }), now: () => NOW }),
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.length).toBeGreaterThan(0);
  });

  it("AC-29: assistant/chat.ts 不读环境变量不写文件", () => {
    const path = join(process.cwd(), "src/assistant/chat.ts");
    const text = readFileSync(path, "utf8");
    expect(text).not.toMatch(/process\.env/);
    expect(text).not.toMatch(/from ["']node:fs["']/);
    expect(text).not.toMatch(/\bwriteFile\b/);
    expect(text).not.toMatch(/\bappendFile\b/);
    expect(typeof chatOutputSchema.safeParse).toBe("function");
    expect(typeof runChat).toBe("function");
  });
});