import { describe, expect, it } from "vitest";
import { chatOutputSchema, type ChatOutput } from "../../src/schemas/chat.js";
import { goalsFileSchema, materialsFileSchema, messagesFileSchema, todosFileSchema, watchesFileSchema } from "../../src/schemas/index.js";
import { CHAT_USER, GOAL_A, bootChat, enqueueChatSend, enqueueEvent, makeGoal, makeTodo, seedStore } from "../helpers/chat-harness.js";
import { answerWithAutoWatch, makeWatch, validProgressOutput, validWatchOutput } from "../helpers/chat-more-harness.js";
import { steps } from "../helpers/does-harness.js";
import {
  NEWS_CARD_ID, NEWS_REPORT_ID, TODO_NOTE, bootNewsChat, briefWithSources, enqueueNewsChatSend, noteTodo, seedNoteWorkerStore, validNoteOutput,
} from "../helpers/news-note-harness.js";
import { getRequest, hostHeader, originHeader, postForm } from "./helpers/harness.js";

const EMPTY = { version: 1 as const, items: [] };
const ISO = "2026-12-12T00:30:00.000Z";
const TODO = "t_todotodo0001";
type Boot = Pick<ReturnType<typeof bootChat>, "store" | "worker" | "handler" | "clock" | "port" | "csrfToken">;

const messages = (app: Boot) => app.store.read("messages", messagesFileSchema, EMPTY).items;
const watches = (app: Boot) => app.store.read("watches", watchesFileSchema, EMPTY).items;
const page = async (app: Boot, path = "/chat"): Promise<string> => {
  const { body } = await app.handler(getRequest(path, {}, app.port));
  return body.slice(body.indexOf("<main"));
};

async function settle(app: Boot): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    await app.worker.runOnce();
    await new Promise((resolve) => setImmediate(resolve));
  }
}

let nonces = 0;
async function post(app: Boot, path: string, fields: Record<string, string> = {}): Promise<number> {
  nonces += 1;
  const sent = app.handler(postForm(path, { csrf: app.csrfToken, nonce: `full${String(nonces).padStart(8, "0")}`, ...fields }, { host: hostHeader(app.port), origin: originHeader(app.port) }, app.port));
  await settle(app);
  return (await sent).status;
}

function boot(answers: ChatOutput[]) {
  const random = steps();
  const app = bootChat({ random, runChat: async () => ({ ok: true, output: chatOutputSchema.parse(answers.shift()), tokens: 1 }) });
  return {
    ...app,
    async say(text: string): Promise<void> {
      enqueueChatSend(app.store, text, app.clock.now(), random);
      await settle(app);
    },
    async confirm(messageId: string): Promise<void> {
      enqueueEvent(app.store, { userId: CHAT_USER, type: "card_confirm", payload: { messageId, edits: null } }, app.clock.now(), random);
      await settle(app);
    },
  };
}

const autos = (count: number) => Array.from({ length: count }, (_, index) =>
  makeWatch({ id: `w_auto${String(index).padStart(8, "0")}`, query: `自动 ${String(index)}`, source: "auto", reason: "顺便", until: null }));

