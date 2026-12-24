import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  eventsFileSchema,
  goalsFileSchema,
  jobsFileSchema,
  messagesFileSchema,
  todosFileSchema,
  watchesFileSchema,
} from "../../src/schemas/index.js";
import {
  GOAL_A,
  bootChat,
  makeGoal,
  makeMessage,
  makeTodo,
  seedStore,
} from "../helpers/chat-harness.js";
import { makeWatch, postChatForm, postWatchRemove } from "../helpers/chat-more-harness.js";
import { getRequest, hostHeader, originHeader, postForm } from "./helpers/harness.js";

const running: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of running) worker.stop();
  running.length = 0;
});

function bootServer() {
  const boot = bootChat({ start: new Date(2026, 11, 14, 9, 0, 0) });
  boot.worker.start();
  running.push(boot.worker);
  return boot;
}

describe("server chat more", () => {
  it("AC-3: 合格 ctx 显示上下文条;非法或不存在的不显示", async () => {
    const boot = bootServer();
    const todo = makeTodo({ id: "t_ctxctx000001", title: "上下文待办" });
    seedStore(boot.store, { todos: [todo], goals: [makeGoal()] });
    const ok = await boot.handler(getRequest(`/chat?ctx=todo:${todo.id}`, {}, boot.port));
    expect(ok.body).toContain("关于「上下文待办」");
    expect(ok.body).toContain('href="/chat"');
    expect(ok.body).toContain('name="ctx"');
    expect(ok.body).toContain(`value="todo:${todo.id}"`);
    const missing = await boot.handler(getRequest("/chat?ctx=todo:t_deadbeefdead", {}, boot.port));
    expect(missing.body).not.toContain("关于「");
    const bad = await boot.handler(getRequest("/chat?ctx=abc", {}, boot.port));
    expect(bad.body).not.toContain("关于「");
    const missingReport = await boot.handler(getRequest("/chat?ctx=news:2020-01-01-ai:c1", {}, boot.port));
    expect(missingReport.body).not.toContain("关于「");
    const badNews = await boot.handler(getRequest("/chat?ctx=news:x", {}, boot.port));
    expect(badNews.body).not.toContain("关于「");
  });

  it("AC-4: POST /chat 合格 ctx 入队并跳回带 ctx;不合格按无上下文", async () => {
    const boot = bootServer();
    const todo = makeTodo({ id: "t_ctxctx000002", title: "发送待办" });
    seedStore(boot.store, { todos: [todo], goals: [makeGoal()] });
    const ok = await postChatForm(boot.handler, boot.port, boot.csrfToken, {
      text: "你好",
      ctx: `todo:${todo.id}`,
    });
    expect(ok.status).toBe(303);
    expect(ok.headers.location).toBe(`/chat?ctx=todo:${todo.id}`);
    const event = boot.store.read("events", eventsFileSchema, { version: 1, items: [] }).items.find((row) => row.type === "chat_send");
    expect(event?.payload).toEqual({ text: "你好", context: { kind: "todo", id: todo.id } });
    const user = boot.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.find((row) => row.role === "user");
    expect(user?.context).toEqual({ kind: "todo", id: todo.id });

    const invalidBoot = bootServer();
    const bad = await postChatForm(invalidBoot.handler, invalidBoot.port, invalidBoot.csrfToken, {
      text: "你好",
      ctx: "todo:t_deadbeefdead",
    });
    expect(bad.headers.location).toBe("/chat");
    const ignored = invalidBoot.store
      .read("events", eventsFileSchema, { version: 1, items: [] })
      .items.find((row) => row.type === "chat_send");
    expect(ignored?.payload).toEqual({ text: "你好", context: null });
  });

  it("AC-18: POST /watches/:id/remove 结束追踪并带撤销;5 秒内可恢复", async () => {
    const boot = bootServer();
    const watch = makeWatch({ id: "w_remove000001", source: "auto", reason: "自动", query: "移除测试" });
    seedStore(boot.store, { watches: [watch] });
    const removed = await postWatchRemove(boot.handler, boot.port, boot.csrfToken, watch.id, "/");
    expect(removed.status).toBe(303);
    expect(removed.headers.location).toContain("undo=");
    const page = await boot.handler(getRequest(removed.headers.location ?? "/", {}, boot.port));
    expect(page.body).toContain("已移除「移除测试」");
    expect(page.body).toContain("撤销");
    await boot.worker.runOnce();
    const ended = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(ended?.status).toBe("ended");
    expect(ended?.endReason).toBe("removed");
    const undoMatch = /undo=(u_[a-z0-9]{12})/.exec(removed.headers.location ?? "");
    expect(undoMatch).not.toBeNull();
    const undoId = undoMatch![1]!;
    const undo = await boot.handler(
      postForm(`/undo/${undoId}`, { csrf: boot.csrfToken, nonce: "und123456789" }, { host: hostHeader(boot.port), origin: originHeader(boot.port) }, boot.port),
    );
    expect(undo.status).toBe(303);
    await boot.worker.runOnce();
    const restored = boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(restored?.status).toBe("active");
    expect(restored?.endReason).toBeNull();
  });

  it("AC-19: 移除不存在或已结束的追踪不改数据", async () => {
    const boot = bootServer();
    const ended = makeWatch({
      id: "w_remove000002",
      status: "ended",
      endReason: "stopped",
      endedAt: "2026-12-01T00:00:00.000Z",
    });
    seedStore(boot.store, { watches: [ended] });
    const before = structuredClone(boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items);
    await postWatchRemove(boot.handler, boot.port, boot.csrfToken, ended.id, "/");
    await boot.worker.runOnce();
    expect(boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toEqual(before);
    await postWatchRemove(boot.handler, boot.port, boot.csrfToken, "w_deadbeefdead", "/");
    await boot.worker.runOnce();
    expect(boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toEqual(before);
  });

  it("AC-20: 自动添加告知 active 显示移除;结束后显示已移除", async () => {
    const boot = bootServer();
    const activeId = "w_autowatch001";
    const endedId = "w_autowatch002";
    seedStore(boot.store, {
      watches: [
        makeWatch({ id: activeId, source: "auto", reason: "相关", query: "活跃追踪" }),
        makeWatch({
          id: endedId,
          source: "auto",
          reason: "相关",
          query: "结束追踪",
          status: "ended",
          endReason: "removed",
          endedAt: "2026-12-01T00:00:00.000Z",
        }),
      ],
      messages: [
        makeMessage({
          role: "lumi",
          text: "我会顺便追踪这件事。",
          card: {
            kind: "auto_watch",
            status: "confirmed",
            data: { query: "活跃追踪", reason: "相关" },
            resultIds: [activeId],
          },
        }),
        makeMessage({
          id: "c_lumi00000002",
          role: "lumi",
          text: "我会顺便追踪这件事。",
          card: {
            kind: "auto_watch",
            status: "confirmed",
            data: { query: "结束追踪", reason: "相关" },
            resultIds: [endedId],
          },
        }),
      ],
    });
    const page = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(page.body).toContain(`action="/watches/${activeId}/remove"`);
    expect(page.body).toContain("移除");
    expect(page.body).toContain("已移除");
    expect(page.body).not.toContain(`action="/watches/${endedId}/remove"`);
  });

  it("AC-21: 完成挂在 active 目标下的待办后跳回含 ask;无目标不含", async () => {
    const boot = bootServer();
    boot.store.write("goals", goalsFileSchema, JSON.parse(readFileSync("demo/p05-data/goals.json", "utf8")));
    boot.store.write("todos", todosFileSchema, JSON.parse(readFileSync("demo/p05-data/todos.json", "utf8")));
    const withGoal = await boot.handler(
      postForm(`/todos/t_p05todo00001/done`, { csrf: boot.csrfToken, nonce: "done00000001" }, {}, boot.port),
    );
    expect(withGoal.headers.location).toContain("ask=t_p05todo00001");
    const noGoal = await boot.handler(
      postForm(`/todos/t_p05todo00004/done`, { csrf: boot.csrfToken, nonce: "done00000002" }, {}, boot.port),
    );
    expect(noGoal.headers.location ?? "").not.toContain("ask=");
  });

  it("AC-22: ask 条仅在待办已完成且目标仍 active 时出现", async () => {
    const boot = bootServer();
    const todo = makeTodo({
      id: "t_askask000001",
      title: "面试",
      status: "done",
      doneAt: "2026-12-14T09:00:00.000Z",
      goalId: GOAL_A,
    });
    seedStore(boot.store, { todos: [todo], goals: [makeGoal({ id: GOAL_A, status: "active" })] });
    const shown = await boot.handler(getRequest(`/?undo=u_dummy000001&ask=${todo.id}`, {}, boot.port));
    expect(shown.body).toContain("怎么样了？");
    expect(shown.body).toContain('action="/chat"');
    expect(shown.body).toContain(`name="ctx"`);
    expect(shown.body).toContain(`value="goal:${GOAL_A}"`);
    expect(shown.body).toContain("发送");
    expect(shown.body).toContain("跳过");

    const openTodo = makeTodo({ id: "t_askask000002", status: "open", goalId: GOAL_A });
    seedStore(boot.store, { todos: [openTodo], goals: [makeGoal({ id: GOAL_A })] });
    const hiddenOpen = await boot.handler(getRequest(`/?ask=${openTodo.id}`, {}, boot.port));
    expect(hiddenOpen.body).not.toContain("怎么样了？");
  });

  it("AC-23: 从怎么样了发送时 chat_send.context 为目标", async () => {
    const boot = bootServer();
    const todo = makeTodo({
      id: "t_askask000003",
      status: "done",
      doneAt: "2026-12-14T09:00:00.000Z",
      goalId: GOAL_A,
    });
    seedStore(boot.store, { todos: [todo], goals: [makeGoal({ id: GOAL_A })] });
    const sent = await postChatForm(boot.handler, boot.port, boot.csrfToken, {
      text: "一面过了",
      ctx: `goal:${GOAL_A}`,
    });
    expect(sent.status).toBe(303);
    const event = boot.store.read("events", eventsFileSchema, { version: 1, items: [] }).items.find((row) => row.type === "chat_send");
    expect(event?.payload.context).toEqual({ kind: "goal", id: GOAL_A });
  });

  it("P-63 AC-11: 改待办的卡片，日期写成月日，不写 2026-12-31", async () => {
    const boot = bootServer();
    const data = { target: "todo", id: "t_cardcard0001", from: { date: "2026-12-30" }, changes: { date: "2026-12-31" } };
    seedStore(boot.store, { messages: [makeMessage({ id: "c_editdate0001", role: "lumi", text: "请确认", card: { kind: "edit", status: "pending", data, resultIds: [] } })] });
    const page = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(page.body).toContain("12月31日");
    expect(page.body).toContain("12月30日");
    expect(page.body).not.toContain("2026-12-31");
  });

  it("P-63 AC-10: 本地版的目标清单没查成，目标页写晚点再查", async () => {
    const boot = bootServer();
    const goal = makeGoal({ id: GOAL_A });
    const at = new Date(2026, 11, 14, 8, 0).toISOString();
    seedStore(boot.store, { goals: [goal] });
    boot.store.write("jobs", jobsFileSchema, { version: 1, items: [{
      id: "j_failed000001", userId: goal.userId, kind: "material", status: "failed", progress: { stage: "failed", pagesRead: 0 }, messageId: null, targetId: GOAL_A, attempt: 1, startedAt: at, endedAt: at, tokens: 0,
    }] });
    expect((await boot.handler(getRequest(`/goals/${GOAL_A}`, {}, boot.port))).body).toContain("<p>这次没查成，晚点再查。</p>");
  });

  it("AC-24: 四种新卡片 pending / confirmed / declined 文案与按钮", async () => {
    const boot = bootServer();
    const cases = [
      {
        kind: "watch",
        pending: ["开始追踪", "暂不", "追踪", "OpenAI 发布会"],
        confirmed: ["已开始追踪", 'href="/watches"', "查看 ›"],
        declined: ["没有开始"],
      },
      {
        kind: "edit",
        pending: ["确认", "保持不变", "修改", "→"],
        confirmed: ["已修改", "查看 ›"],
        declined: ["保持不变"],
      },
      {
        kind: "progress",
        pending: ["记下", "暂不", "记下进展"],
        confirmed: ["已记下", "查看 ›"],
        declined: ["没有记下"],
      },
    ] as const;
    for (const row of cases) {
      for (const status of ["pending", "confirmed", "declined"] as const) {
        const kindCode = row.kind === "watch" ? "w" : row.kind === "edit" ? "e" : "p";
        const id = `c_${kindCode}${status[0]}0000000000`;
        const data =
          row.kind === "watch"
            ? { query: "OpenAI 发布会", until: "2027-01-01" }
            : row.kind === "edit"
              ? { target: "todo", id: "t_cardcard0001", from: { title: "旧" }, changes: { title: "新" } }
              : { goalId: GOAL_A, contextAdd: { label: "进展", text: "有进展" }, youDo: [] };
        seedStore(boot.store, {
          messages: [
            makeMessage({
              id,
              role: "lumi",
              text: "请确认",
              card: { kind: row.kind, status, data, resultIds: status === "confirmed" ? [GOAL_A] : [] },
            }),
          ],
          goals: [makeGoal({ id: GOAL_A })],
        });
        const page = await boot.handler(getRequest("/chat", {}, boot.port));
        const expected = status === "pending" ? row.pending : status === "confirmed" ? row.confirmed : row.declined;
        for (const text of expected) {
          expect(page.body).toContain(text);
        }
      }
    }
    seedStore(boot.store, {
      messages: [
        makeMessage({
          role: "lumi",
          text: "我会顺便追踪这件事。",
          card: {
            kind: "auto_watch",
            status: "confirmed",
            data: { query: "自动", reason: "原因" },
            resultIds: ["w_autowatch003"],
          },
        }),
      ],
      watches: [makeWatch({ id: "w_autowatch003", source: "auto", reason: "原因", query: "自动" })],
    });
    const autoPage = await boot.handler(getRequest("/chat", {}, boot.port));
    expect(autoPage.body).toContain("自动添加追踪");
    expect(autoPage.body).toContain("原因");
  });

  it("AC-25: copy.ts 新增 P-18 文案符合标点与禁用词约束", () => {
    const source = readFileSync(join(process.cwd(), "src/server/copy.ts"), "utf8");
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) => match[0].slice(1, -1));
    const chatMore = literals.filter((text) =>
      /(开始追踪|暂时没有开始|已修改|保持不变|记下进展|自动添加追踪|怎么样了|我会顺便追踪这件事)/.test(text),
    );
    expect(chatMore.length).toBeGreaterThan(0);
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待"];
    for (const literal of chatMore) {
      for (const word of banned) expect(literal).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(literal)) expect(literal).not.toMatch(/[,:;?!()]/);
    }
  });
});