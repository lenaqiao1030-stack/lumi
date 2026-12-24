import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  eventsFileSchema,
  goalsFileSchema,
  materialsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Goal,
  type Material,
  type Todo,
  type Watch,
} from "../../src/schemas/index.js";
import {
  FIXED_CSRF,
  createHarness,
  getRequest,
  hostHeader,
  originHeader,
  postForm,
  tagEventAttributes,
} from "./helpers/harness.js";
import { withoutLumiScript } from "../helpers/page-script.js";

const ACTIVE = "g_p05goal00001";
const ENDED = "g_p05goal00002";
const NORTH = "t_p05todo00001";
const RESUME = "t_p05todo00002";
const PORTFOLIO = "t_p05todo00003";
const REPEAT = "t_p05todo00004";
const NOTES = "t_p05todo00005";
const ISO = "2026-12-01T00:00:00.000Z";

const running: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of running) worker.stop();
  running.length = 0;
});

function boot(startAt = "2026-12-14T03:00:00.000Z") {
  let current = new Date(startAt);
  const harness = createHarness({ realNow: () => current });
  harness.worker.start();
  running.push(harness.worker);
  return {
    ...harness,
    setNow(iso: string) {
      current = new Date(iso);
    },
  };
}

function fields(extra: Record<string, string> = {}): Record<string, string> {
  return { csrf: FIXED_CSRF, nonce: "abc123def456", ret: "/", ...extra };
}

function get(path: string) {
  return getRequest(path, {});
}

function post(path: string, body: Record<string, string>, headers: Record<string, string | undefined> = {}) {
  return postForm(path, body, headers);
}

function loadGoals(store: ReturnType<typeof boot>["store"]): void {
  store.write("goals", goalsFileSchema, JSON.parse(readFileSync("demo/p05-data/goals.json", "utf8")));
}

function loadTodos(store: ReturnType<typeof boot>["store"]): void {
  store.write("todos", todosFileSchema, JSON.parse(readFileSync("demo/p05-data/todos.json", "utf8")));
}

function goalRow(html: string, id: string): string {
  const found = new RegExp(`<a class="goal-row" href="/goals/${id}">[\\s\\S]*?</a>`).exec(html);
  if (found === null) throw new Error(`缺少目标行 ${id}`);
  return found[0];
}

function baseGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: "g_aaaaaaaaaaaa",
    userId: "me",
    title: "作品集",
    deadline: "2026-12-31",
    status: "active",
    context: [],
    endedAt: null,
    sourceMessageId: null,
    createdAt: ISO,
    ...overrides,
  };
}

function baseTodo(overrides: Partial<Todo> & Pick<Todo, "id">): Todo {
  const source = todosFileSchema.parse(JSON.parse(readFileSync("demo/p05-data/todos.json", "utf8"))).items[0];
  if (source === undefined) throw new Error("缺少演示待办");
  return { ...source, goalId: "g_aaaaaaaaaaaa", ...overrides };
}

function listMaterial(id: string, goalId: string | null, todoId: string | null): Material {
  return {
    id,
    userId: "me",
    todoId,
    goalId,
    type: "list",
    title: "清单",
    content: { type: "list", items: [] },
    sources: [],
    updatedAt: ISO,
    createdAt: ISO,
  };
}

function withGoal(id: string, goalId: string, ended = false): Watch {
  return {
    id,
    userId: "me",
    query: "跟目标",
    source: "with_goal",
    todoId: null,
    goalId,
    reason: null,
    until: null,
    nextCheckAt: ISO,
    status: ended ? "ended" : "active",
    endReason: ended ? "stopped" : null,
    endedAt: ended ? ISO : null,
    createdAt: ISO,
  };
}