describe("P-78 自动添加的追踪满 20 条", () => {
  const full = (answers: ChatOutput[]) => {
    const app = boot(answers);
    seedStore(app.store, { goals: [makeGoal()], todos: [makeTodo({ id: TODO })], watches: autos(20) });
    return app;
  };

  it("AC-1: 说出这条先没盯、已经有几条，不悄悄丢；这时还没有加", async () => {
    const app = full([answerWithAutoWatch({ todoId: TODO, goalId: null })]);
    await app.say("下周面试");
    expect(messages(app).at(-1)?.text).toContain("这条先没盯：自动添加的追踪已经有 20 条了");
    expect(watches(app)).toHaveLength(20);
    const html = await page(app);
    expect(html).toContain("竞品招聘动态");
    expect(html).toContain("开始追踪");
  });

  it("AC-2: 点「开始追踪」就盯上，算你自己加的，不占那 20 条，还挂在原来那件待办下", async () => {
    const app = full([answerWithAutoWatch({ todoId: TODO, goalId: null })]);
    await app.say("下周面试");
    await app.confirm(messages(app).at(-1)?.id ?? "");
    const added = watches(app).at(-1);
    expect(watches(app)).toHaveLength(21);
    expect(added).toMatchObject({ query: "竞品招聘动态", todoId: TODO, source: "with_todo", status: "active" });
    expect(watches(app).filter((watch) => watch.source === "auto")).toHaveLength(20);
    expect(messages(app).at(-1)?.card).toMatchObject({ status: "confirmed", resultIds: [added?.id] });
  });

  it("AC-2: 挂在目标下的也不丢；待办后来删了就单独盯", async () => {
    const app = full([answerWithAutoWatch({ todoId: null, goalId: GOAL_A }), answerWithAutoWatch({ query: "另一家的招聘", todoId: TODO, goalId: null })]);
    await app.say("盯目标");
    await app.confirm(messages(app).at(-1)?.id ?? "");
    expect(watches(app).at(-1)).toMatchObject({ source: "explicit", goalId: GOAL_A, todoId: null });
    await app.say("还有一家");
    const card = messages(app).at(-1)?.id ?? "";
    app.store.write("todos", todosFileSchema, { version: 1, items: [makeTodo({ id: TODO, status: "deleted", deletedAt: ISO })] });
    await app.confirm(card);
    expect(watches(app).at(-1)).toMatchObject({ query: "另一家的招聘", source: "explicit", goalId: null, todoId: null });
  });

  it("AC-2: 说「盯着」照样能加", async () => {
    const app = full([answerWithAutoWatch({ todoId: TODO, goalId: null }), validWatchOutput()]);
    await app.say("下周面试");
    await app.say("盯着");
    await app.confirm(messages(app).at(-1)?.id ?? "");
    expect(watches(app)).toHaveLength(21);
    expect(watches(app).at(-1)?.source).toBe("explicit");
  });

  it("AC-3: 本来就不该自动盯的、已经在盯的，满了也不提", async () => {
    const app = full([answerWithAutoWatch({ category: "health" }), answerWithAutoWatch({ query: "自动 3" })]);
    await app.say("体检");
    await app.say("那件");
    expect(messages(app).some((item) => item.text.includes("先没盯"))).toBe(false);
  });

  it("AC-2: 追踪页有地方加一条", async () => {
    const app = full([]);
    expect(await page(app, "/watches")).toMatch(/<a [^>]*href="\/chat"[^>]*>\+ 添加追踪<\/a>/);
  });
});

const entries = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: `k_${String(index).padStart(12, "0")}`, label: "情况", text: `记录${String(index)}`, sourceMessageId: null, updatedAt: ISO,
}));

describe("P-78 目标情况满 20 条", () => {
  const goalOf = (app: Boot) => app.store.read("goals", goalsFileSchema, EMPTY).items[0];

  it("AC-4: 点「记下」一条都不删，说清满了，链到能去掉的地方；待办也先不加", async () => {
    const app = boot([validProgressOutput(GOAL_A)]);
    seedStore(app.store, { goals: [makeGoal({ context: entries(20) })] });
    await app.say("一面过了");
    const id = messages(app).at(-1)?.id ?? "";
    await app.confirm(id);
    expect(goalOf(app)?.context.map((item) => item.text)).toEqual(entries(20).map((item) => item.text));
    expect(app.store.read("todos", todosFileSchema, EMPTY).items).toEqual([]);
    const html = await page(app);
    expect(html).toContain("目标情况已经有 20 条，先去掉一条再记。");
    expect(html).toContain(`href="/goals/${GOAL_A}?dialog=edit:${GOAL_A}"`);
    expect(messages(app).at(-1)?.card?.status).toBe("pending");
    expect(await page(app, `/goals/${GOAL_A}?dialog=edit:${GOAL_A}`)).toContain("记录0");
  });

  it("AC-4: 去掉一条以后，那句话不见了，同一张卡能记下", async () => {
    const app = boot([validProgressOutput(GOAL_A)]);
    seedStore(app.store, { goals: [makeGoal({ context: entries(20) })] });
    await app.say("一面过了");
    app.store.write("goals", goalsFileSchema, { version: 1, items: [makeGoal({ context: entries(20).slice(1) })] });
    expect(await page(app)).not.toContain("目标情况已经有");
    await app.confirm(messages(app).at(-1)?.id ?? "");
    expect(goalOf(app)?.context).toHaveLength(20);
    expect(goalOf(app)?.context.at(-1)?.text).toBe("一面过了，二面 12月18日");
  });
});

