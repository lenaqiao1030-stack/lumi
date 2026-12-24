import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { requestPath } from "../../src/cli/main.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { createUndoRegistry } from "../../src/pa/undo.js";
import { createWorker } from "../../src/pa/worker.js";
import {
  eventsFileSchema,
  goalsFileSchema,
  materialsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Material,
  type Todo,
  type Watch,
} from "../../src/schemas/index.js";
import { createHandler } from "../../src/server/handler.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";
import {
  DEFAULT_PORT,
  FIXED_CSRF,
  getRequest,
  hostHeader,
  originHeader,
  postForm,
  tagEventAttributes,
} from "./helpers/harness.js";
import { withoutLumiScript } from "../helpers/page-script.js";

const NORTH = "t_p05todo00001";
const RESUME = "t_p05todo00002";
const PORTFOLIO = "t_p05todo00003";
const REPEAT = "t_p05todo00004";
const NOTES = "t_p05todo00005";
const ISO = "2026-12-01T01:00:00.000Z";
const SOURCE = { id: "s1", url: "https://example.com/a", title: "来源" };

const running: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of running) worker.stop();
  running.length = 0;
});

function boot(start = new Date(2026, 11, 14, 9, 0, 0)) {
  let current = start;
  const store = createMemoryStore();
  const undo = createUndoRegistry();
  const clock = { now: () => current };
  const worker = createWorker({
    store,
    clock,
    userId: "me",
    random: () => 0.2,
    undo,
    rules: DEFAULT_RULES,
  });
  worker.start();
  running.push(worker);
  const handler = createHandler({
    store,
    clock,
    userId: "me",
    port: DEFAULT_PORT,
    csrfToken: FIXED_CSRF,
    rules: DEFAULT_RULES,
    worker,
    undoState: {
      isActive(id, now) {
        return undo.isActive(id, now.getTime());
      },
    },
    readReport: () => null,
    briefingJobState: () => ({ running: false, startedAt: null }),
  });
  return {
    store,
    handler,
    setNow(date: Date) {
      current = date;
    },
  };
}

function loadDemo(store: Store): void {
  store.write("goals", goalsFileSchema, JSON.parse(readFileSync("demo/p05-data/goals.json", "utf8")));
  store.write("todos", todosFileSchema, JSON.parse(readFileSync("demo/p05-data/todos.json", "utf8")));
}

function row(html: string, id: string): string {
  const found = new RegExp(`<li class="todo-row" id="todo-${id}">[\\s\\S]*?</li>`).exec(html);
  if (found === null) throw new Error(`缺少待办行 ${id}`);
  return found[0];
}

function material(id: string, title: string, todoId = NORTH): Material {
  return {
    id,
    userId: "me",
    todoId,
    goalId: null,
    type: "brief",
    title,
    content: {
      type: "brief",
      recent: [{ text: "有进展", sourceIds: ["s1"], needsDecision: false }],
      questions: [],
    },
    sources: [SOURCE],
    updatedAt: ISO,
    createdAt: ISO,
  };
}

function watch(id: string, todoId: string, ended = false): Watch {
  return {
    id,
    userId: "me",
    query: "跟进",
    source: "with_todo",
    todoId,
    goalId: null,
    reason: null,
    until: "2026-12-16",
    nextCheckAt: ISO,
    status: ended ? "ended" : "active",
    endReason: ended ? "stopped" : null,
    endedAt: ended ? ISO : null,
    createdAt: ISO,
  };
}

function fields(extra: Record<string, string>): Record<string, string> {
  return { csrf: FIXED_CSRF, nonce: "abc123def456", ret: "/", ...extra };
}

