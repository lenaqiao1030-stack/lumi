import { defaultSettings } from "../../src/schemas/index.js";
import type { DraftRepeat } from "../../src/schemas/chat.js";
import { chatOutputSchema } from "../../src/schemas/chat.js";
import {
  goalsFileSchema,
  materialsFileSchema,
  messagesFileSchema,
  noticesFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Message,
} from "../../src/schemas/index.js";
import type { ChatJobInput } from "../../src/pa/chat.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { duePoints, remindSource, repeatSource } from "../../src/pa/timers.js";
import { bootChat, CHAT_USER, enqueueChatSend, enqueueEvent, flushMicrotasks } from "./chat-harness.js";
import { getRequest } from "../server/helpers/harness.js";

/** 2026-12-12 是周六，08:30 */
export const NOW = new Date(2026, 11, 12, 8, 30, 0, 0);

const EMPTY = { version: 1 as const, items: [] };

/** 每次不一样、但每次跑都一样的随机数：一句话里会新建好几个编号 */
export function steps(): () => number {
  let seed = 7;
  return () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
}

export function draft(title: string, more: Record<string, unknown> = {}) {
  return { kind: "todo", title, date: null, time: null, remind: null, goalId: null, watchQuery: null, ...more };
}

export function repeatDraft(more: Partial<DraftRepeat> = {}): DraftRepeat {
  return { days: [1, 2, 3, 4, 5, 6, 7], everyMinutes: null, to: null, ...more };
}

export function answer(reply: string, more: Record<string, unknown> = {}) {
  return { reply, intent: "answer", card: null, ...more };
}

export function act(kind: "done" | "stop" | "delete", name: string, ids: string[] = [], reply = "好。") {
  return { reply, intent: kind, card: null, acts: [{ do: kind, name, ids }] };
}

/** 模型的回答照着给的来；说一句话，跑完，看留下了什么 */
export function doesBoot(start = NOW) {
  const queue: unknown[] = [];
  const inputs: ChatJobInput[] = [];
  const random = steps();
  const boot = bootChat({
    start,
    random,
    runChat: async (input) => {
      inputs.push(input);
      return { ok: true, output: chatOutputSchema.parse(queue.shift()), tokens: 1 };
    },
  });
  const messages = (): Message[] => boot.store.read("messages", messagesFileSchema, EMPTY).items;
  const lumi = (): Message[] => messages().filter((item) => item.role === "lumi");
  const send = async (input: Parameters<typeof enqueueEvent>[1]): Promise<void> => {
    enqueueEvent(boot.store, input, boot.clock.now(), random);
    await boot.worker.runOnce();
  };
  return {
    ...boot,
    inputs,
    lumi,
    todos: () => boot.store.read("todos", todosFileSchema, EMPTY).items,
    watches: () => boot.store.read("watches", watchesFileSchema, EMPTY).items,
    goals: () => boot.store.read("goals", goalsFileSchema, EMPTY).items,
    notices: () => boot.store.read("notices", noticesFileSchema, EMPTY).items,
    materials: () => boot.store.read("materials", materialsFileSchema, EMPTY).items,
    /** 返回这一句以后新出来的回复 */
    async say(text: string, output: unknown): Promise<Message[]> {
      const before = lumi().length;
      queue.push(output);
      enqueueChatSend(boot.store, text, boot.clock.now(), random);
      await boot.worker.runOnce();
      await flushMicrotasks();
      await boot.worker.runOnce();
      return lumi().slice(before);
    },
    send,
    confirm: (messageId: string) => send({ userId: CHAT_USER, type: "card_confirm", payload: { messageId, edits: null } }),
    decline: (messageId: string) => send({ userId: CHAT_USER, type: "card_decline", payload: { messageId } }),
    /** 时间走到 date，中间到点的都照常触发 */
    async until(date: Date): Promise<void> {
      const from = boot.clock.now().getTime();
      boot.setNow(date);
      const todos = boot.store.read("todos", todosFileSchema, EMPTY).items;
      const data = { todos, goals: [], watches: [], settings: defaultSettings() };
      for (const point of duePoints([remindSource, repeatSource], data, from, date.getTime(), DEFAULT_RULES)) boot.worker.enqueueTimer(point);
      await boot.worker.runOnce();
    },
    undo: (undoId: string) => send({ userId: CHAT_USER, type: "undo", payload: { undoId } }),
    async page(path: string): Promise<string> {
      const { body } = await boot.handler(getRequest(path, {}, boot.port));
      return body.slice(body.indexOf("<main>"));
    },
  };
}

export function undoIdOf(message: Message | undefined): string {
  const data = message?.card?.data as { undoId?: string } | undefined;
  return data?.undoId ?? "";
}
