import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import type { ChatResult } from "../../src/assistant/chat.js";
import type { ChatJobInput } from "../../src/pa/chat.js";
import {
  goalsFileSchema,
  jobsFileSchema,
  messagesFileSchema,
  todosFileSchema,
  watchesFileSchema,
} from "../../src/schemas/index.js";
import {
  CHAT_STUCK,
  CHAT_USER,
  GOAL_A,
  JOB_CHAT,
  MSG_LUMI,
  MSG_USER,
  bootChat,
  enqueueChatSend,
  enqueueEvent,
  flushMicrotasks,
  makeChatJob,
  makeGoal,
  makeMessage,
  makeTodo,
  seedStore,
  validGoalOutput,
  validTodoOutput,
} from "../helpers/chat-harness.js";

const runningWorkers: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of runningWorkers) worker.stop();
  runningWorkers.length = 0;
});

describe("pa worker chat", () => {
  it("AC-5: chat_send 写入用户消息与 running Job,并把原话交给 runChat", async () => {
    let seen: ChatJobInput | undefined;
    const boot = bootChat({
      runChat: async (input) => {
        seen = input;
        return { ok: true, output: validTodoOutput(), tokens: 3 };
      },
    });
    enqueueChatSend(boot.store, "  我要开会  ", boot.clock.now());
    await boot.worker.runOnce();
    const messages = boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe("user");
    expect(messages[0]?.text).toBe("我要开会");
    const jobs = boot.store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.kind).toBe("chat");
    expect(jobs[0]?.status).toBe("running");
    expect(jobs[0]?.messageId).toBe(messages[0]?.id);
    await flushMicrotasks();
    expect(seen?.text).toBe("我要开会");
  });

  it("AC-6: 成功的 todo 卡写入 pending 卡片与 done Job", async () => {
    const output = validTodoOutput();
    const boot = bootChat({
      runChat: async () => ({ ok: true, output, tokens: 8 }),
    });
    enqueueChatSend(boot.store, "面试", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const jobs = boot.store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items;
    expect(jobs[0]?.status).toBe("done");
    expect(jobs[0]?.tokens).toBe(8);
    const lumi = boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.find((m) => m.role === "lumi");
    expect(lumi?.text).toBe(output.reply);
    expect(lumi?.card?.status).toBe("pending");
    expect(lumi?.card?.kind).toBe("todo");
  });

  it("AC-7: runChat 失败、异常或输出不合格都写入卡住话术", async () => {
    const badOutput = { reply: "好", intent: "todo" as const, card: null };
    const cases: Array<() => Promise<ChatResult>> = [
      async () => ({ ok: false, error: "模型坏了", tokens: 1 }),
      async () => {
        throw new Error("boom");
      },
      async () => ({ ok: true, output: badOutput, tokens: 2 }),
    ];
    for (const runChat of cases) {
      const boot = bootChat({ runChat });
      enqueueChatSend(boot.store, "话说", boot.clock.now());
      await boot.worker.runOnce();
      await flushMicrotasks();
      await boot.worker.runOnce();
      const lumi = boot.store
        .read("messages", messagesFileSchema, { version: 1, items: [] })
        .items.find((item) => item.role === "lumi");
      expect(lumi?.text).toBe(CHAT_STUCK);
      expect(lumi?.card).toBeNull();
      expect(boot.store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("failed");
    }
  });

  it("AC-8: 未注入 runChat 时也写入卡住话术", async () => {
    const boot = bootChat();
    enqueueChatSend(boot.store, "你好", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi");
    expect(lumi?.text).toBe(CHAT_STUCK);
  });

  it("AC-9: 已有 running chat Job 时 chat_send 不再写入", async () => {
    const boot = bootChat({ runChat: async () => new Promise(() => {}) });
    seedStore(boot.store, {
      messages: [makeMessage({ id: MSG_USER })],
      jobs: [makeChatJob()],
    });
    const beforeMessages = boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.length;
    const beforeJobs = boot.store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items.length;
    enqueueChatSend(boot.store, "又来了", boot.clock.now());
    await boot.worker.runOnce();
    expect(boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items).toHaveLength(beforeMessages);
    expect(boot.store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items).toHaveLength(beforeJobs);
  });

  it("AC-10: job_done 修正卡片里的 goalId、date/time 与 remind", async () => {
    const boot = bootChat({
      runChat: async () => ({
        ok: true,
        output: {
          reply: "请确认",
          intent: "todo",
          card: {
            kind: "todo",
            title: "事项",
            date: null,
            time: "09:00",
            remind: "hour_before",
            goalId: "g_deadbeefdead",
            watchQuery: null,
          },
        },
        tokens: 1,
      }),
    });
    seedStore(boot.store, { goals: [makeGoal({ id: GOAL_A })] });
    enqueueChatSend(boot.store, "事项", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi");
    const data = lumi?.card?.data as {
      goalId: string | null;
      date: string | null;
      time: string | null;
      remind: string;
    };
    expect(data.goalId).toBeNull();
    expect(data.date).toBeNull();
    expect(data.time).toBeNull();
    expect(data.remind).toBe("none");
  });

  it("AC-11: 确认带日期时间与追踪的 todo 卡", async () => {
    const boot = bootChat({
      start: new Date(2026, 11, 12, 8, 30, 0),
      runChat: async () => ({ ok: true, output: validTodoOutput(), tokens: 1 }),
    });
    seedStore(boot.store, { goals: [makeGoal()] });
    enqueueChatSend(boot.store, "面试", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi");
    const messageId = lumi?.id;
    expect(messageId).toBeDefined();
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: messageId!, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const todos = boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items;
    const watches = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
    expect(todos).toHaveLength(1);
    expect(todos[0]?.title).toBe("去 Northwind 面试");
    expect(todos[0]?.date).toBe("2026-12-17");
    expect(todos[0]?.time).toBe("10:00");
    expect(todos[0]?.goalId).toBe(GOAL_A);
    expect(todos[0]?.sourceMessageId).toBe(messageId);
    expect(watches).toHaveLength(1);
    expect(watches[0]?.source).toBe("with_todo");
    expect(watches[0]?.until).toBe("2026-12-17");
    expect(watches[0]?.nextCheckAt).toBe(new Date(2026, 11, 12, 9, 0, 0).toISOString());
    const updated = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.id === messageId);
    expect(updated?.card?.status).toBe("confirmed");
    expect(updated?.card?.resultIds).toEqual([todos[0]!.id, watches[0]!.id]);
  });

  it("AC-12: 无日期与追踪的 todo 卡只建待办", async () => {
    const boot = bootChat({
      runChat: async () => ({
        ok: true,
        output: {
          reply: "记下",
          intent: "todo",
          card: {
            kind: "todo",
            title: "买牛奶",
            date: null,
            time: null,
            remind: "same_day_0800",
            goalId: null,
            watchQuery: null,
          },
        },
        tokens: 1,
      }),
    });
    seedStore(boot.store, { todos: [makeTodo({ order: 2 })] });
    enqueueChatSend(boot.store, "买牛奶", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi");
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi!.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const todos = boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items;
    expect(todos.find((todo) => todo.title === "买牛奶")?.remind).toBe("none");
    expect(boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toHaveLength(0);
  });

  it("AC-13: 确认带情况与追踪的目标卡", async () => {
    const boot = bootChat({
      runChat: async () => ({ ok: true, output: validGoalOutput(), tokens: 1 }),
    });
    enqueueChatSend(boot.store, "找工作", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi");
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi!.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const goals = boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items;
    const watches = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
    expect(goals).toHaveLength(1);
    expect(goals[0]?.context).toHaveLength(2);
    expect(goals[0]?.context.every((row) => row.sourceMessageId === lumi?.id)).toBe(true);
    expect(watches).toHaveLength(1);
    expect(watches[0]?.source).toBe("with_goal");
    expect(watches[0]?.until).toBeNull();
    const confirmed = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.id === lumi?.id);
    expect(confirmed?.card?.resultIds).toEqual([goals[0]!.id, watches[0]!.id]);
  });

  it("AC-14: 重复确认或非法消息不新建对象", async () => {
    const boot = bootChat({
      runChat: async () => ({ ok: true, output: validTodoOutput(), tokens: 1 }),
    });
    seedStore(boot.store, { goals: [makeGoal()] });
    enqueueChatSend(boot.store, "面试", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi")!;
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const afterFirst = {
      goals: boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items.length,
      todos: boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items.length,
      watches: boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items.length,
    };
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const declined = makeMessage({
      id: MSG_LUMI,
      role: "lumi",
      card: { kind: "todo", status: "declined", data: validTodoOutput().card, resultIds: [] },
    });
    seedStore(boot.store, {
      messages: [
        ...boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items,
        declined,
      ],
      goals: boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items,
      todos: boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
      watches: boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items,
    });
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: MSG_LUMI, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const userMsg = makeMessage({ id: "c_useronly0001", role: "user" });
    seedStore(boot.store, {
      messages: [...boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items, userMsg],
      goals: boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items,
      todos: boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
      watches: boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items,
    });
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: userMsg.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: "c_missing00001", edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    expect(boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items).toHaveLength(afterFirst.goals);
    expect(boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items).toHaveLength(afterFirst.todos);
    expect(boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toHaveLength(afterFirst.watches);
  });

  it("AC-15: card_decline 只改卡片状态", async () => {
    const boot = bootChat({
      runChat: async () => ({ ok: true, output: validTodoOutput(), tokens: 1 }),
    });
    seedStore(boot.store, { goals: [makeGoal()] });
    enqueueChatSend(boot.store, "面试", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi")!;
    const snapshot = {
      goals: boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items,
      todos: boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
      watches: boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items,
    };
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_decline", payload: { messageId: lumi.id } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    expect(boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items).toEqual(snapshot.goals);
    expect(boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items).toEqual(snapshot.todos);
    expect(boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toEqual(snapshot.watches);
    const updated = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.id === lumi.id);
    expect(updated?.card?.status).toBe("declined");
  });

  it("AC-16: 下一个 checkAt 在 09:00 前后分别落在当天与次日", async () => {
    const morning = new Date(2026, 11, 12, 8, 30, 0);
    const afternoon = new Date(2026, 11, 12, 9, 30, 0);
    for (const [moment, expected] of [
      [morning, new Date(2026, 11, 12, 9, 0, 0).toISOString()],
      [afternoon, new Date(2026, 11, 13, 9, 0, 0).toISOString()],
    ] as const) {
      const boot = bootChat({ start: moment, runChat: async () => ({ ok: true, output: validTodoOutput(), tokens: 1 }) });
      seedStore(boot.store, { goals: [makeGoal()] });
      boot.setNow(moment);
      enqueueChatSend(boot.store, "面试", moment);
      await boot.worker.runOnce();
      await flushMicrotasks();
      await boot.worker.runOnce();
      const lumi = boot.store
        .read("messages", messagesFileSchema, { version: 1, items: [] })
        .items.find((item) => item.role === "lumi")!;
      enqueueEvent(
        boot.store,
        { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi.id, edits: null } },
        moment,
      );
      await boot.worker.runOnce();
      const watch = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
      expect(watch?.nextCheckAt).toBe(expected);
    }
  });

  it("AC-17: 启动时 running Job 收尾并补卡住话术", () => {
    const boot = bootChat({ start: new Date(2026, 11, 12, 10, 0, 0) });
    seedStore(boot.store, {
      jobs: [
        makeChatJob({ id: JOB_CHAT }),
        makeChatJob({ id: "j_brief0000001", kind: "briefing", messageId: null }),
      ],
    });
    boot.worker.start();
    runningWorkers.push(boot.worker);
    const jobs = boot.store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items;
    expect(jobs.every((job) => job.status === "failed")).toBe(true);
    const lumi = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((item) => item.role === "lumi" && item.text === "刚才服务重启了，这句没接住。再说一遍就好。");
    expect(lumi).toBeDefined();
  });

  it("AC-17: 除 card_confirm 与合格 autoWatch 外不新建 Goal、Todo、Watch;autoWatch 不新建 Goal 与 Todo", async () => {
    const { answerWithAutoWatch } = await import("../helpers/chat-more-harness.js");
    const withoutConfirm = bootChat({
      runChat: async () => ({ ok: true, output: validGoalOutput(), tokens: 1 }),
    });
    const before = {
      goals: withoutConfirm.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items,
      todos: withoutConfirm.store.read("todos", todosFileSchema, { version: 1, items: [] }).items,
      watches: withoutConfirm.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items,
    };
    enqueueChatSend(withoutConfirm.store, "目标", withoutConfirm.clock.now());
    await withoutConfirm.worker.runOnce();
    await flushMicrotasks();
    await withoutConfirm.worker.runOnce();
    expect(withoutConfirm.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items).toEqual(before.goals);
    expect(withoutConfirm.store.read("todos", todosFileSchema, { version: 1, items: [] }).items).toEqual(before.todos);
    expect(withoutConfirm.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toEqual(before.watches);

    const auto = bootChat({
      runChat: async () => ({ ok: true, output: answerWithAutoWatch(), tokens: 1 }),
    });
    seedStore(auto.store, { goals: [makeGoal()], todos: [makeTodo()] });
    const autoBefore = {
      goals: auto.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items.length,
      todos: auto.store.read("todos", todosFileSchema, { version: 1, items: [] }).items.length,
    };
    enqueueChatSend(auto.store, "聊聊", auto.clock.now());
    await auto.worker.runOnce();
    await flushMicrotasks();
    await auto.worker.runOnce();
    expect(auto.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items).toHaveLength(autoBefore.goals);
    expect(auto.store.read("todos", todosFileSchema, { version: 1, items: [] }).items).toHaveLength(autoBefore.todos);
    expect(auto.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toHaveLength(1);
  });

  it("AC-27: 默认 assistant.timeoutSec 为 90", () => {
    expect(DEFAULT_RULES.assistant.timeoutSec).toBe(90);
  });
});