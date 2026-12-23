import { describe, expect, it } from "vitest";
import { runChat } from "../../src/assistant/chat.js";
import { CHECK_ROLE, runCheck } from "../../src/assistant/check.js";
import { buildChatInput } from "../../src/pa/chat.js";
import { chatBuildData, makeMessage, validTodoOutput } from "../helpers/chat-harness.js";
import { FakeModelClient, textResponse } from "../helpers/fake-model.js";
import { FIXED_TODAY, baseCallDeps, baseResearchDeps, fetchTool, testRules, textStep } from "../helpers/harness-test-kit.js";

const NOW = new Date(2026, 11, 12, 8);

/** 只能看住提示词里有这几条规则；模型照不照做，要上线后用真模型试 */
async function chatSystem(): Promise<string> {
  const model = new FakeModelClient([textResponse(JSON.stringify(validTodoOutput()))]);
  const message = makeMessage({ text: "周六去看展" });
  await runChat(buildChatInput(chatBuildData({ messages: [message] }), message, "j_test00000001", testRules(), NOW), baseCallDeps({ model, now: () => NOW }));
  return model.requests[0]?.system ?? "";
}

describe("P-55 说清盯谁才追踪", () => {
  it("AC-1: 待办、目标、自动追踪都要说得清盯谁；说不清填 null，只问一句，确认卡照样给", async () => {
    const system = await chatSystem();
    expect(system).toContain("写进 watchQuery 或 withGoalWatch，先看说不说得清盯谁");
    expect(system).toContain("从目标、待办、记忆、前面的对话里能确定是哪一个");
    expect(system).toContain("有明确主题的目标也算");
    expect(system).toContain("说不清盯谁就填 null：不要自己挑一个");
    expect(system).toContain("只问一句，确认卡照样先给");
    expect(system).toMatch(/可以填 autoWatch.*说不清盯谁不填/);
    expect(system).not.toMatch(/东京|博物馆/);
  });

  it("AC-2: 直接要求盯一件说不清的事时先问，不给追踪卡；说出名字后有三种接法", async () => {
    const system = await chatSystem();
    expect(system).toContain("说不清是哪一个时先不建追踪：intent 填 answer，card 和 autoWatch 填 null");
    expect(system).toContain("入口对象就是那件待办，给追踪卡");
    expect(system).toContain("填 autoWatch，todoId 或 goalId 用列表里的编号");
    expect(system).toContain("重新给一张填好追踪的确认卡");
  });

  it("AC-4: 判断那一步收到「没写明是谁、只查到随便一家就当没有新消息」，主题类不算", async () => {
    const model = new FakeModelClient([
      fetchTool("f1", "https://venue.example/a"),
      textStep("研究完毕"),
      textStep(JSON.stringify({ outcome: "no_change", timeChange: null, body: null })),
    ]);
    const result = await runCheck({ jobId: "j_checktest0001", query: "场馆开放时间", today: FIXED_TODAY, target: null }, baseResearchDeps({ model }));
    expect(result.ok && result.output.outcome).toBe("no_change");
    expect(model.requests.at(-1)?.system).toContain(CHECK_ROLE);
    expect(CHECK_ROLE).toMatch(/没写明是谁、在哪.*随便一家的，填 no_change.*盯的是一个主题.*不算这种情况/);
    expect(CHECK_ROLE).not.toMatch(/东京|博物馆/);
  });
});
