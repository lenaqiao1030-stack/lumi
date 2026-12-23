import { afterEach, describe, expect, it } from "vitest";
import type { ChatOutput } from "../../src/schemas/chat.js";
import { eventsFileSchema, messagesFileSchema, todosFileSchema, watchesFileSchema } from "../../src/schemas/index.js";
import { CHAT_USER, bootChat, emptyEvents, enqueueChatSend, enqueueEvent, flushMicrotasks } from "../helpers/chat-harness.js";
import { answerWithAutoWatch } from "../helpers/chat-more-harness.js";

const empty = { version: 1 as const, items: [] };
const QUERY = "青石美术馆 开放时间与预约";
const running: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of running) worker.stop();
  running.length = 0;
});

describe("P-55 先记待办，后说出名字", () => {
  it("AC-3: 说不清时只建待办、不建追踪也不查；普通聊天里说出名字后，追踪挂到这件待办", async () => {
    const said: string[] = [];
    const boot = bootChat({
      random: Math.random,
      runChat: async (input) => {
        said.push(input.text);
        const todo = input.todos[0];
        if (todo !== undefined) return { ok: true, output: answerWithAutoWatch({ query: QUERY, todoId: todo.id, goalId: null, category: "other" }), tokens: 1 };
        const output: ChatOutput = {
          reply: "确认后我就记下。告诉我是哪个馆，我帮你盯闭馆和预约。",
          intent: "todo",
          card: { kind: "todo", title: "去看展", date: "2026-12-19", time: "15:00", remind: "same_day_0800", goalId: null, watchQuery: null },
        };
        return { ok: true, output, tokens: 1 };
      },
    });
    running.push(boot.worker);
    const say = async (text: string): Promise<void> => {
      enqueueChatSend(boot.store, text, boot.clock.now(), Math.random);
      for (let round = 0; round < 4; round += 1) {
        await boot.worker.runOnce();
        await flushMicrotasks();
      }
    };
    const watches = () => boot.store.read("watches", watchesFileSchema, empty).items;

    await say("周六下午三点去看展");
    const card = boot.store.read("messages", messagesFileSchema, empty).items.find((item) => item.role === "lumi");
    expect(card?.card?.kind).toBe("todo");
    enqueueEvent(boot.store, { userId: CHAT_USER, type: "card_confirm", payload: { messageId: card?.id ?? "", edits: null } }, boot.clock.now(), Math.random);
    await boot.worker.runOnce();
    const todo = boot.store.read("todos", todosFileSchema, empty).items[0];
    expect(todo?.title).toBe("去看展");
    expect(watches()).toEqual([]);
    expect(boot.store.read("events", eventsFileSchema, emptyEvents()).items.filter((item) => item.type === "timer_due" && item.payload.kind === "watch")).toEqual([]);

    await say("是青石美术馆");
    expect(said).toEqual(["周六下午三点去看展", "是青石美术馆"]);
    expect(watches()).toHaveLength(1);
    expect(watches()[0]).toMatchObject({ query: QUERY, todoId: todo?.id, goalId: null, status: "active" });
  });
});