describe("P-78 速览的补充满 10 条", () => {
  const notes = (count: number) => Array.from({ length: count }, (_, index) => ({ text: `补充${String(index)}`, sourceIds: [index === 0 ? "s2" : "s1"] }));
  const brief = (app: Boot) => app.store.read("materials", materialsFileSchema, EMPTY).items[0];
  const texts = (app: Boot): string[] => {
    const content = brief(app)?.content;
    return content?.type === "brief" ? (content.notes ?? []).map((note) => note.text) : [];
  };

  async function full(count = 10, more: Parameters<typeof briefWithSources>[1] = {}) {
    const random = steps();
    const app = bootNewsChat({ random, runChat: async () => ({ ok: true, output: validNoteOutput(TODO_NOTE), tokens: 1 }) });
    seedNoteWorkerStore(app.store, { todo: noteTodo(), materials: [briefWithSources(TODO_NOTE, { notes: notes(count), ...more })] });
    enqueueNewsChatSend(app.store, "记进速览", NEWS_REPORT_ID, NEWS_CARD_ID, app.clock.now(), random);
    await settle(app);
    return { app, card: messages(app).at(-1)?.id ?? "" };
  }

  it("AC-5: 一条都不删，说清满了，链到这件待办的补充", async () => {
    const { app, card } = await full();
    await post(app, `/cards/${card}/confirm`);
    expect(texts(app)).toEqual(notes(10).map((note) => note.text));
    const html = await page(app);
    expect(html).toContain("速览的补充已经有 10 条，先去掉一条再写。");
    expect(html).toContain(`href="/todos/${TODO_NOTE}#notes"`);
    expect(messages(app).at(-1)?.card?.status).toBe("pending");
  });

  it("AC-6: 补充能一条条去掉，要再确认；去掉后同一张卡能写进去", async () => {
    const { app, card } = await full();
    const detail = await page(app, `/todos/${TODO_NOTE}`);
    expect(detail).toContain('id="notes"');
    expect(detail).toContain(`href="/todos/${TODO_NOTE}?dialog=note:0"`);
    const asked = await page(app, `/todos/${TODO_NOTE}?dialog=note:0`);
    expect(asked).toContain("去掉这条补充");
    expect(asked).toContain("补充0");
    expect(texts(app)).toHaveLength(10);
    expect(await post(app, `/todos/${TODO_NOTE}/note`, { at: "0", text: "补充0" })).toBe(303);
    expect(texts(app)).toEqual(notes(10).slice(1).map((note) => note.text));
    // 只有它用到的来源也一起去掉，别的还在
    expect(brief(app)?.sources.map((source) => source.id)).toEqual(["s1", "s3"]);
    expect(await page(app)).not.toContain("速览的补充已经有");
    await post(app, `/cards/${card}/confirm`);
    expect(texts(app)).toHaveLength(10);
    expect(messages(app).at(-1)?.card?.status).toBe("confirmed");
  });

  it("AC-6: 位置对不上原文就不动；最后一条、又没有别的内容，整份速览去掉", async () => {
    const { app } = await full(2, { recent: [] });
    await post(app, `/todos/${TODO_NOTE}/note`, { at: "1", text: "补充0" });
    expect(texts(app)).toHaveLength(2);
    await post(app, `/todos/${TODO_NOTE}/note`, { at: "0", text: "补充0" });
    await post(app, `/todos/${TODO_NOTE}/note`, { at: "0", text: "补充1" });
    expect(brief(app)).toBeUndefined();
    expect(await page(app, `/todos/${TODO_NOTE}`)).not.toContain('id="notes"');
  });
});
