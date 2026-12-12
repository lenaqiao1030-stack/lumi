import { describe, expect, it } from "vitest";
import { buildChatInput } from "../../src/pa/chat.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import {
  GOAL_A,
  MSG_USER,
  chatBuildData,
  makeGoal,
  makeMessage,
  makeTodo,
} from "../helpers/chat-harness.js";

const NOW = new Date(2026, 11, 12, 9, 0, 0, 0);

function isoAt(index: number): string {
  return new Date(2026, 11, 11, 10, index, 0).toISOString();
}

describe("buildChatInput", () => {
  it("AC-4: history、todos、goals 与带卡片附注符合规则", () => {
    const goals = [
      makeGoal({ id: GOAL_A, status: "active" }),
      makeGoal({ id: "g_done00000001", status: "achieved", endedAt: "2026-12-01T00:00:00.000Z" }),
    ];
    const openTodos = Array.from({ length: 55 }, (_, index) =>
      makeTodo({ id: `t_open${String(index).padStart(6, "0")}`, status: "open", order: index }),
    );
    const todos = [...openTodos, makeTodo({ id: "t_done00000001", status: "done", doneAt: isoAt(0) })];
    const cardRows = [
      { title: "目标甲", status: "pending" as const, suffix: "待确认" },
      { title: "目标乙", status: "confirmed" as const, suffix: "已确认" },
      { title: "目标丙", status: "declined" as const, suffix: "已暂不" },
    ];
    const older: ReturnType<typeof makeMessage>[] = [];
    for (let index = 0; index < 6; index += 1) {
      older.push(makeMessage({ id: `c_u${index}`, role: "user", text: `用户${index}`, createdAt: isoAt(index * 2) }));
      const card = cardRows[index % cardRows.length]!;
      older.push(
        makeMessage({
          id: `c_l${index}`,
          role: "lumi",
          text: `回复${index}`,
          createdAt: isoAt(index * 2 + 1),
          card: {
            kind: "goal",
            status: card.status,
            data: { title: card.title },
            resultIds: [],
          },
        }),
      );
    }
    const newMessage = makeMessage({ id: MSG_USER, role: "user", text: "这句话是新的", createdAt: NOW.toISOString() });
    const rules = {
      ...DEFAULT_RULES,
      assistant: { ...DEFAULT_RULES.assistant, historyMessages: 4 },
    };
    const input = buildChatInput(
      chatBuildData({ goals, todos, messages: [...older, newMessage] }),
      newMessage,
      "j_job000000001",
      rules,
      NOW,
    );
    expect(input.text).toBe("这句话是新的");
    expect(input.goals.map((goal) => goal.id)).toEqual([GOAL_A]);
    expect(input.todos).toHaveLength(50);
    expect(input.todos[0]?.id).toBe("t_open000000");
    expect(input.history.length).toBe(4);
    expect(input.history[0]?.text).toContain("用户4");
    expect(input.history[input.history.length - 1]?.text).toContain("回复5");
    const joined = input.history.map((row) => row.text).join("\n");
    expect(joined).toMatch(/\(卡片:目标「目标甲」待确认\)/);
    expect(joined).toMatch(/\(卡片:目标「目标乙」已确认\)/);
    expect(joined).toMatch(/\(卡片:目标「目标丙」已暂不\)/);
    expect(joined).not.toContain("这句话是新的");
  });
});