import { describe, expect, it } from "vitest";
import { buildChatInput } from "../../src/pa/chat.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { chatOutputSchema } from "../../src/schemas/chat.js";
import {
  GOAL_A,
  chatBuildData,
  makeGoal,
  makeMessage,
  makeTodo,
} from "../helpers/chat-harness.js";
import { makeWatch } from "../helpers/chat-more-harness.js";

const NOW = new Date(2026, 11, 12, 9, 0, 0, 0);

describe("P-18 chat schema", () => {
  it("AC-1: intent=watch / edit / progress 配对应卡;不配或 edit changes 为空不合格;autoWatch 可 null 或合格对象", () => {
    const watchOk = {
      reply: "请确认追踪。",
      intent: "watch",
      card: { kind: "watch", query: "发布会", until: null },
      autoWatch: null,
    };
    const editOk = {
      reply: "请确认修改。",
      intent: "edit",
      card: { kind: "edit", target: "todo", id: "t_abcabcabcabc", changes: { date: "2026-12-20" } },
      autoWatch: null,
    };
    const progressOk = {
      reply: "请确认进展。",
      intent: "progress",
      card: {
        kind: "progress",
        goalId: GOAL_A,
        contextAdd: { label: "情况", text: "有进展" },
        youDo: [],
      },
      autoWatch: null,
    };
    expect(chatOutputSchema.safeParse(watchOk).success).toBe(true);
    expect(chatOutputSchema.safeParse(editOk).success).toBe(true);
    expect(chatOutputSchema.safeParse(progressOk).success).toBe(true);
    expect(
      chatOutputSchema.safeParse({
        reply: "好",
        intent: "watch",
        card: null,
        autoWatch: null,
      }).success,
    ).toBe(false);
    expect(
      chatOutputSchema.safeParse({
        ...editOk,
        card: { ...editOk.card, changes: {} },
      }).success,
    ).toBe(false);
    expect(
      chatOutputSchema.safeParse({
        reply: "好",
        intent: "answer",
        card: watchOk.card,
        autoWatch: null,
      }).success,
    ).toBe(false);
    expect(
      chatOutputSchema.safeParse({
        reply: "好",
        intent: "answer",
        card: null,
        autoWatch: {
          query: "竞品",
          reason: "相关",
          todoId: null,
          goalId: null,
          category: "work",
        },
      }).success,
    ).toBe(true);
  });
});

describe("buildChatInput entry", () => {
  it("AC-5: 待办、目标、追踪三种 context 生成规定 entry;用户消息写入 context", () => {
    const goal = makeGoal({ id: GOAL_A, title: "拿到 offer", deadline: "2026-12-31" });
    const todo = makeTodo({
      id: "t_aaaaaaaaaaaa",
      title: "Northwind 面试",
      date: "2026-12-17",
      time: "10:00",
      goalId: GOAL_A,
    });
    const watch = makeWatch({
      id: "w_bbbbbbbbbbbb",
      query: "OpenAI 发布会",
      todoId: todo.id,
      goalId: null,
      source: "with_todo",
    });
    const cases: Array<{
      context: { kind: "todo" | "goal" | "watch"; id: string };
      label: string;
      parts: string[];
    }> = [
      {
        context: { kind: "todo", id: todo.id },
        label: "待办",
        parts: [todo.id, `「${todo.title}」`, "2026-12-17", "10:00", goal.title],
      },
      {
        context: { kind: "goal", id: goal.id },
        label: "目标",
        parts: [goal.id, `「${goal.title}」`, "2026-12-31"],
      },
      {
        context: { kind: "watch", id: watch.id },
        label: "追踪",
        parts: [watch.id, `「${watch.query}」`, todo.title],
      },
    ];
    for (const row of cases) {
      const message = makeMessage({ text: "改一下这个", context: row.context });
      const input = buildChatInput(
        chatBuildData({ goals: [goal], todos: [todo], messages: [message], watches: [watch] }),
        message,
        "j_job000000001",
        DEFAULT_RULES,
        NOW,
      );
      const entry = (input as { entry?: { label: string; text: string; untrusted: boolean } | null }).entry;
      expect(entry).not.toBeNull();
      expect(entry?.label).toBe(row.label);
      expect(entry?.untrusted).toBe(false);
      for (const part of row.parts) {
        expect(entry?.text).toContain(part);
      }
    }
  });
});