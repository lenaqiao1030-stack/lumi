import type { ChatOutput } from "../../src/schemas/chat.js";
import type { Watch } from "../../src/schemas/index.js";
import { eventsFileSchema } from "../../src/schemas/index.js";
import { enqueue } from "../../src/pa/inbox.js";
import type { Store } from "../../src/store/index.js";
import { CHAT_USER, GOAL_A, emptyEvents } from "./chat-harness.js";
import type { ChatBoot } from "./chat-harness.js";
import { hostHeader, originHeader, postForm } from "../server/helpers/harness.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { localDate } from "../../src/pa/clock.js";
import { nextWatchCheck } from "../../src/pa/chat.js";

const ISO = "2026-12-12T00:30:00.000Z";

export function makeWatch(overrides: Partial<Watch> = {}): Watch {
  return {
    id: "w_watchwatch01",
    userId: CHAT_USER,
    query: "OpenAI 发布会日期",
    source: "explicit",
    todoId: null,
    goalId: null,
    reason: null,
    until: "2026-12-31",
    nextCheckAt: "2026-12-12T09:00:00.000Z",
    status: "active",
    endReason: null,
    endedAt: null,
    createdAt: ISO,
    ...overrides,
  };
}

export function validWatchOutput(until: string | null = "2027-06-01"): ChatOutput {
  return {
    reply: "这件事值得盯一下，请你确认。",
    intent: "watch",
    card: { kind: "watch", query: "OpenAI 发布会日期", until },
    autoWatch: null,
  } as unknown as ChatOutput;
}

export function validEditTodoOutput(
  id: string,
  changes: { date?: string; time?: string; title?: string; goalId?: string | null },
): ChatOutput {
  return {
    reply: "待办有变动，请你确认。",
    intent: "edit",
    card: { kind: "edit", target: "todo", id, changes },
    autoWatch: null,
  } as unknown as ChatOutput;
}

export function validEditWatchOutput(
  id: string,
  changes: { query?: string; until?: string | null },
): ChatOutput {
  return {
    reply: "追踪内容要改，请你确认。",
    intent: "edit",
    card: { kind: "edit", target: "watch", id, changes },
    autoWatch: null,
  } as unknown as ChatOutput;
}

export function validProgressOutput(goalId: string): ChatOutput {
  return {
    reply: "进展记下来了，请你确认。",
    intent: "progress",
    card: {
      kind: "progress",
      goalId,
      contextAdd: { label: "进展", text: "一面过了，二面 12月18日" },
      youDo: [
        { title: "Northwind 二面", date: "2026-12-18", time: "10:00", remind: "none" },
        { title: "准备二面问题", date: null, time: null, remind: "none" },
      ],
    },
    autoWatch: null,
  } as unknown as ChatOutput;
}

type AutoWatchPayload = {
  query: string;
  reason: string;
  todoId: string | null;
  goalId: string | null;
  category: "work" | "study" | "health" | "money" | "relationship" | "other";
};

export function validAutoWatchPayload(overrides: Partial<AutoWatchPayload> = {}): AutoWatchPayload {
  return {
    query: "竞品招聘动态",
    reason: "和面试准备有关",
    todoId: "t_todotodo0001",
    goalId: GOAL_A,
    category: "work" as const,
    ...overrides,
  };
}

export function answerWithAutoWatch(overrides: Partial<AutoWatchPayload> = {}): ChatOutput {
  return {
    reply: "好的。",
    intent: "answer",
    card: null,
    autoWatch: validAutoWatchPayload(overrides),
  } as unknown as ChatOutput;
}

export function expectedDefaultUntil(now: Date): string {
  const day = localDate(now);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (match === null) return day;
  const value = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  value.setDate(value.getDate() + DEFAULT_RULES.watch.defaultDays);
  return localDate(value);
}

export function expectedNextCheckAt(now: Date): string {
  return nextWatchCheck(now, DEFAULT_RULES.watch.checkAt);
}

export function enqueueChatSendWithContext(
  store: Store,
  text: string,
  context: { kind: "todo" | "goal" | "watch"; id: string } | null,
  now: Date,
  random: () => number = () => 0,
): string {
  const file = store.read("events", eventsFileSchema, emptyEvents());
  const { file: next, event } = enqueue(
    file,
    { userId: CHAT_USER, type: "chat_send", payload: { text, context } },
    now,
    random,
  );
  store.write("events", eventsFileSchema, next);
  return event.id;
}

export function postChatForm(
  handler: ChatBoot["handler"],
  port: number,
  csrf: string,
  fields: Record<string, string>,
) {
  return handler(
    postForm("/chat", { csrf, nonce: "abc123456789", ...fields }, { host: hostHeader(port), origin: originHeader(port) }, port),
  );
}

export function postWatchRemove(
  handler: ChatBoot["handler"],
  port: number,
  csrf: string,
  watchId: string,
  ret: string,
) {
  return handler(
    postForm(
      `/watches/${watchId}/remove`,
      { csrf, nonce: "rmv123456789", ret },
      { host: hostHeader(port), origin: originHeader(port) },
      port,
    ),
  );
}