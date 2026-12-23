import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderTodoWatchSection } from "../../src/server/pages/todos.js";
import { eventsFileSchema, runsFileSchema, watchesFileSchema, type Goal, type Run, type Todo, type Watch } from "../../src/schemas/index.js";
import { GOAL_A, GOAL_B, bootChat, makeGoal, makeTodo, seedStore } from "../helpers/chat-harness.js";
import { makeWatch } from "../helpers/chat-more-harness.js";
import { withoutLumiScript } from "../helpers/page-script.js";
import { getRequest, postForm, tagEventAttributes } from "./helpers/harness.js";

const NOW = new Date(2026, 11, 12, 15, 0, 0);
const running: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of running) worker.stop();
  running.length = 0;
});

function boot(start = NOW) {
  return bootChat({ start });
}

function started(start = NOW) {
  const live = boot(start);
  live.worker.start();
  running.push(live.worker);
  return live;
}

function run(overrides: Partial<Run> = {}): Run {
  const createdAt = overrides.createdAt ?? "2026-12-10T01:00:00.000Z";
  return {
    id: "r_runrunrun001",
    userId: "me",
    watchId: "w_watchwatch01",
    scheduledFor: createdAt,
    status: "ok",
    outcome: "relevant",
    timeChange: null,
    body: "有更新。",
    sources: [],
    retryOf: null,
    jobId: null,
    createdAt,
    ...overrides,
  };
}

function h2Section(html: string, title: string): string {
  const start = `<h2>${title}</h2>`;
  const at = html.indexOf(start);
  if (at < 0) return "";
  const rest = html.slice(at + start.length);
  const next = rest.search(/<h2>|<details>/);
  return next < 0 ? rest : rest.slice(0, next);
}

function rowOf(html: string, query: string): string {
  const at = html.indexOf(query);
  if (at < 0) return "";
  const end = html.indexOf("</li>", at);
  return end < 0 ? html.slice(at) : html.slice(at, end);
}

async function watchesHtml(input: {
  watches?: Watch[];
  todos?: Todo[];
  goals?: Goal[];
  runs?: Run[];
}): Promise<string> {
  const live = boot();
  seedStore(live.store, { watches: input.watches ?? [], todos: input.todos ?? [], goals: input.goals ?? [] });
  if (input.runs !== undefined) live.store.write("runs", runsFileSchema, { version: 1, items: input.runs });
  const response = await live.handler(getRequest("/watches", {}, live.port));
  expect(response.status).toBe(200);
  return response.body;
}

