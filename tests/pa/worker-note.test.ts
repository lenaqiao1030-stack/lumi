import { afterEach, describe, expect, it } from "vitest";
import {
  materialsFileSchema,
  messagesFileSchema,
  suggestionsFileSchema,
  todosFileSchema,
} from "../../src/schemas/index.js";
import { enqueueEvent, flushMicrotasks, makeMessage } from "../helpers/chat-harness.js";
import {
  NEWS_CARD_ID,
  NEWS_REPORT_ID,
  TODO_NOTE,
  bootNewsChat,
  briefWithSources,
  enqueueNewsChatSend,
  makeNoteLumiMessage,
  newsMessageContextId,
  noteTodo,
  sampleNewsReport,
  seedNoteWorkerStore,
  validNoteOutput,
} from "../helpers/news-note-harness.js";
type BriefNotes = { text: string; sourceIds: string[] }[];

function briefNotes(material: { content: { type: string } } | undefined): BriefNotes | undefined {
  if (material?.content.type !== "brief") return undefined;
  return (material.content as { notes?: BriefNotes }).notes;
}

const running: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of running) worker.stop();
  running.length = 0;
});

function start(boot: ReturnType<typeof bootNewsChat>) {
  boot.worker.start();
  running.push(boot.worker);
  return boot;
}

