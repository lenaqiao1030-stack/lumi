import { afterEach, describe, expect, it } from "vitest";
import { enqueue } from "../../src/pa/inbox.js";
import { confirmWatchCard } from "../../src/pa/chat.js";
import type { ChatResult } from "../../src/assistant/chat.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { briefSource, duePoints } from "../../src/pa/timers.js";
import {
  defaultSettings,
  eventsFileSchema,
  messagesFileSchema,
  todoSchema,
  todosFileSchema,
  watchesFileSchema,
} from "../../src/schemas/index.js";
import type { Todo } from "../../src/schemas/index.js";
import {
  CHAT_USER,
  bootChat,
  emptyEvents,
  enqueueChatSend,
  enqueueEvent,
  flushMicrotasks,
  makeGoal,
  seedStore,
} from "../helpers/chat-harness.js";
import {
  enqueueChatSendWithContext,
  expectedDefaultUntil,
  makeWatch,
  validWatchOutput,
} from "../helpers/chat-more-harness.js";
import {
  draftWatchCard,
  emptyWatchesFile,
  linkableTodo,
  LINK_TODO_ID,
} from "../helpers/watch-link-todo-harness.js";
import { bootChatWithRunCheck } from "../helpers/watch-check-harness.js";

const runningWorkers: { stop(): void }[] = [];
const ISO = "2026-12-12T00:30:00.000Z";
const NOW = new Date(2026, 11, 12, 8, 0, 0, 0);

afterEach(() => {
  for (const worker of runningWorkers) worker.stop();
  runningWorkers.length = 0;
});

function randomSeq(): () => number {
  let step = 0;
  return () => {
    step += 1;
    return (step % 36) / 36;
  };
}

