import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_RULES, type Rules } from "../../src/pa/rules.js";
import {
  goalsFileSchema,
  messagesFileSchema,
  todosFileSchema,
  watchesFileSchema,
} from "../../src/schemas/index.js";
import { chatOutputSchema, type ChatOutput } from "../../src/schemas/chat.js";
import {
  CHAT_USER,
  GOAL_A,
  bootChat,
  enqueueChatSend,
  enqueueEvent,
  flushMicrotasks,
  makeGoal,
  makeTodo,
  seedStore,
} from "../helpers/chat-harness.js";
import {
  answerWithAutoWatch,
  expectedDefaultUntil,
  expectedNextCheckAt,
  makeWatch,
  validEditTodoOutput,
  validEditWatchOutput,
  validProgressOutput,
  validWatchOutput,
} from "../helpers/chat-more-harness.js";

const runningWorkers: { stop(): void }[] = [];
const ISO = "2026-12-12T00:30:00.000Z";

afterEach(() => {
  for (const worker of runningWorkers) worker.stop();
  runningWorkers.length = 0;
});

type ChatBootOptions = NonNullable<Parameters<typeof bootChat>[0]>;
type BootStore = ReturnType<typeof bootChat>["store"];

function markTodoDone(store: BootStore, id: string): void {
  const file = store.read("todos", todosFileSchema, { version: 1, items: [] });
  store.write("todos", todosFileSchema, {
    version: 1,
    items: file.items.map((item) => (item.id === id ? { ...item, status: "done" as const, doneAt: ISO } : item)),
  });
}

function markGoalEnded(store: BootStore, id: string): void {
  const file = store.read("goals", goalsFileSchema, { version: 1, items: [] });
  store.write("goals", goalsFileSchema, {
    version: 1,
    items: file.items.map((item) =>
      item.id === id ? { ...item, status: "achieved" as const, endedAt: ISO } : item,
    ),
  });
}

function markWatchEnded(store: BootStore, id: string): void {
  const file = store.read("watches", watchesFileSchema, { version: 1, items: [] });
  store.write("watches", watchesFileSchema, {
    version: 1,
    items: file.items.map((item) =>
      item.id === id ? { ...item, status: "ended" as const, endReason: "stopped" as const, endedAt: ISO } : item,
    ),
  });
}

async function runChatOutput(
  runChat: NonNullable<ChatBootOptions["runChat"]>,
  options: ChatBootOptions = {},
  text = "话说",
) {
  const boot = bootChat({ ...options, runChat });
  enqueueChatSend(boot.store, text, boot.clock.now());
  await boot.worker.runOnce();
  await flushMicrotasks();
  await boot.worker.runOnce();
  return boot;
}

function lumiMessage(boot: ReturnType<typeof bootChat>) {
  return boot.store
    .read("messages", messagesFileSchema, { version: 1, items: [] })
    .items.find((item) => item.role === "lumi");
}

function contextEntries(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `k_${String(index).padStart(12, "0")}`,
    label: "情况",
    text: `记录${index}`,
    sourceMessageId: null,
    updatedAt: ISO,
  }));
}