describe("watches page", () => {
  it("AC-4: explicit、with_todo、with_goal 在你添加的，auto 在自动添加并带原因", async () => {
    const html = await watchesHtml({
      watches: [
        makeWatch({ id: "w_withgoal0001", source: "with_goal", goalId: GOAL_A, query: "招聘页面", createdAt: "2026-12-12T01:00:00.000Z" }),
        makeWatch({ id: "w_withtodo0001", source: "with_todo", todoId: "t_openopen0001", query: "面试安排", createdAt: "2026-12-12T02:00:00.000Z" }),
        makeWatch({ id: "w_explicit0001", query: "发布会日期", createdAt: "2026-12-12T03:00:00.000Z" }),
        makeWatch({
          id: "w_autoauto0001",
          source: "auto",
          reason: "和面试准备有关",
          query: "竞品动态",
          createdAt: "2026-12-12T04:00:00.000Z",
        }),
      ],
      runs: [run({ id: "r_foreign00001", userId: "other", watchId: "w_explicit0001", status: "failed", outcome: null, body: "别人的失败" })],
    });
    const added = h2Section(html, "你添加的");
    const auto = h2Section(html, "自动添加");
    expect(added).toContain("发布会日期");
    expect(added).toContain("面试安排");
    expect(added).toContain("招聘页面");
    expect(added.indexOf("发布会日期")).toBeLessThan(added.indexOf("面试安排"));
    expect(added.indexOf("面试安排")).toBeLessThan(added.indexOf("招聘页面"));
    expect(added).not.toContain("竞品动态");
    expect(auto).toContain("竞品动态");
    expect(auto).toContain("原因：和面试准备有关");
    expect(auto).not.toContain("发布会日期");
    expect(rowOf(added, "发布会日期")).toContain("还没查过");
    expect(html).not.toContain("别人的失败");
    expect(html).not.toContain("还没有在追踪的事。");
  });

  it("AC-5: with_todo 链到待办标题；待办已删除或目标不存在时不加链接", async () => {
    const html = await watchesHtml({
      todos: [
        makeTodo({ id: "t_openopen0001", title: "Northwind 面试", goalId: null }),
        makeTodo({
          id: "t_deleted00001",
          title: "已删掉的待办",
          status: "deleted",
          deletedAt: "2026-12-01T00:00:00.000Z",
          goalId: null,
        }),
      ],
      goals: [makeGoal({ title: "拿到 offer" })],
      watches: [
        makeWatch({ id: "w_withtodo0001", source: "with_todo", todoId: "t_openopen0001", query: "盯面试" }),
        makeWatch({ id: "w_deleted00001", source: "with_todo", todoId: "t_deleted00001", query: "盯已删" }),
        makeWatch({ id: "w_withgoal0001", source: "with_goal", goalId: GOAL_A, query: "盯目标" }),
        makeWatch({ id: "w_missing00001", source: "with_goal", goalId: "g_missing00001", query: "盯丢失" }),
      ],
    });
    const openRow = rowOf(html, "盯面试");
    expect(openRow).toContain('href="/todos/t_openopen0001"');
    expect(openRow).toContain("Northwind 面试");
    expect(rowOf(html, "盯已删")).not.toContain('href="/todos/t_deleted00001"');
    expect(rowOf(html, "盯目标")).toContain(`href="/goals/${GOAL_A}"`);
    expect(rowOf(html, "盯目标")).toContain("拿到 offer");
    expect(html).not.toContain('href="/goals/g_missing00001"');
  });

  it("AC-6: 每行可修改；非自动添加提交停止，自动添加提交移除", async () => {
    const html = await watchesHtml({
      watches: [
        makeWatch({ id: "w_explicit0001", query: "发布会日期" }),
        makeWatch({ id: "w_withtodo0001", source: "with_todo", todoId: "t_openopen0001", query: "面试安排" }),
        makeWatch({ id: "w_withgoal0001", source: "with_goal", goalId: GOAL_A, query: "招聘页面" }),
        makeWatch({ id: "w_autoauto0001", source: "auto", reason: "相关", query: "竞品动态" }),
      ],
    });
    for (const id of ["w_explicit0001", "w_withtodo0001", "w_withgoal0001", "w_autoauto0001"]) {
      expect(html).toContain(`href="/chat?ctx=watch:${id}"`);
      expect(rowOf(html, id)).toContain("修改");
    }
    for (const id of ["w_explicit0001", "w_withtodo0001", "w_withgoal0001"]) {
      expect(html).toContain(`action="/watches/${id}/stop"`);
      expect(rowOf(html, id)).toContain("停止追踪");
      expect(rowOf(html, id)).not.toContain(`/watches/${id}/remove`);
    }
    const auto = rowOf(html, "w_autoauto0001");
    expect(auto).toContain('action="/watches/w_autoauto0001/remove"');
    expect(auto).toContain("移除");
    expect(auto).not.toContain("停止追踪");
  });

  it("AC-7: 已结束折叠写出条数和结束原因；没有进行中时不显示前两组", async () => {
    const html = await watchesHtml({
      watches: [
        makeWatch({
          id: "w_endednew0001",
          query: "新结束的",
          status: "ended",
          endReason: "stopped",
          endedAt: "2026-12-10T00:00:00.000Z",
        }),
        makeWatch({
          id: "w_endedold0001",
          query: "旧结束的",
          status: "ended",
          endReason: "expired",
          endedAt: "2026-12-01T00:00:00.000Z",
        }),
      ],
    });
    expect(html).toContain("已结束 · 2");
    expect(html).not.toContain("<h2>你添加的</h2>");
    expect(html).not.toContain("<h2>自动添加</h2>");
    expect(html).not.toContain("还没有在追踪的事。");
    const ended = html.slice(html.indexOf("已结束 · 2"));
    expect(ended.indexOf("新结束的")).toBeLessThan(ended.indexOf("旧结束的"));
    expect(ended).toContain("新结束的 · 你停止了");
    expect(ended).toContain("旧结束的 · 到期结束");
  });

  it("AC-8: 一条追踪都没有时显示空状态；别人的追踪不显示", async () => {
    const empty = await watchesHtml({});
    expect(empty).toContain("还没有在追踪的事。");
    expect(empty).not.toContain("<h2>你添加的</h2>");
    expect(empty).not.toContain("<h2>自动添加</h2>");

    const foreign = await watchesHtml({
      watches: [makeWatch({ id: "w_otheruser001", userId: "other", query: "别人的追踪" })],
    });
    expect(foreign).toContain("还没有在追踪的事。");
    expect(foreign).not.toContain("别人的追踪");
  });

  it("AC-9: query、reason 和待办标题里的 script 被转义，页面没有脚本", async () => {
    const injected = "<script>alert(1)</script>";
    const html = await watchesHtml({
      todos: [makeTodo({ id: "t_scriptt00001", title: injected, goalId: null })],
      watches: [
        makeWatch({ id: "w_scriptq00001", query: injected }),
        makeWatch({ id: "w_scriptr00001", source: "auto", reason: injected, query: "普通追踪" }),
        makeWatch({ id: "w_scriptt00001", source: "with_todo", todoId: "t_scriptt00001", query: "关联待办" }),
      ],
    });
    expect(withoutLumiScript(html).toLowerCase()).not.toContain("<script");
    expect(withoutLumiScript(html).toLowerCase()).not.toContain("</script");
    expect(html).toContain("&lt;script&gt;");
    expect((html.match(/&lt;script&gt;/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(tagEventAttributes(html)).toEqual([]);
  });

  it("AC-10: POST stop 结束追踪并 303 回带撤销提示，5 秒内撤销后恢复", async () => {
    const live = started();
    const item = makeWatch({ id: "w_stopstop0001", query: "OpenAI 发布会日期" });
    seedStore(live.store, { watches: [item] });
    const stopped = await live.handler(postForm(
      `/watches/${item.id}/stop`,
      { csrf: live.csrfToken, nonce: "stop12345678", ret: "/watches" },
      {},
      live.port,
    ));
    expect(stopped.status).toBe(303);
    expect(stopped.headers.location).toContain("/watches?");
    expect(stopped.headers.location).toContain("undo=");
    const page = await live.handler(getRequest(stopped.headers.location ?? "/watches", {}, live.port));
    expect(page.body).toContain("已停止「OpenAI 发布会日期」");
    expect(page.body).toContain("撤销");
    const ended = live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(ended).toMatchObject({ status: "ended", endReason: "stopped" });
    const undoId = /undo=(u_[a-z0-9]{12})/.exec(stopped.headers.location ?? "")?.[1];
    expect(undoId).toBeDefined();
    live.setNow(new Date(NOW.getTime() + 4000));
    const undone = await live.handler(postForm(
      `/undo/${undoId}`,
      { csrf: live.csrfToken, nonce: "undo12345678", ret: "/watches" },
      {},
      live.port,
    ));
    expect(undone.status).toBe(303);
    const restored = live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0];
    expect(restored).toMatchObject({ status: "active", endReason: null, endedAt: null });
    const again = await live.handler(getRequest("/watches", {}, live.port));
    expect(h2Section(again.body, "你添加的")).toContain("OpenAI 发布会日期");
  });

  it("AC-11: 停止已结束或不存在的追踪不改数据；缺 nonce 返回 400，CSRF 不对返回 403", async () => {
    const live = started();
    const ended = makeWatch({
      id: "w_endedold0001",
      status: "ended",
      endReason: "expired",
      endedAt: "2026-12-01T00:00:00.000Z",
    });
    seedStore(live.store, { watches: [ended] });
    const before = structuredClone(live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items);
    const again = await live.handler(postForm(
      `/watches/${ended.id}/stop`,
      { csrf: live.csrfToken, nonce: "stop12345678", ret: "/watches" },
      {},
      live.port,
    ));
    expect(again.status).toBe(303);
    expect(again.headers.location).toBe("/watches");
    const missing = await live.handler(postForm(
      "/watches/w_deadbeefdead/stop",
      { csrf: live.csrfToken, nonce: "stop22345678", ret: "/watches" },
      {},
      live.port,
    ));
    expect(missing.status).toBe(303);
    expect(live.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toEqual(before);
    const done = live.store.read("events", eventsFileSchema, { version: 1, items: [] }).items.filter((item) => item.type === "watch_stop");
    expect(done).toHaveLength(2);
    expect(done.every((item) => item.status === "done")).toBe(true);

    const bare = started();
    seedStore(bare.store, { watches: [makeWatch({ id: "w_stopstop0001" })] });
    const noNonce = await bare.handler(postForm(
      "/watches/w_stopstop0001/stop",
      { csrf: bare.csrfToken, ret: "/watches" },
      {},
      bare.port,
    ));
    expect(noNonce.status).toBe(400);
    const badCsrf = await bare.handler(postForm(
      "/watches/w_stopstop0001/stop",
      { csrf: "ffffffffffffffffffffffffffffffff", nonce: "stop32345678", ret: "/watches" },
      {},
      bare.port,
    ));
    expect(badCsrf.status).toBe(403);
    expect(bare.store.read("events", eventsFileSchema, { version: 1, items: [] }).items).toHaveLength(0);
    expect(bare.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("active");
  });

  it("AC-13: 待办详情列出正在追踪，追踪记录按时间新的在上并带标签、正文和来源", async () => {
    const live = boot();
    const query = "一二三四五六七八九十一二三四五六七八九十多余";
    const prefix = Array.from(query).slice(0, 20).join("");
    expect(Array.from(query).length).toBe(22);
    const todo = makeTodo({ id: "t_detail000001", title: "面试", goalId: null });
    const watch = makeWatch({
      id: "w_detail000001",
      source: "with_todo",
      todoId: todo.id,
      query,
    });
    const relevantAt = new Date(2026, 11, 10, 9, 5, 0).toISOString();
    const quietAt = new Date(2026, 11, 9, 8, 0, 0).toISOString();
    const failedAt = new Date(2026, 11, 8, 7, 30, 0).toISOString();
    seedStore(live.store, { todos: [todo], watches: [watch] });
    live.store.write("runs", runsFileSchema, {
      version: 1,
      items: [
        run({
          id: "r_failed000001",
          watchId: watch.id,
          status: "failed",
          outcome: null,
          body: "失败时的原文",
          createdAt: failedAt,
        }),
        run({
          id: "r_nochange0001",
          watchId: watch.id,
          outcome: "no_change",
          body: "悄悄的无更新正文",
          createdAt: quietAt,
        }),
        run({
          id: "r_relevant0001",
          watchId: watch.id,
          outcome: "relevant",
          body: "面试改到下周三上午。",
          createdAt: relevantAt,
          sources: [{ id: "s1", url: "https://example.com/news", title: "发布会页面" }],
        }),
      ],
    });
    const page = await live.handler(getRequest(`/todos/${todo.id}`, {}, live.port));
    expect(page.status).toBe(200);
    expect(page.body).toContain("正在追踪");
    expect(page.body).toContain("在追踪中管理 →");
    expect(page.body).toContain('href="/watches"');
    const active = page.body.slice(page.body.indexOf("正在追踪"), page.body.indexOf("追踪记录"));
    expect(active).toContain(query);
    expect(active).toContain("12月10日 09:05 查过：面试改到下周三上午。");
    const records = page.body.slice(page.body.indexOf("追踪记录"));
    expect(records).toContain("追踪记录");
    expect(records).toContain(`12月10日 09:05 · ${prefix}`);
    expect(records).not.toContain(query);
    const relevant = records.indexOf("相关");
    const quiet = records.indexOf("无更新");
    const missed = records.indexOf("没查成");
    expect(relevant).toBeGreaterThanOrEqual(0);
    expect(relevant).toBeLessThan(quiet);
    expect(quiet).toBeLessThan(missed);
    expect(records).toContain("面试改到下周三上午。");
    expect(records).toContain('<a href="https://example.com/news" target="_blank" rel="noopener noreferrer">发布会页面</a>');
    expect(records).toContain("这次没查成，晚点我再去翻翻。");
    expect(page.body).not.toContain("悄悄的无更新正文");
    expect(page.body).not.toContain("失败时的原文");

    const autoTodo = makeTodo({ id: "t_detailauto01", title: "另一件", goalId: null });
    seedStore(live.store, {
      todos: [autoTodo],
      watches: [makeWatch({
        id: "w_detailauto01",
        source: "auto",
        reason: "顺便看看",
        todoId: autoTodo.id,
        goalId: null,
        query: "竞品动态",
      })],
    });
    const autoPage = await live.handler(getRequest(`/todos/${autoTodo.id}`, {}, live.port));
    const autoActive = autoPage.body.slice(autoPage.body.indexOf("正在追踪"), autoPage.body.indexOf("追踪记录") < 0 ? undefined : autoPage.body.indexOf("追踪记录"));
    expect(autoActive).toContain("竞品动态");
    expect(autoActive).toContain("自动添加");
  });

  it("AC-14: 来源 url 不是 http 或 https 时不生成链接", () => {
    const html = renderTodoWatchSection({
      todoId: "t_todotodo0001",
      userId: "me",
      now: NOW,
      watches: [makeWatch({ source: "with_todo", todoId: "t_todotodo0001" })],
      runs: [run({
        sources: [
          { id: "s1", url: "https://example.com/ok", title: "安全" },
          { id: "s2", url: "javascript:alert(1)", title: "危险标题" },
          { id: "s3", url: "ftp://example.com/a", title: "文件" },
          { id: "s4", url: "http://example.com/plain", title: "明文" },
        ],
      })],
    });
    expect(html).toContain('<a href="https://example.com/ok" target="_blank" rel="noopener noreferrer">安全</a>');
    expect(html).toContain('<a href="http://example.com/plain" target="_blank" rel="noopener noreferrer">明文</a>');
    expect(html).toContain("s2 · 危险标题");
    expect(html).toContain("s3 · 文件");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("ftp:");
  });

  it("AC-15: 追踪记录超过 30 条时只显示最新 30 条", async () => {
    const live = boot();
    const todo = makeTodo({ id: "t_records00001", title: "记录", goalId: null });
    const watch = makeWatch({ id: "w_records00001", source: "with_todo", todoId: todo.id, query: "连续记录" });
    const items = Array.from({ length: 31 }, (_, index) => {
      const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
      return run({
        id: "r_" + String(index).padStart(12, "a"),
        watchId: watch.id,
        body: "条" + String(index).padStart(2, "0"),
        createdAt,
      });
    });
    items.push(run({
      id: "r_foreign00001",
      userId: "other",
      watchId: watch.id,
      body: "别人的记录正文",
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 2, 0)).toISOString(),
    }));
    seedStore(live.store, { todos: [todo], watches: [watch] });
    live.store.write("runs", runsFileSchema, { version: 1, items });
    const page = await live.handler(getRequest(`/todos/${todo.id}`, {}, live.port));
    const records = page.body.slice(page.body.indexOf("追踪记录"));
    expect(records).not.toContain("条00");
    expect(records).not.toContain("别人的记录正文");
    for (let index = 1; index <= 30; index += 1) {
      expect(records).toContain("条" + String(index).padStart(2, "0"));
    }
  });

  it("AC-16: 没有追踪也没有 Run 的待办，详情页不出现正在追踪", async () => {
    const live = boot();
    const plain = makeTodo({ id: "t_plainplain01", title: "普通待办", goalId: null });
    seedStore(live.store, { todos: [plain] });
    const alone = await live.handler(getRequest(`/todos/${plain.id}`, {}, live.port));
    expect(alone.body).not.toContain("正在追踪");
    expect(alone.body).not.toContain("在追踪中管理");

    const todo = makeTodo({ id: "t_endedonly001", title: "只有结束的追踪", goalId: null });
    seedStore(live.store, {
      todos: [todo],
      watches: [makeWatch({
        id: "w_endedonly001",
        source: "with_todo",
        todoId: todo.id,
        status: "ended",
        endReason: "stopped",
        endedAt: "2026-12-01T00:00:00.000Z",
      })],
    });
    const ended = await live.handler(getRequest(`/todos/${todo.id}`, {}, live.port));
    expect(ended.status).toBe(200);
    expect(ended.body).not.toContain("正在追踪");
  });

  it("AC-17: 目标有进行中追踪时显示正在追踪的条数和管理链接，没有时不显示", async () => {
    const live = boot();
    seedStore(live.store, {
      goals: [makeGoal({ title: "拿到 offer" }), makeGoal({ id: GOAL_B, title: "空目标" })],
      watches: [
        makeWatch({ id: "w_goalactive01", source: "with_goal", goalId: GOAL_A, query: "随目标" }),
        makeWatch({
          id: "w_goalauto0001",
          source: "auto",
          reason: "相关",
          goalId: GOAL_A,
          todoId: null,
          query: "自动目标",
        }),
        makeWatch({
          id: "w_goalended001",
          source: "with_goal",
          goalId: GOAL_A,
          status: "ended",
          endReason: "goal_ended",
          endedAt: "2026-12-01T00:00:00.000Z",
          query: "已结束目标",
        }),
        makeWatch({ id: "w_goalother001", userId: "other", source: "with_goal", goalId: GOAL_A, query: "别人的目标追踪" }),
      ],
    });
    const page = await live.handler(getRequest(`/goals/${GOAL_A}`, {}, live.port));
    expect(page.body).toContain("正在追踪 · 2 项");
    expect(page.body).toContain("在追踪中管理 →");
    expect(page.body).not.toContain("正在追踪 · 3 项");
    expect(page.body).not.toContain("别人的目标追踪");
    const empty = await live.handler(getRequest(`/goals/${GOAL_B}`, {}, live.port));
    expect(empty.body).not.toContain("正在追踪");
    expect(empty.body).not.toContain("在追踪中管理");
  });

  it("AC-18: copy.ts 新增文案通过全角标点和禁用词扫描", () => {
    const source = readFileSync(join(process.cwd(), "src/server/copy.ts"), "utf8");
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) => match[0].slice(1, -1));
    const needed = [
      "你添加的",
      "还没查过",
      "这次没查成，晚点我再去翻翻。",
      "翻了一圈，暂时没有新消息。",
      "随待办完成结束",
      "随待办删除结束",
      "随目标结束",
      "到期结束",
      "你停止了",
      "你移除了",
      "停止追踪",
      "正在追踪",
      "在追踪中管理 →",
      "追踪记录",
      "弱相关",
      "无更新",
      "没查成",
      "已停止「",
    ];
    for (const phrase of needed) expect(literals.some((item) => item.includes(phrase))).toBe(true);
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待", "演示版"];
    for (const literal of literals) {
      for (const word of banned) expect(literal).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(literal)) expect(literal).not.toMatch(/[,:;?!()]/);
    }
  });
});