function at(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function iso(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

async function runWatchChat(
  boot: ReturnType<typeof bootChat>,
  text: string,
  context: { kind: "todo" | "goal" | "watch" | "news"; id: string } | null,
) {
  if (context === null) {
    enqueueChatSend(boot.store, text, boot.clock.now());
  } else if (context.kind === "news") {
    const file = boot.store.read("events", eventsFileSchema, emptyEvents());
    const { file: next } = enqueue(
      file,
      { userId: CHAT_USER, type: "chat_send", payload: { text, context } },
      boot.clock.now(),
      () => 0,
    );
    boot.store.write("events", eventsFileSchema, next);
  } else {
    enqueueChatSendWithContext(
      boot.store,
      text,
      context as { kind: "todo" | "goal" | "watch"; id: string },
      boot.clock.now(),
    );
  }
  await boot.worker.runOnce();
  await flushMicrotasks();
  await boot.worker.runOnce();
}

function lumiMessage(boot: ReturnType<typeof bootChat>) {
  return boot.store
    .read("messages", messagesFileSchema, { version: 1, items: [] })
    .items.find((item) => item.role === "lumi");
}

function confirmWatch(boot: ReturnType<typeof bootChat>, messageId: string) {
  return enqueueEvent(
    boot.store,
    { userId: CHAT_USER, type: "card_confirm", payload: { messageId, edits: null } },
    boot.clock.now(),
  );
}

function markTodoDone(store: ReturnType<typeof bootChat>["store"], id: string): void {
  const file = store.read("todos", todosFileSchema, { version: 1, items: [] });
  store.write("todos", todosFileSchema, {
    version: 1,
    items: file.items.map((item) => (item.id === id ? { ...item, status: "done" as const, doneAt: ISO } : item)),
  });
}

describe("pa watch link todo", () => {
  it("AC-1: confirmWatchCard 挂 open once 待办时 source=with_todo、todoId、until 取待办日期", () => {
    const todo = linkableTodo({ date: "2026-12-23" });
    const card = draftWatchCard(null);
    const planned = confirmWatchCard(
      emptyWatchesFile(),
      card,
      CHAT_USER,
      NOW,
      randomSeq(),
      DEFAULT_RULES.watch,
      todo,
    );
    const watch = planned.watches.items[0];
    expect(watch?.source).toBe("with_todo");
    expect(watch?.todoId).toBe(LINK_TODO_ID);
    expect(watch?.goalId).toBeNull();
    expect(watch?.until).toBe("2026-12-23");
  });

  it("AC-2: until 优先卡片;双 null 时用默认天数", () => {
    const todo = linkableTodo({ date: "2026-12-23" });
    const withCardUntil = confirmWatchCard(
      emptyWatchesFile(),
      draftWatchCard("2027-01-10"),
      CHAT_USER,
      NOW,
      randomSeq(),
      DEFAULT_RULES.watch,
      todo,
    );
    expect(withCardUntil.watches.items[0]?.until).toBe("2027-01-10");

    const noDates = confirmWatchCard(
      emptyWatchesFile(),
      draftWatchCard(null),
      CHAT_USER,
      NOW,
      randomSeq(),
      DEFAULT_RULES.watch,
      linkableTodo({ date: null, time: null }),
    );
    expect(noDates.watches.items[0]?.until).toBe(expectedDefaultUntil(NOW));
  });

  it("AC-3: 非 open once 本用户待办或 null/未传时仍为 explicit", () => {
    const card = draftWatchCard(null);
    const rules = DEFAULT_RULES.watch;
    const random = randomSeq();
    const base = emptyWatchesFile();
    const assertExplicit = (todo: Todo | null | undefined) => {
      const planned =
        todo === undefined
          ? confirmWatchCard(base, card, CHAT_USER, NOW, random, rules)
          : confirmWatchCard(base, card, CHAT_USER, NOW, random, rules, todo);
      const watch = planned.watches.items[0];
      expect(watch?.source).toBe("explicit");
      expect(watch?.todoId).toBeNull();
    };
    assertExplicit(linkableTodo({ status: "done", doneAt: ISO }));
    assertExplicit(
      todoSchema.parse({
        ...linkableTodo(),
        id: "t_repeat000001",
        kind: "repeat",
        date: null,
        time: null,
        remind: "none",
        repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" },
        repeatLog: null,
      }),
    );
    assertExplicit(linkableTodo({ userId: "other_user", id: "t_otheruserr01" }));
    assertExplicit(null);
    assertExplicit(undefined);
  });

  it("AC-4: 待办入口确认追踪卡后挂到该待办并入队马上检查", async () => {
    const todo = linkableTodo();
    const boot = bootChatWithRunCheck({
      start: NOW,
      runChat: async () => ({ ok: true, output: validWatchOutput(null), tokens: 1 }),
    });
    seedStore(boot.store, { todos: [todo] });
    await runWatchChat(boot, "帮我盯着这次招聘和面试安排", { kind: "todo", id: todo.id });
    const lumi = lumiMessage(boot);
    expect(lumi?.card?.kind).toBe("watch");
    confirmWatch(boot, lumi!.id);
    await boot.worker.runOnce();
    const watches = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
    const created = watches[watches.length - 1];
    expect(created?.source).toBe("with_todo");
    expect(created?.todoId).toBe(todo.id);
    const updated = lumiMessage(boot);
    expect(updated?.card?.status).toBe("confirmed");
    expect(updated?.card?.resultIds).toEqual([created?.id]);
    const events = boot.store.read("events", eventsFileSchema, { version: 1, items: [] }).items;
    const due = events.filter(
      (item) =>
        item.type === "timer_due" &&
        item.payload.kind === "watch" &&
        item.payload.targetId === created?.id,
    );
    expect(due).toHaveLength(1);
    const first = due[0];
    if (first?.type === "timer_due") {
      expect(first.payload.scheduledFor).toBe(boot.clock.now().toISOString());
    }
  });

  it("AC-5: 非待办入口确认追踪卡仍为 explicit", async () => {
    const goal = makeGoal({ id: "g_promptctx001" });
    const todo = linkableTodo({ id: "t_promptctx001", goalId: goal.id });
    const watch = makeWatch({ id: "w_promptctx001", query: "发布会日期" });
    const runChat = async (): Promise<ChatResult> => ({ ok: true, output: validWatchOutput(null), tokens: 1 });
    const assertExplicit = async (
      context: { kind: "todo" | "goal" | "watch" | "news"; id: string } | null,
    ) => {
      const boot = bootChatWithRunCheck({ start: NOW, runChat });
      seedStore(boot.store, { goals: [goal], todos: [todo], watches: [watch] });
      await runWatchChat(boot, "帮我盯着", context);
      const lumi = lumiMessage(boot);
      confirmWatch(boot, lumi!.id);
      await boot.worker.runOnce();
      const created = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items.at(-1);
      expect(created?.source).toBe("explicit");
      expect(created?.todoId).toBeNull();
    };
    await assertExplicit(null);
    await assertExplicit({ kind: "goal", id: goal.id });
    await assertExplicit({ kind: "news", id: "b_newsctx000001" });
    await assertExplicit({ kind: "watch", id: watch.id });
  });

  it("AC-6: 待办入口但确认前待办已完成时仍为 explicit", async () => {
    const todo = linkableTodo();
    const boot = bootChatWithRunCheck({
      start: NOW,
      runChat: async () => ({ ok: true, output: validWatchOutput(null), tokens: 1 }),
    });
    seedStore(boot.store, { todos: [todo] });
    await runWatchChat(boot, "帮我盯着", { kind: "todo", id: todo.id });
    const lumi = lumiMessage(boot)!;
    markTodoDone(boot.store, todo.id);
    confirmWatch(boot, lumi.id);
    await boot.worker.runOnce();
    const created = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(created?.source).toBe("explicit");
    expect(created?.todoId).toBeNull();
  });

  it("AC-7: with_todo 追踪满足 P-12 速览到点条件", () => {
    const todo = linkableTodo({ id: "t_briefdue0001", date: "2026-12-16", time: "10:00", goalId: null });
    const planned = confirmWatchCard(
      emptyWatchesFile(),
      draftWatchCard(null, "Anthropic 产品经理招聘"),
      CHAT_USER,
      new Date(2026, 11, 14, 8, 0, 0, 0),
      randomSeq(),
      DEFAULT_RULES.watch,
      todo,
    );
    const watch = planned.watches.items[0]!;
    const data = {
      todos: [todo],
      goals: [],
      watches: [watch],
      settings: defaultSettings(),
      materials: [],
    };
    const points = duePoints(
      [briefSource],
      data,
      at(2026, 12, 14, 8, 0),
      at(2026, 12, 14, 10, 0),
      DEFAULT_RULES,
    );
    expect(points).toEqual([{ kind: "brief", targetId: todo.id, scheduledFor: iso(2026, 12, 14, 9, 0) }]);
  });
});