describe("pa worker chat more", () => {
  it("AC-6: 确认追踪卡新建 explicit 追踪;until 取自卡片或默认天数", async () => {
    const start = new Date(2026, 11, 12, 8, 0, 0);
    const withDate = await runChatOutput(async () => ({ ok: true, output: validWatchOutput("2027-01-15"), tokens: 1 }), { start });
    const lumiA = lumiMessage(withDate);
    enqueueEvent(
      withDate.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumiA!.id, edits: null } },
      withDate.clock.now(),
    );
    await withDate.worker.runOnce();
    const watchA = withDate.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(watchA?.source).toBe("explicit");
    expect(watchA?.until).toBe("2027-01-15");
    expect(watchA?.todoId).toBeNull();
    expect(watchA?.goalId).toBeNull();
    expect(lumiA?.card?.resultIds).toEqual([]);

    const nullUntil = await runChatOutput(async () => ({ ok: true, output: validWatchOutput(null), tokens: 1 }), { start });
    const lumiB = lumiMessage(nullUntil);
    enqueueEvent(
      nullUntil.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumiB!.id, edits: null } },
      nullUntil.clock.now(),
    );
    await nullUntil.worker.runOnce();
    const watchB = nullUntil.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(watchB?.until).toBe(expectedDefaultUntil(start));
    expect(watchB?.nextCheckAt).toBe(expectedNextCheckAt(start));
    const updated = lumiMessage(nullUntil);
    expect(updated?.card?.status).toBe("confirmed");
    expect(updated?.card?.resultIds).toEqual([watchB?.id]);
  });

  it("AC-7: edit 卡 job_done 时 from 来自当前数据而非模型草稿", async () => {
    const todo = makeTodo({ id: "t_editedit0001", date: "2026-12-10", time: "09:00" });
    const boot = bootChat({
      runChat: async () => ({
        ok: true,
        output: validEditTodoOutput(todo.id, { date: "2026-12-20", time: "10:00" }),
        tokens: 1,
      }),
    });
    seedStore(boot.store, { todos: [todo] });
    enqueueChatSend(boot.store, "改时间", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = lumiMessage(boot);
    const data = lumi?.card?.data as { from?: { date: string; time: string }; changes: { date: string } };
    expect(data.from?.date).toBe("2026-12-10");
    expect(data.from?.time).toBe("09:00");
    expect(data.changes.date).toBe("2026-12-20");
    const withFrom = chatOutputSchema.safeParse({
      reply: "改",
      intent: "edit",
      card: {
        kind: "edit",
        target: "todo",
        id: todo.id,
        changes: { date: "2026-12-20" },
        from: { date: "2026-12-10", time: "09:00" },
      },
      autoWatch: null,
    });
    expect(withFrom.success).toBe(false);
  });

  it("AC-8: 确认修改待办 date、time 与 todo_edit 一致并 confirmed", async () => {
    const todoId = "t_editedit0002";
    const todo = makeTodo({ id: todoId, date: "2026-12-10", time: "09:00" });
    const boot = bootChat({
      runChat: async () => ({
        ok: true,
        output: validEditTodoOutput(todoId, { date: "2026-12-20", time: "14:30" }),
        tokens: 1,
      }),
    });
    seedStore(boot.store, { todos: [todo], goals: [makeGoal()] });
    enqueueChatSend(boot.store, "改", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = lumiMessage(boot)!;
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const edited = boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0];

    const viaEdit = bootChat();
    seedStore(viaEdit.store, { todos: [structuredClone(todo)], goals: [makeGoal()] });
    enqueueEvent(
      viaEdit.store,
      { userId: CHAT_USER, type: "todo_edit", payload: { todoId, fields: { date: "2026-12-20", time: "14:30" } } },
      viaEdit.clock.now(),
    );
    await viaEdit.worker.runOnce();
    const direct = viaEdit.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0];

    expect(edited?.date).toBe(direct?.date);
    expect(edited?.time).toBe(direct?.time);
    expect(edited?.lastTouchedAt).toBe(direct?.lastTouchedAt);
    expect(lumiMessage(boot)?.card?.status).toBe("confirmed");
  });

  it("AC-26: 确认修改追踪 query、until;已结束则不改", async () => {
    const activeId = "w_editactive01";
    const endedId = "w_editended001";
    const active = makeWatch({ id: activeId, query: "旧查询", until: "2026-12-20" });
    const ended = makeWatch({
      id: endedId,
      query: "已停",
      status: "ended",
      endReason: "stopped",
      endedAt: ISO,
    });
    const boot = bootChat({
      runChat: async () => ({
        ok: true,
        output: validEditWatchOutput(activeId, { query: "新查询", until: "2027-01-01" }),
        tokens: 1,
      }),
    });
    seedStore(boot.store, { watches: [active, ended] });
    enqueueChatSend(boot.store, "改追踪", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = lumiMessage(boot)!;
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const items = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
    const changed = items.find((item) => item.id === activeId);
    expect(changed?.query).toBe("新查询");
    expect(changed?.until).toBe("2027-01-01");
    expect(changed?.source).toBe("explicit");

    const laterId = "w_editlater001";
    const later = makeWatch({ id: laterId, query: "旧查询", until: "2026-12-20" });
    const bootLater = bootChat({
      runChat: async () => ({
        ok: true,
        output: validEditWatchOutput(laterId, { query: "新查询", until: "2027-01-01" }),
        tokens: 1,
      }),
    });
    seedStore(bootLater.store, { watches: [later] });
    enqueueChatSend(bootLater.store, "改追踪", bootLater.clock.now());
    await bootLater.worker.runOnce();
    await flushMicrotasks();
    await bootLater.worker.runOnce();
    const lumiLater = lumiMessage(bootLater)!;
    expect(lumiLater.card?.status).toBe("pending");
    markWatchEnded(bootLater.store, laterId);
    enqueueEvent(
      bootLater.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumiLater.id, edits: null } },
      bootLater.clock.now(),
    );
    await bootLater.worker.runOnce();
    const held = bootLater.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(held?.query).toBe("旧查询");
    expect(lumiMessage(bootLater)?.card?.status).toBe("pending");

    const boot2 = bootChat({
      runChat: async () => ({
        ok: true,
        output: validEditWatchOutput(endedId, { query: "不应写入", until: "2027-02-02" }),
        tokens: 1,
      }),
    });
    seedStore(boot2.store, { watches: [structuredClone(ended)] });
    enqueueChatSend(boot2.store, "改", boot2.clock.now());
    await boot2.worker.runOnce();
    await flushMicrotasks();
    await boot2.worker.runOnce();
    const stale = boot2.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(stale?.query).toBe("已停");
    expect(lumiMessage(boot2)?.card).toBeNull();
  });

  it("AC-9: 不可改字段或对象不可编辑时确认后数据不变、卡片仍 pending", async () => {
    const repeat = makeTodo({
      id: "t_repeat000001",
      kind: "repeat",
      date: null,
      time: null,
      repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" },
    });
    const boot = bootChat({
      runChat: async () => ({
        ok: true,
        output: validEditTodoOutput(repeat.id, { date: "2026-12-20" }),
        tokens: 1,
      }),
    });
    seedStore(boot.store, { todos: [repeat], goals: [makeGoal()] });
    enqueueChatSend(boot.store, "改", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = lumiMessage(boot)!;
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    expect(boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.date).toBeNull();
    expect(lumiMessage(boot)?.card?.status).toBe("pending");

    const openId = "t_onceopen0001";
    const open = makeTodo({ id: openId, title: "还能改", date: "2026-12-10", time: "09:00" });
    const bootOpen = bootChat({
      runChat: async () => ({
        ok: true,
        output: validEditTodoOutput(openId, { title: "不该写上" }),
        tokens: 1,
      }),
    });
    seedStore(bootOpen.store, { todos: [open], goals: [makeGoal()] });
    enqueueChatSend(bootOpen.store, "改", bootOpen.clock.now());
    await bootOpen.worker.runOnce();
    await flushMicrotasks();
    await bootOpen.worker.runOnce();
    const lumiOpen = lumiMessage(bootOpen)!;
    expect(lumiOpen.card?.status).toBe("pending");
    markTodoDone(bootOpen.store, openId);
    enqueueEvent(
      bootOpen.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumiOpen.id, edits: null } },
      bootOpen.clock.now(),
    );
    await bootOpen.worker.runOnce();
    expect(bootOpen.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.title).toBe("还能改");
    expect(lumiMessage(bootOpen)?.card?.status).toBe("pending");

    const doneId = "t_alreadydone1";
    const done = makeTodo({ id: doneId, title: "已经完成", status: "done", doneAt: ISO });
    const bootDone = bootChat({
      runChat: async () => ({
        ok: true,
        output: validEditTodoOutput(doneId, { title: "不该出卡" }),
        tokens: 1,
      }),
    });
    seedStore(bootDone.store, { todos: [done], goals: [makeGoal()] });
    enqueueChatSend(bootDone.store, "改", bootDone.clock.now());
    await bootDone.worker.runOnce();
    await flushMicrotasks();
    await bootDone.worker.runOnce();
    expect(lumiMessage(bootDone)?.card).toBeNull();
    expect(bootDone.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.title).toBe("已经完成");
  });

  it("回归: todo_edit 可改重复规则;对话修改卡带 repeat 不出卡", async () => {
    const original = { everyMinutes: 60 as const, from: "09:00", to: "18:00", days: "weekdays" as const };
    const next = { everyMinutes: 30 as const, from: "10:00", to: "17:00", days: "everyday" as const };
    const repeat = makeTodo({
      id: "t_repeat000002",
      kind: "repeat",
      date: null,
      time: null,
      remind: "none",
      repeat: original,
    });
    const viaEdit = bootChat();
    seedStore(viaEdit.store, { todos: [structuredClone(repeat)], goals: [makeGoal()] });
    enqueueEvent(
      viaEdit.store,
      { userId: CHAT_USER, type: "todo_edit", payload: { todoId: repeat.id, fields: { repeat: next } } },
      viaEdit.clock.now(),
    );
    await viaEdit.worker.runOnce();
    expect(viaEdit.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.repeat).toEqual(next);

    const boot = bootChat({
      runChat: async () => ({
        ok: true,
        output: {
          reply: "要改重复。",
          intent: "edit",
          card: { kind: "edit", target: "todo", id: repeat.id, changes: { repeat: next } },
          autoWatch: null,
        } as unknown as ChatOutput,
        tokens: 1,
      }),
    });
    seedStore(boot.store, { todos: [structuredClone(repeat)], goals: [makeGoal()] });
    enqueueChatSend(boot.store, "改重复", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    expect(lumiMessage(boot)?.card).toBeNull();
    expect(boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.repeat).toEqual(original);
  });

  it("AC-10: edit 卡 id 不属于用户时 job_done 只写回复不出卡", async () => {
    const boot = bootChat({
      runChat: async () => ({
        ok: true,
        output: validEditTodoOutput("t_deadbeefdead", { title: "假" }),
        tokens: 1,
      }),
    });
    seedStore(boot.store, { todos: [makeTodo()], goals: [makeGoal()] });
    enqueueChatSend(boot.store, "改", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = lumiMessage(boot);
    expect(lumi?.card).toBeNull();
    expect(lumi?.text.length).toBeGreaterThan(0);
  });

  it("AC-11: 确认进展卡写入 context 与两条 once 待办", async () => {
    const boot = bootChat({
      runChat: async () => ({ ok: true, output: validProgressOutput(GOAL_A), tokens: 1 }),
    });
    seedStore(boot.store, { goals: [makeGoal({ id: GOAL_A })] });
    enqueueChatSend(boot.store, "进展", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = lumiMessage(boot)!;
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const goal = boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0];
    const added = goal?.context.find((row) => row.text.includes("一面过了"));
    expect(added?.sourceMessageId).toBe(lumi.id);
    const todos = boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items;
    expect(todos).toHaveLength(2);
    expect(todos.every((row) => row.kind === "once" && row.goalId === GOAL_A)).toBe(true);
    const confirmed = lumiMessage(boot);
    expect(confirmed?.card?.status).toBe("confirmed");
    expect(confirmed?.card?.resultIds).toEqual(todos.map((row) => row.id));
  });

  it("AC-12: context 已满 20 条时删最早一条再追加", async () => {
    const boot = bootChat({
      runChat: async () => ({ ok: true, output: validProgressOutput(GOAL_A), tokens: 1 }),
    });
    seedStore(boot.store, {
      goals: [makeGoal({ id: GOAL_A, context: contextEntries(20) })],
    });
    enqueueChatSend(boot.store, "进展", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = lumiMessage(boot)!;
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const goal = boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0];
    expect(goal?.context).toHaveLength(20);
    expect(goal?.context[0]?.text).toBe("记录1");
    expect(goal?.context[19]?.text).toContain("一面过了");
  });

  it("AC-13: 目标已结束时确认进展卡不改数据", async () => {
    const boot = bootChat({
      runChat: async () => ({ ok: true, output: validProgressOutput(GOAL_A), tokens: 1 }),
    });
    seedStore(boot.store, { goals: [makeGoal({ id: GOAL_A })] });
    enqueueChatSend(boot.store, "进展", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = lumiMessage(boot)!;
    expect(lumi.card?.status).toBe("pending");
    markGoalEnded(boot.store, GOAL_A);
    enqueueEvent(
      boot.store,
      { userId: CHAT_USER, type: "card_confirm", payload: { messageId: lumi.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    expect(boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items).toHaveLength(0);
    expect(boot.store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0]?.context).toHaveLength(0);
    expect(lumiMessage(boot)?.card?.status).toBe("pending");

    const ended = bootChat({
      runChat: async () => ({ ok: true, output: validProgressOutput(GOAL_A), tokens: 1 }),
    });
    seedStore(ended.store, {
      goals: [makeGoal({ id: GOAL_A, status: "achieved", endedAt: ISO })],
    });
    enqueueChatSend(ended.store, "进展", ended.clock.now());
    await ended.worker.runOnce();
    await flushMicrotasks();
    await ended.worker.runOnce();
    expect(lumiMessage(ended)?.card).toBeNull();
    expect(ended.store.read("todos", todosFileSchema, { version: 1, items: [] }).items).toHaveLength(0);
  });

  it("AC-14: 合格 autoWatch 新建 auto 追踪并多一条告知消息", async () => {
    const start = new Date(2026, 11, 12, 8, 0, 0);
    const boot = bootChat({
      start,
      runChat: async () => ({ ok: true, output: answerWithAutoWatch(), tokens: 1 }),
    });
    seedStore(boot.store, { goals: [makeGoal()], todos: [makeTodo()] });
    enqueueChatSend(boot.store, "聊聊", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const watches = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
    expect(watches).toHaveLength(1);
    expect(watches[0]?.source).toBe("auto");
    expect(watches[0]?.reason).toBe("和面试准备有关");
    expect(watches[0]?.until).toBe(expectedDefaultUntil(start));
    expect(watches[0]?.nextCheckAt).toBe(expectedNextCheckAt(start));
    const lumi = boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.filter((m) => m.role === "lumi");
    const inform = lumi.find((m) => m.text === "我会顺便追踪这件事。");
    expect(inform?.card?.kind).toBe("auto_watch");
    expect(inform?.card?.resultIds).toEqual([watches[0]?.id]);
  });

  it("AC-15: 三道闸阻止 autoWatch 时不新建追踪、不写告知、stderr 有 JSON 原因", async () => {
    const rules: Rules = {
      ...DEFAULT_RULES,
      watch: { ...DEFAULT_RULES.watch, autoMax: 1 },
    };
    const stderr: string[] = [];
    const start = new Date(2026, 11, 12, 9, 0, 0);
  const baseWatch = makeWatch({
      id: "w_autoblock001",
      source: "auto",
      reason: "已有",
      query: "已有追踪",
      todoId: null,
      goalId: null,
    });
    const cases: Array<{ name: string; runChat: ChatBootOptions["runChat"] }> = [
      {
        name: "autoMax",
        runChat: async () => ({ ok: true, output: answerWithAutoWatch(), tokens: 1 }),
      },
      {
        name: "blocked category",
        runChat: async () => ({ ok: true, output: answerWithAutoWatch({ category: "health" }), tokens: 1 }),
      },
      {
        name: "duplicate query",
        runChat: async () => ({ ok: true, output: answerWithAutoWatch({ query: "  DuP Query  " }), tokens: 1 }),
      },
    ];
    for (const row of cases) {
      stderr.length = 0;
      const boot = bootChat({ start, rules, stderr: (line) => stderr.push(line), runChat: row.runChat });
      const watches = row.name === "autoMax" ? [baseWatch] : [makeWatch({ ...baseWatch, query: "dup query" })];
      seedStore(boot.store, { goals: [makeGoal()], todos: [makeTodo()], watches });
      enqueueChatSend(boot.store, "聊", boot.clock.now());
      await boot.worker.runOnce();
      await flushMicrotasks();
      await boot.worker.runOnce();
      expect(boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toHaveLength(watches.length);
      const inform = boot.store
        .read("messages", messagesFileSchema, { version: 1, items: [] })
        .items.some((m) => m.text === "我会顺便追踪这件事。");
      expect(inform).toBe(false);
      expect(stderr.join("")).toMatch(/"reason"/);
    }
  });

  it("AC-16: autoWatch 关联校验 todoId 优先于 goalId", async () => {
    const todoId = "t_todotodo0001";
    const boot = bootChat({
      runChat: async () => ({
        ok: true,
        output: answerWithAutoWatch({ todoId: "t_deadbeefdead", goalId: GOAL_A }),
        tokens: 1,
      }),
    });
    seedStore(boot.store, { goals: [makeGoal()], todos: [makeTodo({ id: todoId })] });
    enqueueChatSend(boot.store, "聊", boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    let watch = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(watch?.todoId).toBeNull();
    expect(watch?.goalId).toBe(GOAL_A);

    const both = bootChat({
      runChat: async () => ({
        ok: true,
        output: answerWithAutoWatch({ todoId, goalId: GOAL_A }),
        tokens: 1,
      }),
    });
    seedStore(both.store, { goals: [makeGoal()], todos: [makeTodo({ id: todoId })] });
    enqueueChatSend(both.store, "聊", both.clock.now());
    await both.worker.runOnce();
    await flushMicrotasks();
    await both.worker.runOnce();
    watch = both.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(watch?.todoId).toBe(todoId);
    expect(watch?.goalId).toBeNull();
  });
});