describe("todo pages", () => {
  it("AC-3: 周六的重复待办显示今天不提醒和下一个工作日", async () => {
    const { store, handler } = boot(new Date(2026, 11, 12, 9, 0, 0));
    loadDemo(store);
    const response = await handler(getRequest("/", {}, DEFAULT_PORT));
    const repeat = row(response.body, REPEAT);
    expect(repeat).toContain("0/9");
    expect(repeat).toContain("今天不提醒 · 12月14日 周一 09:00 开始");
    expect(repeat).not.toContain("标记完成");
  });

  it("AC-5: 看板按 order 排 open 待办;一次性行有完成按钮和时间标签;重复行显示进度且没有完成按钮;有资料的行有光点", async () => {
    const { store, handler } = boot();
    loadDemo(store);
    store.write("materials", materialsFileSchema, { version: 1, items: [material("m_aaaaaaaaaaaa", "面试速览")] });
    const response = await handler(getRequest("/", {}, DEFAULT_PORT));
    expect(response.status).toBe(200);
    const ids = [...response.body.matchAll(/id="todo-(t_p05todo0000\d)"/g)].map((match) => match[1]);
    expect(ids).toEqual([NORTH, RESUME, PORTFOLIO, REPEAT, NOTES]);
    const north = row(response.body, NORTH);
    expect(north).toContain(`aria-label="标记完成「Northwind 面试」"`);
    expect(north).toContain(`href="/todos/${NORTH}"`);
    expect(north).toContain("label-plain");
    expect(north).toContain("周三 10:00");
    expect(north).toContain('class="lumi-dot"');
    expect(row(response.body, RESUME)).toContain("明天");
    expect(row(response.body, RESUME)).toContain("label-soon");
    const repeat = row(response.body, REPEAT);
    expect(repeat).toContain("0/9");
    expect(repeat).not.toContain("标记完成");
    expect(row(response.body, NOTES)).not.toContain("lumi-dot");
  });

  it("AC-6: 第一条没有上移,最后一条没有下移,删除在菜单最后;重复待办的编辑打开重复弹窗", async () => {
    const { store, handler } = boot();
    loadDemo(store);
    const page = await handler(getRequest("/", {}, DEFAULT_PORT));
    const first = row(page.body, NORTH);
    const last = row(page.body, NOTES);
    expect(first).not.toContain("上移");
    expect(last).not.toContain("下移");
    expect(first.indexOf("删除")).toBeGreaterThan(first.indexOf("编辑"));
    expect(first.slice(first.indexOf(">删除<"))).not.toContain("上移");
    expect(row(page.body, REPEAT)).toContain(`href="?dialog=edit:${REPEAT}"`);
    const dialog = await handler(getRequest(`/?dialog=edit:${REPEAT}`, {}, DEFAULT_PORT));
    expect(dialog.body).toContain("编辑重复待办");

    const moved = await handler(postForm(`/todos/${NORTH}/reorder`, fields({ dir: "down", nonce: "down00000001" }), {}, DEFAULT_PORT));
    expect(moved.status).toBe(303);
    const after = await handler(getRequest("/", {}, DEFAULT_PORT));
    const ids = [...after.body.matchAll(/id="todo-(t_p05todo0000\d)"/g)].map((match) => match[1]);
    expect(ids.slice(0, 2)).toEqual([RESUME, NORTH]);
  });

  it("AC-7: 没有进行中的待办时给出空状态;今天完成的折叠显示,昨天完成的不显示", async () => {
    const { store, handler } = boot();
    const base = todosFileSchema.parse(JSON.parse(readFileSync("demo/p05-data/todos.json", "utf8"))).items[0];
    if (base === undefined) throw new Error("缺少演示待办");
    const done = (id: string, title: string, at: Date, order: number): Todo => ({
      ...base,
      id,
      title,
      order,
      status: "done",
      doneAt: at.toISOString(),
      date: null,
      time: null,
      remind: "none",
      goalId: null,
    });
    store.write("todos", todosFileSchema, {
      version: 1,
      items: [
        done("t_todaydone001", "今天完成的事", new Date(2026, 11, 14, 8, 0, 0), 0),
        done("t_ydaydone0001", "昨天完成的事", new Date(2026, 11, 13, 8, 0, 0), 1),
      ],
    });
    const response = await handler(getRequest("/", {}, DEFAULT_PORT));
    expect(response.body).toContain("还没有待办。");
    expect(response.body).toContain('href="/chat">+ 添加待办');
    expect(response.body).toContain("今天已完成 · 1");
    expect(response.body).toContain("今天完成的事");
    expect(response.body).toContain('aria-label="取消完成「今天完成的事」"');
    expect(response.body).not.toContain("昨天完成的事");
  });

  it("AC-10: 完成和删除跳回时带 undo,页面显示提示和撤销;过期后提示消失", async () => {
    const started = new Date(2026, 11, 14, 9, 0, 0);
    const { store, handler, setNow } = boot(started);
    loadDemo(store);
    const done = await handler(postForm(`/todos/${RESUME}/done`, fields({ nonce: "done00000001" }), {}, DEFAULT_PORT));
    expect(done.status).toBe(303);
    expect(done.headers.location).toContain("/?undo=");
    const entered = requestPath(done.headers.location ?? "/");
    expect(entered).toContain("?undo=");
    const shown = await handler(getRequest(entered, {}, DEFAULT_PORT));
    expect(shown.body).toContain("已完成「修改简历第二版」");
    expect(shown.body).toContain("撤销");
    setNow(new Date(started.getTime() + 16_000));
    const expired = await handler(getRequest(done.headers.location ?? "/", {}, DEFAULT_PORT));
    expect(expired.body).not.toContain("已完成「修改简历第二版」");
    expect(expired.body).not.toContain("撤销");

    const removed = await handler(postForm(`/todos/${NOTES}/delete`, fields({ nonce: "del000000001" }), {}, DEFAULT_PORT));
    expect(removed.headers.location).toContain("undo=");
    const toast = await handler(getRequest(removed.headers.location ?? "/", {}, DEFAULT_PORT));
    expect(toast.body).toContain("已删除「整理 RAG 论文笔记」");
    expect(toast.body).toContain("撤销");
  });

  it("AC-11: 删除说明按追踪和资料的四种情况写", async () => {
    const { store, handler } = boot();
    loadDemo(store);
    async function note(): Promise<string> {
      const response = await handler(getRequest(`/?dialog=delete:${NORTH}`, {}, DEFAULT_PORT));
      return response.body;
    }
    store.write("watches", watchesFileSchema, {
      version: 1,
      items: [watch("w_aaaaaaaaaaaa", NORTH), watch("w_bbbbbbbbbbbb", NORTH), watch("w_cccccccccccc", NORTH, true)],
    });
    store.write("materials", materialsFileSchema, { version: 1, items: [material("m_aaaaaaaaaaaa", "面试速览")] });
    expect(await note()).toContain("这件事的 2 项追踪会一起停止，面试速览也会删除。");

    store.write("materials", materialsFileSchema, {
      version: 1,
      items: [material("m_aaaaaaaaaaaa", "面试速览"), material("m_bbbbbbbbbbbb", "另一份")],
    });
    expect(await note()).toContain("这件事的 2 项追踪会一起停止，2 份资料也会删除。");

    store.write("materials", materialsFileSchema, { version: 1, items: [] });
    expect(await note()).toContain("这件事的 2 项追踪会一起停止。");
    expect(await note()).not.toContain("也会删除");

    store.write("watches", watchesFileSchema, { version: 1, items: [] });
    store.write("materials", materialsFileSchema, { version: 1, items: [material("m_aaaaaaaaaaaa", "面试速览")] });
    expect(await note()).toContain("面试速览也会删除。");
    expect(await note()).not.toContain("一起停止");

    store.write("materials", materialsFileSchema, { version: 1, items: [] });
    const empty = await note();
    expect(empty).toContain("删除「Northwind 面试」？");
    expect(empty).not.toContain("一起停止");
    expect(empty).not.toContain("也会删除");
  });

  it("AC-12: 空标题、超长标题、有时间没日期都返回 400 且不入队,已填的值还在", async () => {
    const { store, handler } = boot();
    loadDemo(store);
    const empty = await handler(postForm(
      `/todos/${RESUME}/edit`,
      fields({ nonce: "edit00000001", title: "", date: "2026-12-20", time: "11:00", remind: "none", goalId: "" }),
      {},
      DEFAULT_PORT,
    ));
    expect(empty.status).toBe(400);
    expect(empty.body).toContain("编辑待办");
    expect(empty.body).toContain("标题不能为空");
    expect(empty.body).toContain('value="2026-12-20"');
    expect(empty.body).toContain('value="11:00"');
    expect(store.read("events", eventsFileSchema, { version: 1, items: [] }).items).toHaveLength(0);

    const longTitle = "字".repeat(61);
    const long = await handler(postForm(
      `/todos/${RESUME}/edit`,
      fields({ nonce: "edit00000002", title: longTitle, date: "2026-12-20", time: "", remind: "none", goalId: "" }),
      {},
      DEFAULT_PORT,
    ));
    expect(long.status).toBe(400);
    expect(long.body).toContain("标题最多 60 个字");
    expect(long.body).toContain(longTitle);

    const timed = await handler(postForm(
      `/todos/${RESUME}/edit`,
      fields({ nonce: "edit00000003", title: "有标题", date: "", time: "10:00", remind: "none", goalId: "" }),
      {},
      DEFAULT_PORT,
    ));
    expect(timed.status).toBe(400);
    expect(timed.body).toContain("填了时间就要填日期");
    expect(store.read("events", eventsFileSchema, { version: 1, items: [] }).items).toHaveLength(0);
  });

  it("AC-13: 重复待办编辑显示每天 9 次;开始不早于结束时返回 400", async () => {
    const { store, handler } = boot();
    loadDemo(store);
    const dialog = await handler(getRequest(`/?dialog=edit:${REPEAT}`, {}, DEFAULT_PORT));
    expect(dialog.body).toContain("每天提醒 9 次，做满 9 次即今天已达成。");
    const bad = await handler(postForm(
      `/todos/${REPEAT}/edit`,
      fields({
        nonce: "repeat000001",
        title: "起来活动、喝水",
        everyMinutes: "60",
        from: "18:00",
        to: "09:00",
        days: "weekdays",
        goalId: "",
      }),
      {},
      DEFAULT_PORT,
    ));
    expect(bad.status).toBe(400);
    expect(bad.body).toContain("结束时间要晚于开始时间");
    expect(bad.body).toContain('value="18:00"');
    expect(store.read("events", eventsFileSchema, { version: 1, items: [] }).items).toHaveLength(0);
  });

  it("AC-15: 改日期弹窗带参数时用参数,不带时用待办现在的日期和时间", async () => {
    const { store, handler } = boot();
    loadDemo(store);
    const filled = await handler(getRequest(`/?dialog=date:${NORTH}&d=2026-12-15&t=12:00`, {}, DEFAULT_PORT));
    expect(filled.body).toContain('value="2026-12-15"');
    expect(filled.body).toContain('value="12:00"');
    const current = await handler(getRequest(`/?dialog=date:${NORTH}`, {}, DEFAULT_PORT));
    expect(current.body).toContain('value="2026-12-16"');
    expect(current.body).toContain('value="10:00"');
    expect(current.body).toContain("改日期 · Northwind 面试");
  });

  it("AC-16: 待办详情写出时间和目标,重复待办写出规则,删除或不存在返回 404", async () => {
    const { store, handler } = boot();
    loadDemo(store);
    const once = await handler(getRequest(`/todos/${NORTH}`, {}, DEFAULT_PORT));
    expect(once.status).toBe(200);
    expect(once.body).toContain("<title>Northwind 面试 · 详情</title>");
    expect(once.body).toContain("← 看板");
    expect(once.body).toContain("12月16日 周三 10:00 · <a href=\"/goals/g_p05goal00001\">拿到 AI 产品经理 offer</a>");
    expect(once.body).toContain("关于「Northwind 面试」，");
    expect(once.body).toContain('href="/chat?ctx=todo%3At_p05todo00001"');

    const repeat = await handler(getRequest(`/todos/${REPEAT}`, {}, DEFAULT_PORT));
    expect(repeat.status).toBe(200);
    expect(repeat.body).toContain("每 1 小时 · 09:00\u201318:00 · 工作日");

    const todos = todosFileSchema.parse(JSON.parse(readFileSync("demo/p05-data/todos.json", "utf8")));
    const source = todos.items[0];
    if (source === undefined) throw new Error("缺少演示待办");
    store.write("todos", todosFileSchema, {
      version: 1,
      items: [...todos.items, { ...source, id: "t_deleted00001", title: "已删除的", status: "deleted", deletedAt: ISO }],
    });
    expect((await handler(getRequest("/todos/t_deleted00001", {}, DEFAULT_PORT))).status).toBe(404);
    expect((await handler(getRequest("/todos/t_zzzzzzzzzzzz", {}, DEFAULT_PORT))).status).toBe(404);
  });

  it("AC-18: 标题里的 script 被转义;新 POST 检查 Host、Origin、csrf,同一个 nonce 只入队一次", async () => {
    const { store, handler } = boot();
    loadDemo(store);
    const todos = store.read("todos", todosFileSchema, { version: 1, items: [] });
    const scripted: Todo = {
      ...(todos.items[0] as Todo),
      id: "t_scripted0001",
      title: "<script>alert(1)</script>",
      order: 8,
      goalId: null,
      date: null,
      time: null,
    };
    store.write("todos", todosFileSchema, { version: 1, items: [...todos.items, scripted] });
    const paths = ["/", `/todos/${scripted.id}`, `/?dialog=edit:${scripted.id}`, `/?dialog=delete:${scripted.id}`];
    for (const path of paths) {
      const response = await handler(getRequest(path, {}, DEFAULT_PORT));
      expect(withoutLumiScript(response.body).toLowerCase()).not.toContain("<script");
      expect(response.body).toContain("&lt;script&gt;");
      expect(tagEventAttributes(response.body)).toEqual([]);
    }

    const before = store.read("events", eventsFileSchema, { version: 1, items: [] }).items.length;
    const badHost = await handler(postForm(
      `/todos/${RESUME}/done`,
      fields({}),
      { host: "evil.test:1", origin: originHeader(DEFAULT_PORT) },
      DEFAULT_PORT,
    ));
    expect(badHost.status).toBe(403);
    const badOrigin = await handler(postForm(
      `/todos/${RESUME}/delete`,
      fields({}),
      { host: hostHeader(DEFAULT_PORT), origin: "http://evil.test" },
      DEFAULT_PORT,
    ));
    expect(badOrigin.status).toBe(403);
    const badCsrf = await handler(postForm(
      `/todos/${RESUME}/date`,
      { nonce: "csrf00000001", ret: "/", date: "2026-12-20", time: "" },
      { host: hostHeader(DEFAULT_PORT), origin: originHeader(DEFAULT_PORT) },
      DEFAULT_PORT,
    ));
    expect(badCsrf.status).toBe(403);
    expect(store.read("events", eventsFileSchema, { version: 1, items: [] }).items).toHaveLength(before);
    const missingNonce = await handler(postForm(
      `/todos/${NOTES}/reorder`,
      { csrf: FIXED_CSRF, ret: "/", dir: "up" },
      {},
      DEFAULT_PORT,
    ));
    expect(missingNonce.status).toBe(400);
    expect(store.read("events", eventsFileSchema, { version: 1, items: [] }).items).toHaveLength(before);

    const nonce = "same00000001";
    const first = await handler(postForm(`/todos/${RESUME}/done`, fields({ nonce }), {}, DEFAULT_PORT));
    const second = await handler(postForm(`/todos/${RESUME}/done`, fields({ nonce }), {}, DEFAULT_PORT));
    expect(first.status).toBe(303);
    expect(second.status).toBe(303);
    expect(second.headers.location).toBe(first.headers.location);
    const doneEvents = store.read("events", eventsFileSchema, { version: 1, items: [] }).items.filter((item) => item.type === "todo_done");
    expect(doneEvents).toHaveLength(1);
  });
});
