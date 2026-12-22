import { describe, expect, it } from "vitest";
import { runChat } from "../../src/assistant/chat.js";
import { buildChatInput } from "../../src/pa/chat.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { chatOutputSchema } from "../../src/schemas/chat.js";
import { createDemoModel, parseDate, parseTime } from "../../src/demo/model.js";
import { baseCallDeps } from "../helpers/harness-test-kit.js";
import { GOAL_A, chatBuildData, makeGoal, makeMessage } from "../helpers/chat-harness.js";
import { DEMO_NOW } from "../helpers/demo-site-client.js";

const TODAY = "2026-12-21";

function demoDeps() {
  return baseCallDeps({
    model: createDemoModel({ today: () => TODAY }),
    now: () => DEMO_NOW,
    rules: DEFAULT_RULES,
  });
}

async function chatOutput(text: string, data = chatBuildData({ goals: [], todos: [], messages: [] })) {
  const result = await runChat(
    buildChatInput(data, makeMessage({ text }), "j_demo00000001", DEFAULT_RULES, DEMO_NOW),
    demoDeps(),
  );
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return result.output;
}

describe("演示模型", () => {
  it("AC-16: parseDate 与 parseTime 按演示日换算", () => {
    expect(parseDate("下周三", TODAY)).toBe("2026-12-30");
    expect(parseDate("周五", TODAY)).toBe("2026-12-25");
    expect(parseDate("12月28日", TODAY)).toBe("2026-12-28");
    expect(parseDate("1月4日", TODAY)).toBe("2027-01-04");
    expect(parseDate("明天", TODAY)).toBe("2026-12-22");
    expect(parseDate("随便", TODAY)).toBeNull();
    expect(parseTime("上午 10 点")).toBe("10:00");
    expect(parseTime("下午 3 点半")).toBe("15:30");
    expect(parseTime("14:00")).toBe("14:00");
    expect(parseTime("没有时间")).toBeNull();
  });

  it("AC-17: 对话角色各意图输出通过 chatOutputSchema", async () => {
    const cases: { label: string; text: string; data?: ReturnType<typeof chatBuildData> }[] = [
      {
        label: "goal",
        text: "在找工作，想这个月拿到 AI 产品经理的 offer。偏企业代理和模型平台，上海、杭州或远程都可以",
      },
      {
        label: "todo",
        text: "12月28日上午 10 点去 OpenAI 面试",
        data: chatBuildData({
          goals: [makeGoal({ id: GOAL_A, title: "拿到 AI 产品经理 offer" })],
          todos: [],
          messages: [],
        }),
      },
      { label: "refuse", text: "帮我给 HR 发封邮件" },
      { label: "watch", text: "OpenAI 下一届 DevDay 定了日期就告诉我" },
      { label: "remember", text: "记住我更喜欢远程岗位" },
      { label: "forget", text: "忘掉偏好远程" },
      { label: "answer", text: "你好" },
    ];

    for (const item of cases) {
      const output = await chatOutput(item.text, item.data);
      const parsed = chatOutputSchema.safeParse(output);
      expect(parsed.success, item.label).toBe(true);
    }
  });
});