describe("goal pages", () => {
  it("AC-4: 没有目标时不显示目标区块；有进行中和已达成目标时显示目标行和已结束折叠", async () => {
    const empty = boot();
    const bare = await empty.handler(get("/"));
    expect(bare.body).not.toContain('class="goals"');
    expect(bare.body).not.toContain("已结束的目标");

    const { store, handler } = boot();
    loadGoals(store);
    const page = await handler(get("/"));
    const row = goalRow(page.body, ACTIVE);
    expect(row).toContain("目标");
    expect(row).toContain("拿到 AI 产品经理 offer");
    expect(row).toContain("12月31日 周四前");
    expect(row).toContain("›");
    expect(page.body).toContain("已结束的目标 · 1");
    expect(page.body).toContain("12月8日 达成");
    expect(page.body).toContain("完成 AI 产品经理作品集");
    expect(page.body).toContain(`href="/goals/${ENDED}"`);
    expect(page.body.indexOf('class="goal-row"')).toBeLessThan(page.body.indexOf("已结束的目标 · 1"));
    expect(page.body.indexOf("已结束的目标 · 1")).toBeLessThan(page.body.indexOf("<h2>待办</h2>"));

    const file = store.read("goals", goalsFileSchema, { version: 1, items: [] });
    const earlier = baseGoal({
      id: "g_earlier00001",
      title: "先写的目标",
      deadline: null,
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    store.write("goals", goalsFileSchema, { version: 1, items: [...file.items, earlier] });
    const sorted = await handler(get("/"));
    const first = goalRow(sorted.body, "g_earlier00001");
    expect(first).not.toContain("日前");
    expect(sorted.body.indexOf("先写的目标")).toBeLessThan(sorted.body.indexOf("拿到 AI 产品经理 offer"));
  });

  it("AC-5: 进行中目标有菜单且标记达成直接提交；已结束目标没有菜单和编辑，并写达成日期", async () => {
    const { store, handler } = boot();
    loadGoals(store);
    const page = await handler(get(`/goals/${ACTIVE}`));
    expect(page.status).toBe(200);
    expect(page.body).toContain("<title>拿到 AI 产品经理 offer · 目标</title>");
    expect(page.body).toContain("← 看板");
    expect(page.body).toContain("12月31日 周四前");
    expect(page.body).toContain("关于这个目标，");
    expect(page.body).toContain(`href="/chat?ctx=goal%3A${ACTIVE}"`);
    expect(page.body).toContain("Lumi 了解的情况");
    expect(page.body).toContain("Lumi 对这个目标知道的背景，只来自你说过并确认过的话。");
    expect(page.body).toContain("AI 产品经理，偏企业代理和模型平台");
    expect(page.body).toContain("上海、杭州，或远程");
    const menu = /<details class="menu" id="goal-menu">[\s\S]*?<\/details>/.exec(page.body)?.[0] ?? "";
    expect(menu).toContain("编辑");
    expect(menu).toContain("标记达成");
    expect(menu).toContain("结束目标");
    expect(menu.indexOf("结束目标")).toBeGreaterThan(menu.indexOf("标记达成"));
    expect(menu.indexOf("标记达成")).toBeGreaterThan(menu.indexOf("编辑"));
    expect(menu).toContain(`action="/goals/${ACTIVE}/achieve"`);
    expect(menu).toContain('type="submit"');
    expect(menu).toContain("menu-item-danger");
    expect(menu).toContain(`href="?dialog=end:${ACTIVE}"`);
    expect(menu).not.toContain("dialog=achieve");
    expect(menu).not.toContain('role="dialog"');

    const ended = await handler(get(`/goals/${ENDED}`));
    expect(ended.body).toContain("12月8日 达成");
    expect(ended.body).toContain("还没有。");
    expect(ended.body).not.toContain('id="goal-menu"');
    expect(ended.body).not.toContain("标记达成");
    expect(ended.body).not.toContain("结束目标");
    expect(ended.body).not.toContain("编辑");
    expect(ended.body).not.toContain("日前");

    store.write("goals", goalsFileSchema, {
      version: 1,
      items: [baseGoal({ id: "g_nodeadline01", title: "没有期限", deadline: null })],
    });
    const open = await handler(get("/goals/g_nodeadline01"));
    expect(open.body).toContain('id="goal-menu"');
    expect(open.body).not.toContain("日前");
    expect((await handler(get("/goals/g_missing00000"))).status).toBe(404);
    store.write("goals", goalsFileSchema, { version: 1, items: [baseGoal({ userId: "other" })] });
    expect((await handler(get("/goals/g_aaaaaaaaaaaa"))).status).toBe(404);
  });

  it("AC-6: 目标详情只列这个目标的未完成待办，已完成折叠只写标题；没有待办时不显示这一块", async () => {
    const { store, handler } = boot();
    loadGoals(store);
    loadTodos(store);
    const page = await handler(get(`/goals/${ACTIVE}`));
    expect(page.body).toContain(`id="todo-${NORTH}"`);
    expect(page.body).toContain(`id="todo-${RESUME}"`);
    expect(page.body).toContain(`id="todo-${PORTFOLIO}"`);
    expect(page.body).not.toContain(`id="todo-${REPEAT}"`);
    expect(page.body).not.toContain(`id="todo-${NOTES}"`);
    expect(page.body).not.toContain("起来活动、喝水");
    expect(page.body).not.toContain("整理 RAG 论文笔记");
    expect(page.body).not.toContain("已完成 ·");
    expect(page.body).toContain('value="/goals/g_p05goal00001"');
    const editing = await handler(get(`/goals/${ACTIVE}?dialog=edit:${NORTH}`));
    expect(editing.body).toContain("编辑待办");
    expect(editing.body).toContain('value="/goals/g_p05goal00001"');

    const todos = store.read("todos", todosFileSchema, { version: 1, items: [] });
    store.write("todos", todosFileSchema, {
      version: 1,
      items: todos.items.map((item) => (item.id === RESUME ? { ...item, status: "done" as const, doneAt: ISO } : item)),
    });
    const done = await handler(get(`/goals/${ACTIVE}`));
    expect(done.body).not.toContain(`id="todo-${RESUME}"`);
    const fold = /<details><summary>已完成 · 1<\/summary>[\s\S]*?<\/details>/.exec(done.body)?.[0] ?? "";
    expect(fold).toContain("修改简历第二版");
    expect(fold).not.toContain("月");
    expect(fold).not.toContain("todo-row");
    expect((await handler(get(`/goals/${ENDED}`))).body).not.toContain("<h2>待办</h2>");

    const moved = await handler(post(`/todos/${NORTH}/done`, fields({ nonce: "done00000001", ret: `/goals/${ACTIVE}` })));
    expect(moved.status).toBe(303);
    expect(moved.headers.location?.startsWith(`/goals/${ACTIVE}`)).toBe(true);
  });

  it("AC-7: 标记达成后跳回达成弹窗，三个数正确，随目标的追踪结束，待办不变", async () => {
    const { store, handler } = boot("2026-12-23T00:00:00.000Z");
    const goalId = "g_aaaaaaaaaaaa";
    const open = baseTodo({ id: "t_aaaaaaaaaaaa", title: "还没做", status: "open", doneAt: null });
    const doneA = baseTodo({ id: "t_bbbbbbbbbbbb", title: "做完一", status: "done", doneAt: ISO });
    const doneB = baseTodo({ id: "t_cccccccccccc", title: "做完二", status: "done", doneAt: ISO });
    store.write("goals", goalsFileSchema, { version: 1, items: [baseGoal({ createdAt: ISO })] });
    store.write("todos", todosFileSchema, { version: 1, items: [open, doneA, doneB] });
    store.write("materials", materialsFileSchema, {
      version: 1,
      items: [listMaterial("m_aaaaaaaaaaaa", goalId, null), listMaterial("m_bbbbbbbbbbbb", null, open.id)],
    });
    store.write("watches", watchesFileSchema, { version: 1, items: [withGoal("w_aaaaaaaaaaaa", goalId)] });
    const before = structuredClone(store.read("todos", todosFileSchema, { version: 1, items: [] }));
    const posted = await handler(post(`/goals/${goalId}/achieve`, fields({ nonce: "achv00000001", ret: `/goals/${goalId}` })));
    expect(posted.status).toBe(303);
    expect(posted.headers.location).toBe(`/goals/${goalId}?dialog=achieved:${goalId}`);
    const dialog = await handler(get(posted.headers.location ?? "/"));
    expect(dialog.body).toContain("目标达成");
    expect(dialog.body).toContain("作品集");
    expect(dialog.body).toContain("22 天");
    expect(dialog.body).toContain("用时");
    expect(dialog.body).toContain("2 件");
    expect(dialog.body).toContain("完成的待办");
    expect(dialog.body).toContain("2 份");
    expect(dialog.body).toContain("Lumi 准备的资料");
    expect(dialog.body).toContain('href="/chat"');
    expect(dialog.body).toContain("设新目标");
    expect(dialog.body).toContain("关闭");
    expect(store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("achieved");
    expect(store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0]).toMatchObject({
      status: "ended",
      endReason: "goal_ended",
    });
    expect(store.read("todos", todosFileSchema, { version: 1, items: [] })).toEqual(before);
  });

  it("AC-8: 结束说明随追踪数和待办数变化；确认后目标变为 abandoned", async () => {
    const goalId = "g_aaaaaaaaaaaa";
    const { store, handler } = boot();
    store.write("goals", goalsFileSchema, { version: 1, items: [baseGoal()] });
    const todos = [
      baseTodo({ id: "t_aaaaaaaaaaaa", title: "一件" }),
      baseTodo({ id: "t_bbbbbbbbbbbb", title: "两件" }),
      baseTodo({ id: "t_cccccccccccc", title: "三件", status: "done", doneAt: ISO }),
      baseTodo({ id: "t_dddddddddddd", title: "已删", status: "deleted", deletedAt: ISO, doneAt: null }),
    ];
    async function text(): Promise<string> {
      const response = await handler(get(`/goals/${goalId}?dialog=end:${goalId}`));
      return response.body;
    }
    store.write("todos", todosFileSchema, { version: 1, items: todos });
    store.write("watches", watchesFileSchema, {
      version: 1,
      items: [withGoal("w_aaaaaaaaaaaa", goalId), withGoal("w_bbbbbbbbbbbb", goalId), withGoal("w_cccccccccccc", goalId, true)],
    });
    const both = await text();
    expect(both).toContain("「作品集」会移到「已结束的目标」。随它的 2 项追踪会停止，挂在下面的 3 件待办保留。");

    store.write("watches", watchesFileSchema, { version: 1, items: [] });
    const onlyTodos = await text();
    expect(onlyTodos).toContain("「作品集」会移到「已结束的目标」。挂在下面的 3 件待办保留。");
    expect(onlyTodos).not.toContain("追踪会停止");

    store.write("watches", watchesFileSchema, { version: 1, items: [withGoal("w_aaaaaaaaaaaa", goalId), withGoal("w_bbbbbbbbbbbb", goalId)] });
    store.write("todos", todosFileSchema, { version: 1, items: [] });
    const onlyWatches = await text();
    expect(onlyWatches).toContain("「作品集」会移到「已结束的目标」。随它的 2 项追踪会停止。");
    expect(onlyWatches).not.toContain("待办保留");

    store.write("watches", watchesFileSchema, { version: 1, items: [] });
    const none = await text();
    expect(none).toContain("「作品集」会移到「已结束的目标」。");
    expect(none).not.toContain("追踪会停止");
    expect(none).not.toContain("待办保留");

    store.write("todos", todosFileSchema, { version: 1, items: [todos[0] as Todo] });
    store.write("watches", watchesFileSchema, { version: 1, items: [withGoal("w_aaaaaaaaaaaa", goalId)] });
    const posted = await handler(post(`/goals/${goalId}/abandon`, fields({ nonce: "abnd00000001", ret: `/goals/${goalId}` })));
    expect(posted.status).toBe(303);
    expect(posted.headers.location).toBe(`/goals/${goalId}`);
    expect(store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("abandoned");
    expect(store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0]?.endReason).toBe("goal_ended");
    expect(store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("open");
    const after = await handler(get(`/goals/${goalId}`));
    expect(after.body).toContain("12月14日 结束");
  });

  it("AC-10: 空目标、超长目标、不合法情况行和错误日期返回 400，错误在输入框下，收件箱没有新事件", async () => {
    const { store, handler } = boot();
    loadGoals(store);
    const edit = `/goals/${ACTIVE}/edit`;
    const ret = `/goals/${ACTIVE}`;
    const empty = await handler(post(edit, fields({
      nonce: "edit00000001",
      ret,
      title: "",
      deadline: "2026-12-20",
      context: "方向：还在",
    })));
    expect(empty.status).toBe(400);
    expect(empty.body).toContain("编辑目标");
    expect(empty.body.indexOf('name="title"')).toBeLessThan(empty.body.indexOf("目标不能为空"));
    expect(empty.body.indexOf("目标不能为空")).toBeLessThan(empty.body.indexOf('name="deadline"'));
    expect(empty.body).toContain('value="2026-12-20"');
    expect(store.read("events", eventsFileSchema, { version: 1, items: [] }).items).toHaveLength(0);

    const longTitle = "字".repeat(41);
    const long = await handler(post(edit, fields({
      nonce: "edit00000002",
      ret,
      title: longTitle,
      deadline: "",
      context: "",
    })));
    expect(long.status).toBe(400);
    expect(long.body).toContain("目标最多 40 个字");
    expect(long.body).toContain(longTitle);

    const context = await handler(post(edit, fields({
      nonce: "edit00000003",
      ret,
      title: "还在找",
      deadline: "2026-12-31",
      context: "方向：",
    })));
    expect(context.status).toBe(400);
    expect(context.body.indexOf('name="context"')).toBeLessThan(context.body.indexOf("第 1 行：内容不能为空"));
    expect(context.body).toContain("方向：");
    expect(context.body).toContain('value="还在找"');

    const date = await handler(post(`/goals/${ACTIVE}/date`, fields({
      nonce: "date00000001",
      ret,
      date: "2026-02-31",
    })));
    expect(date.status).toBe(400);
    expect(date.body).toContain("改日期 · 拿到 AI 产品经理 offer");
    expect(date.body.indexOf('name="date"')).toBeLessThan(date.body.indexOf("日期不对"));
    expect(date.body).toContain('value="2026-02-31"');
    expect(store.read("events", eventsFileSchema, { version: 1, items: [] }).items).toHaveLength(0);
    expect(store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0]?.title).toBe("拿到 AI 产品经理 offer");
  });

  it("AC-11: 改日期弹窗只有日期，提交后更新期限并跳回 ret", async () => {
    const { store, handler } = boot();
    loadGoals(store);
    const dialog = await handler(get(`/goals/${ACTIVE}?dialog=date:${ACTIVE}`));
    expect(dialog.body).toContain("改日期 · 拿到 AI 产品经理 offer");
    expect(dialog.body).toContain(">日期<");
    expect(dialog.body).toContain('type="date"');
    expect(dialog.body).not.toContain('name="time"');
    expect(dialog.body).not.toContain("时间（选填）");
    const posted = await handler(post(`/goals/${ACTIVE}/date`, fields({
      nonce: "date00000002",
      ret: `/goals/${ACTIVE}`,
      date: "2026-12-20",
    })));
    expect(posted.status).toBe(303);
    expect(posted.headers.location).toBe(`/goals/${ACTIVE}`);
    expect(store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0]?.deadline).toBe("2026-12-20");
  });

  it("AC-3: 保存时未改的情况行保持原 id 和 updatedAt", async () => {
    const { store, handler } = boot("2026-12-14T03:00:00.000Z");
    loadGoals(store);
    const posted = await handler(post(`/goals/${ACTIVE}/edit`, fields({
      nonce: "edit00000009",
      ret: `/goals/${ACTIVE}`,
      title: "拿到 AI 产品经理 offer",
      deadline: "2026-12-31",
      context: "方向：AI 产品经理，偏企业代理和模型平台\n城市：北京",
    })));
    expect(posted.status).toBe(303);
    const goal = store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0];
    expect(goal?.context[0]).toMatchObject({ id: "k_p05ctx000001", updatedAt: ISO, text: "AI 产品经理，偏企业代理和模型平台" });
    expect(goal?.context[1]?.text).toBe("北京");
    expect(goal?.context[1]?.id).not.toBe("k_p05ctx000002");
    expect(goal?.context[1]?.updatedAt).toBe("2026-12-14T03:00:00.000Z");
    expect(goal?.context[1]?.sourceMessageId).toBeNull();
  });

  it("AC-12: 目标标题和情况里的 script 被转义；新 POST 检查 Host、Origin、csrf，同一个 nonce 只入队一次", async () => {
    const { store, handler } = boot();
    const id = "g_scriptgoal01";
    const script = "<script>alert(1)</script>";
    store.write("goals", goalsFileSchema, {
      version: 1,
      items: [
        baseGoal({
          id,
          title: script,
          context: [{ id: "k_scriptctx001", label: "注", text: script, sourceMessageId: null, updatedAt: ISO }],
        }),
      ],
    });
    const paths = ["/", `/goals/${id}`, `/goals/${id}?dialog=edit:${id}`, `/goals/${id}?dialog=end:${id}`, `/goals/${id}?dialog=achieved:${id}`, `/goals/${id}?dialog=date:${id}`];
    for (const path of paths) {
      const response = await handler(get(path));
      expect(withoutLumiScript(response.body).toLowerCase()).not.toContain("<script");
      expect(response.body).toContain("&lt;script&gt;");
      expect(tagEventAttributes(response.body)).toEqual([]);
    }

    const before = store.read("events", eventsFileSchema, { version: 1, items: [] }).items.length;
    const target = `/goals/${id}/edit`;
    const body = { title: "安全标题", deadline: "", context: "" };
    expect((await handler(post(target, fields(body), { host: "evil.test:1" }))).status).toBe(403);
    expect((await handler(post(target, fields(body), { origin: "http://evil.test" }))).status).toBe(403);
    expect((await handler(post(target, { nonce: "csrf00000001", ret: "/", ...body }, { host: hostHeader(), origin: originHeader() }))).status).toBe(403);
    expect((await handler(post(target, { csrf: FIXED_CSRF, ret: "/", ...body }))).status).toBe(400);
    expect(store.read("events", eventsFileSchema, { version: 1, items: [] }).items).toHaveLength(before);

    const nonce = "same00000001";
    const first = await handler(post(target, fields({ nonce, ret: `/goals/${id}`, title: "第一次标题", deadline: "", context: "" })));
    const second = await handler(post(target, fields({ nonce, ret: `/goals/${id}`, title: "第二次标题", deadline: "", context: "" })));
    expect(first.status).toBe(303);
    expect(second.status).toBe(303);
    const events = store.read("events", eventsFileSchema, { version: 1, items: [] }).items;
    expect(events).toHaveLength(1);
    expect(store.read("goals", goalsFileSchema, { version: 1, items: [] }).items[0]?.title).toBe("第一次标题");
  });

  it("AC-8: 结束弹窗的危险按钮会提交 abandon", async () => {
    const { handler, store } = boot();
    loadGoals(store);
    const dialog = await handler(get(`/goals/${ACTIVE}?dialog=end:${ACTIVE}`));
    expect(dialog.body).toContain("结束这个目标？");
    expect(dialog.body).toContain(`action="/goals/${ACTIVE}/abandon"`);
    expect(dialog.body).toContain("btn-danger");
  });
});
