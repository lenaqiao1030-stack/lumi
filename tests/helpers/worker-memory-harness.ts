import type { ChatOutput } from "../../src/schemas/chat.js";
import { eventsFileSchema } from "../../src/schemas/index.js";
import { enqueue } from "../../src/pa/inbox.js";
import type { Store } from "../../src/store/index.js";
import { CHAT_USER, emptyEvents, flushMicrotasks, type ChatBoot } from "./chat-harness.js";
import { hostHeader, originHeader, postForm } from "../server/helpers/harness.js";

export function rememberOutput(text: string, replaceLine: number | null = null): ChatOutput {
  return {
    reply: "我记下了。",
    intent: "remember",
    card: null,
    memory: { text, replaceLine },
    forget: null,
  } as unknown as ChatOutput;
}

export function forgetOutput(
  lines: number[],
  contextIds: string[],
  reply = "这条回复不应出现在对话里",
): ChatOutput {
  return {
    reply,
    intent: "forget",
    card: null,
    memory: null,
    forget: { lines, contextIds },
  } as unknown as ChatOutput;
}

export function enqueueChatSendWithContext(
  store: Store,
  text: string,
  context: { kind: "news" | "material" | "todo" | "goal" | "watch"; id: string } | null,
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

export async function runChatFlow(boot: ChatBoot, text: string) {
  enqueueChatSendWithContext(boot.store, text, null, boot.clock.now());
  await boot.worker.runOnce();
  await flushMicrotasks();
  await boot.worker.runOnce();
}

export function postUndo(boot: ChatBoot, undoId: string) {
  return boot.handler(
    postForm(
      `/undo/${undoId}`,
      { csrf: boot.csrfToken, nonce: "und123456789" },
      { host: hostHeader(boot.port), origin: originHeader(boot.port) },
      boot.port,
    ),
  );
}