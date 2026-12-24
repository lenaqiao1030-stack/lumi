import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decideChatTask } from "../../src/model/chat-routing.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import type { ChatJobInput } from "../../src/pa/chat.js";
import { makeTodo, seedStore } from "../helpers/chat-harness.js";
import { makeWatch } from "../helpers/chat-more-harness.js";
import { answer, doesBoot } from "../helpers/does-harness.js";
import { chatOutputSchema } from "../../src/schemas/chat.js";
import { runChat } from "../../src/assistant/chat.js";

async function inputFor(count: number): Promise<ChatJobInput> {
  const boot = doesBoot();
  seedStore(boot.store, {
    todos: Array.from({ length: count }, (_, index) => makeTodo({ id: `t_many${String(index).padStart(8, "0")}`, title: `事项${String(index)}`, goalId: null, remind: "at_time" })),
    watches: [makeWatch({ id: "w_ceswatch0001", query: "CES 2027 的参展名单", todoId: "t_many00000000" })],
  });
  await boot.say("你好", answer("你好。"));
  const input = boot.inputs[0];
  if (input === undefined) throw new Error("没有调用");
  return input;
}

async function promptOf(input: ChatJobInput): Promise<string> {
  let seen = "";
  await runChat(input, {
    model: { complete: async (request: unknown) => { seen = JSON.stringify(request); throw new Error("只看提示词"); } },
    rules: DEFAULT_RULES,
    now: () => new Date(2026, 11, 12, 8, 30),
  } as unknown as Parameters<typeof runChat>[1]);
  return seen;
}

describe("P-69 给模型的材料", () => {
  it("AC-3: 写出正在追踪的编号、内容和关联的待办", async () => {
    const text = await promptOf(await inputFor(1));
    expect(text).toContain("正在追踪的：");
    expect(text).toContain("w_ceswatch0001 CES 2027 的参展名单 待办 t_many00000000");
    expect(text).toContain("2026-12-20 10:00 提醒 ");
    expect(text).not.toContain("这里只列出");
  });

  it("AC-10: 只列出一部分时写明总数", async () => {
    expect(await promptOf(await inputFor(120))).toContain("一共 120 条，这里只列出 50 条");
  });

  it("AC-3: 只有追踪、没有待办时，也走认得清状态的那一路", () => {
    const input = { text: "你好", aboutYou: "", memory: [], history: [], goals: [], todos: [], watches: [{ id: "w_1", query: "CES", todoId: null, goalId: null }], entry: null } as unknown as ChatJobInput;
    expect(decideChatTask(input, true).reason).toBe("structured_state");
  });

  it("AC-6: 提示词说清提醒只在页面上；AC-5: 没做就不说做了", () => {
    const source = readFileSync("src/assistant/chat.ts", "utf8");
    expect(source).toContain("不会推送到手机");
    expect(source).toContain("没有卡片、也没有填 acts 时，不说自己已经做了什么。");
  });

  it("AC-2: 说做完、停、删的回答必须带 acts，不能带卡片", () => {
    expect(chatOutputSchema.safeParse({ reply: "好。", intent: "done", card: null }).success).toBe(false);
    expect(chatOutputSchema.safeParse({ reply: "好。", intent: "done", card: null, acts: [{ do: "done", name: "取蛋糕", ids: [] }] }).success).toBe(true);
  });
});