describe("pa worker note", () => {
  it("AC-8: 合格新闻上下文下 note 卡 pending 且 newsId 等于消息上下文编号", async () => {
    const boot = start(
      bootNewsChat({
        runChat: async () => ({ ok: true, output: validNoteOutput(TODO_NOTE), tokens: 2 }),
      }),
    );
    seedNoteWorkerStore(boot.store);
    enqueueNewsChatSend(boot.store, "有没有用", NEWS_REPORT_ID, NEWS_CARD_ID, boot.clock.now());
    await boot.worker.runOnce();
    await flushMicrotasks();
    await boot.worker.runOnce();
    const lumi = boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.find((m) => m.role === "lumi");
    expect(lumi?.card?.kind).toBe("note");
    expect(lumi?.card?.status).toBe("pending");
    const data = lumi?.card?.data as { todoId?: string; text?: string; newsId?: string };
    expect(data.newsId).toBe(newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID));
    expect(data.todoId).toBe(TODO_NOTE);
  });

  it("AC-9: 无新闻上下文、todoId 不存在、已完成或重复待办时 card 为 null", async () => {
    const cases: Array<() => ReturnType<typeof bootNewsChat>> = [
      () =>
        bootNewsChat({
          runChat: async () => ({ ok: true, output: validNoteOutput(TODO_NOTE), tokens: 1 }),
        }),
      () =>
        bootNewsChat({
          runChat: async () => ({ ok: true, output: validNoteOutput("t_deadbeefdead"), tokens: 1 }),
        }),
    ];
    for (const makeBoot of cases) {
      const boot = start(makeBoot());
      seedNoteWorkerStore(boot.store);
      enqueueEvent(
        boot.store,
        { userId: "me", type: "chat_send", payload: { text: "话", context: null } },
        boot.clock.now(),
      );
      await boot.worker.runOnce();
      await flushMicrotasks();
      await boot.worker.runOnce();
      const lumi = boot.store
        .read("messages", messagesFileSchema, { version: 1, items: [] })
        .items.find((m) => m.role === "lumi");
      expect(lumi?.card).toBeNull();
    }

    const doneBoot = start(
      bootNewsChat({
        runChat: async () => ({ ok: true, output: validNoteOutput(TODO_NOTE), tokens: 1 }),
      }),
    );
    seedNoteWorkerStore(doneBoot.store, {
      todo: noteTodo({ status: "done", doneAt: "2026-12-16T08:00:00.000Z" }),
    });
    enqueueNewsChatSend(doneBoot.store, "话", NEWS_REPORT_ID, NEWS_CARD_ID, doneBoot.clock.now());
    await doneBoot.worker.runOnce();
    await flushMicrotasks();
    await doneBoot.worker.runOnce();
    expect(
      doneBoot.store
        .read("messages", messagesFileSchema, { version: 1, items: [] })
        .items.find((m) => m.role === "lumi")?.card,
    ).toBeNull();

    const repeatBoot = start(
      bootNewsChat({
        runChat: async () => ({ ok: true, output: validNoteOutput(TODO_NOTE), tokens: 1 }),
      }),
    );
    const repeat = noteTodo({
      id: "t_repeatnote01",
      kind: "repeat",
      date: null,
      time: null,
      remind: "none",
      repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "weekdays" },
      repeatLog: null,
    });
    seedNoteWorkerStore(repeatBoot.store, { todo: repeat });
    enqueueNewsChatSend(repeatBoot.store, "话", NEWS_REPORT_ID, NEWS_CARD_ID, repeatBoot.clock.now());
    await repeatBoot.worker.runOnce();
    await flushMicrotasks();
    await repeatBoot.worker.runOnce();
    expect(
      repeatBoot.store
        .read("messages", messagesFileSchema, { version: 1, items: [] })
        .items.find((m) => m.role === "lumi")?.card,
    ).toBeNull();
  });

  it("AC-10: 确认 note 卡时追加 notes 与来源且不改 recent、questions 与 todos", async () => {
    const boot = start(bootNewsChat({ reports: new Map([[NEWS_REPORT_ID, sampleNewsReport()]]) }));
    const existing = briefWithSources(TODO_NOTE);
    seedNoteWorkerStore(boot.store, { materials: [existing] });
    const beforeTodos = boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items;
    const message = makeNoteLumiMessage({
      todoId: TODO_NOTE,
      text: "代理产品问答要准备",
      newsId: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID),
    });
    boot.store.write("messages", messagesFileSchema, {
      version: 1,
      items: [
        makeMessage({
          id: "c_usernote0001",
          text: "有没有用",
          context: { kind: "news", id: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID) },
        }),
        message,
      ],
    });
    enqueueEvent(
      boot.store,
      { userId: "me", type: "card_confirm", payload: { messageId: message.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const material = boot.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items[0];
    expect(material?.content.type).toBe("brief");
    if (material?.content.type !== "brief") return;
    expect(material.content.recent).toEqual(existing.content.type === "brief" ? existing.content.recent : []);
    expect(material.content.questions).toEqual(existing.content.type === "brief" ? existing.content.questions : []);
    expect(briefNotes(material)?.[0]?.text).toBe("代理产品问答要准备");
    expect(briefNotes(material)?.[0]?.sourceIds).toEqual(["s4"]);
    expect(material.sources.find((s) => s.id === "s4")?.url).toBe("https://news.example.com/agent");
    expect(boot.store.read("todos", todosFileSchema, { version: 1, items: [] }).items).toEqual(beforeTodos);
    const updated = boot.store
      .read("messages", messagesFileSchema, { version: 1, items: [] })
      .items.find((m) => m.id === message.id);
    expect(updated?.card?.status).toBe("confirmed");
    expect(updated?.card?.resultIds).toEqual([existing.id]);
  });

  it("AC-11: 已有 10 条 notes 时再确认一条，一条都不删，卡片还等着（P-78）", async () => {
    const boot = start(bootNewsChat());
    const oldest = "最旧的一条";
    const notes = [
      ...Array.from({ length: 9 }, (_, index) => ({
        text: `较新${index + 1}`,
        sourceIds: ["s1"],
      })),
      { text: oldest, sourceIds: ["s1"] },
    ];
    const existing = briefWithSources(TODO_NOTE, { notes, recent: [] });
    seedNoteWorkerStore(boot.store, { materials: [existing] });
    const message = makeNoteLumiMessage({
      id: "c_notelumi0011",
      todoId: TODO_NOTE,
      text: "新来的第 11 条",
      newsId: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID),
    });
    boot.store.write("messages", messagesFileSchema, { version: 1, items: [message] });
    enqueueEvent(
      boot.store,
      { userId: "me", type: "card_confirm", payload: { messageId: message.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const material = boot.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items[0];
    if (material?.content.type !== "brief") throw new Error("缺少速览");
    expect(briefNotes(material)).toHaveLength(10);
    expect(briefNotes(material)?.[0]?.text).toBe("较新1");
    expect(briefNotes(material)?.at(-1)?.text).toBe(oldest);
    expect(boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items[0]?.card?.status).toBe("pending");
  });

  it("AC-12: 还没有速览时确认会新建 notes-only 速览且不出 ready 卡", async () => {
    const boot = start(bootNewsChat());
    seedNoteWorkerStore(boot.store);
    const message = makeNoteLumiMessage({
      id: "c_notelumi0012",
      todoId: TODO_NOTE,
      text: "先记一句",
      newsId: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID),
    });
    boot.store.write("messages", messagesFileSchema, { version: 1, items: [message] });
    enqueueEvent(
      boot.store,
      { userId: "me", type: "card_confirm", payload: { messageId: message.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    const materials = boot.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items;
    expect(materials).toHaveLength(1);
    expect(materials[0]?.content.type).toBe("brief");
    if (materials[0]?.content.type !== "brief") return;
    expect(materials[0].content.recent).toEqual([]);
    expect(briefNotes(materials[0])).toHaveLength(1);
    expect(materials[0].sources[0]?.id).toBe("s1");
    const ready = boot.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    expect(ready).toHaveLength(0);
  });

  it("AC-13: 确认前待办已完成或新闻读不到时数据不变且仍 pending;decline 不改数据", async () => {
    const boot = start(bootNewsChat({ reports: new Map() }));
    const existing = briefWithSources(TODO_NOTE);
    seedNoteWorkerStore(boot.store, { materials: [existing], todo: noteTodo({ status: "done", doneAt: "2026-12-16T08:00:00.000Z" }) });
    const pending = makeNoteLumiMessage({
      id: "c_notelumi0013",
      todoId: TODO_NOTE,
      text: "应失败",
      newsId: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID),
    });
    boot.store.write("messages", messagesFileSchema, { version: 1, items: [pending] });
    const before = boot.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items;
    enqueueEvent(
      boot.store,
      { userId: "me", type: "card_confirm", payload: { messageId: pending.id, edits: null } },
      boot.clock.now(),
    );
    await boot.worker.runOnce();
    expect(boot.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items).toEqual(before);
    expect(
      boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.find((m) => m.id === pending.id)?.card
        ?.status,
    ).toBe("pending");

    const declineBoot = start(bootNewsChat());
    seedNoteWorkerStore(declineBoot.store, { materials: [existing] });
    const card = makeNoteLumiMessage({
      id: "c_notelumi0014",
      todoId: TODO_NOTE,
      text: "不用写",
      newsId: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID),
    });
    declineBoot.store.write("messages", messagesFileSchema, { version: 1, items: [card] });
    enqueueEvent(
      declineBoot.store,
      { userId: "me", type: "card_decline", payload: { messageId: card.id } },
      declineBoot.clock.now(),
    );
    await declineBoot.worker.runOnce();
    expect(declineBoot.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items).toEqual([existing]);
    expect(
      declineBoot.store
        .read("messages", messagesFileSchema, { version: 1, items: [] })
        .items.find((m) => m.id === card.id)?.card?.status,
    ).toBe("declined");
  });

  it("AC-14: 同一张 note 卡确认两次只写一次", async () => {
    const boot = start(bootNewsChat());
    seedNoteWorkerStore(boot.store);
    const message = makeNoteLumiMessage({
      id: "c_notelumi0015",
      todoId: TODO_NOTE,
      text: "只写一次",
      newsId: newsMessageContextId(NEWS_REPORT_ID, NEWS_CARD_ID),
    });
    boot.store.write("messages", messagesFileSchema, { version: 1, items: [message] });
    const payload = { userId: "me" as const, type: "card_confirm" as const, payload: { messageId: message.id, edits: null } };
    enqueueEvent(boot.store, payload, boot.clock.now());
    await boot.worker.runOnce();
    const firstMaterial = boot.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items[0];
    const firstNotes = briefNotes(firstMaterial);
    enqueueEvent(boot.store, payload, boot.clock.now());
    await boot.worker.runOnce();
    const material = boot.store.read("materials", materialsFileSchema, { version: 1, items: [] }).items[0];
    if (material?.content.type !== "brief") throw new Error("缺少速览");
    expect(briefNotes(material)).toEqual(firstNotes);
    expect(briefNotes(material)).toHaveLength(1);
  });
});