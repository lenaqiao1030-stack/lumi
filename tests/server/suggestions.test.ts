import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { enqueue } from "../../src/pa/inbox.js";
import { escapeHtml } from "../../src/page/render.js";
import {
  eventsFileSchema,
  runSchema,
  runsFileSchema,
  suggestionSchema,
  suggestionsFileSchema,
  todoSchema,
  todosFileSchema,
  type Run,
  type Suggestion,
  type Todo,
} from "../../src/schemas/index.js";
import {
  createHarness,
  emptyEvents,
  FIXED_CSRF,
  getRequest,
  postForm,
  tagEventAttributes,
} from "./helpers/harness.js";
import { withoutLumiScript } from "../helpers/page-script.js";

const NOW = new Date(2026, 11, 16, 9, 0, 0, 0);
const TODO = "t_board0000001";
const TRIM_TODO = "t_idle00000001";
const CARD = "s_board0000001";
const TRIM_CARD = "s_trim00000001";
const RUN = "r_source000001";

const running: { stop(): void }[] = [];

afterEach(() => {
  for (const worker of running) worker.stop();
  running.length = 0;
});

function boot() {
  const harness = createHarness({ realNow: () => NOW });
  harness.worker.start();
  running.push(harness.worker);
  return harness;
}

function todo(fields: Partial<Todo> = {}): Todo {
  return todoSchema.parse({
    id: TODO,
    userId: "me",
    title: "Northwind 面试",
    kind: "once",
    date: "2026-12-20",
    time: "10:00",
    remind: "none",
    repeat: null,
    repeatLog: null,
    goalId: null,
    order: 1,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: new Date(2026, 11, 7, 9, 0).toISOString(),
    trimAsked: false,
    sourceMessageId: null,
    createdAt: NOW.toISOString(),
    ...fields,
  });
}

function timeChange(fields: Partial<Suggestion> = {}): Suggestion {
  return suggestionSchema.parse({
    id: CARD,
    userId: "me",
    kind: "time_change",
    todoId: TODO,
    goalId: null,
    materialId: null,
    runId: RUN,
    headline: "截止提前到12月17日",
    proposedDate: "2026-12-17",
    proposedTime: "12:00",
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: NOW.toISOString(),
    shownAt: NOW.toISOString(),
    resolvedAt: null,
    ...fields,
  });
}

function trimCard(fields: Partial<Suggestion> = {}): Suggestion {
  return suggestionSchema.parse({
    id: TRIM_CARD,
    userId: "me",
    kind: "trim",
    todoId: TRIM_TODO,
    goalId: null,
    materialId: null,
    runId: null,
    headline: "整理笔记",
    proposedDate: "2026-12-21",
    proposedTime: null,
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: NOW.toISOString(),
    shownAt: NOW.toISOString(),
    resolvedAt: null,
    ...fields,
  });
}

function sourceRun(title: string): Run {
  return runSchema.parse({
    id: RUN,
    userId: "me",
    watchId: "w_watch0000001",
    scheduledFor: NOW.toISOString(),
    status: "ok",
    outcome: "relevant",
    timeChange: { date: "2026-12-17", time: "12:00" },
    body: "截止提前到12月17日[s1]",
    sources: [{ id: "s1", url: "https://example.com/a", title }],
    retryOf: null,
    jobId: null,
    createdAt: NOW.toISOString(),
  });
}

function form(extra: Record<string, string> = {}): Record<string, string> {
  return { csrf: FIXED_CSRF, nonce: "abc123def456", ret: "/", ...extra };
}

describe("suggestion board", () => {
  it("AC-13: 看板按时间变更卡显示标题、headline、来源、改日期链接和保持不变", async () => {
    const harness = boot();
    harness.store.write("todos", todosFileSchema, { version: 1, items: [todo()] });
    harness.store.write("runs", runsFileSchema, { version: 1, items: [sourceRun("招生简章")] });
    harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [timeChange()] });
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).toContain("Lumi 的建议");
    expect(page.body).toContain("待确认 · Northwind 面试");
    expect(page.body).toContain("截止提前到12月17日");
    expect(page.body).toContain("来源：招生简章");
    expect(page.body).toContain(`/?dialog=date:${TODO}&amp;d=2026-12-17&amp;t=12:00`);
    expect(page.body).toContain(`action="/suggestions/${CARD}/keep"`);
    expect(page.body).toContain("保持不变");
    expect(page.body).toContain("改日期");
  });

  it("AC-14: 看板按建议清理卡显示天数、下周一改日期、删除确认和保留", async () => {
    const harness = boot();
    harness.store.write("todos", todosFileSchema, {
      version: 1,
      items: [todo({ id: TRIM_TODO, title: "整理笔记", date: null, time: null })],
    });
    harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [trimCard()] });
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).toContain("建议清理");
    expect(page.body).toContain("整理笔记");
    expect(page.body).toContain("9 天没动");
    expect(page.body).toContain(`/?dialog=date:${TRIM_TODO}&amp;d=2026-12-21`);
    expect(page.body).not.toContain(`date:${TRIM_TODO}&amp;d=2026-12-21&amp;t=`);
    expect(page.body).toContain(`/?dialog=delete:${TRIM_TODO}`);
    expect(page.body).toContain(`action="/suggestions/${TRIM_CARD}/retain"`);
    expect(page.body).toContain("保留");
    expect(page.body).toContain("删除");
  });

  it("AC-15: 没有可见的卡时,页面上没有「Lumi 的建议」", async () => {
    const empty = boot();
    const bare = await empty.handler(getRequest("/", {}, empty.port));
    expect(bare.body).not.toContain("Lumi 的建议");

    const hidden = boot();
    hidden.store.write("todos", todosFileSchema, { version: 1, items: [todo({ status: "done", doneAt: NOW.toISOString() })] });
    hidden.store.write("suggestions", suggestionsFileSchema, {
      version: 1,
      items: [
        timeChange({ status: "shown" }),
        timeChange({
          id: "s_queued000001",
          status: "queued",
          queuedFor: "2026-12-17",
          shownAt: null,
          todoId: TODO,
        }),
      ],
    });
    const page = await hidden.handler(getRequest("/", {}, hidden.port));
    expect(page.body).not.toContain("Lumi 的建议");
  });

  it("AC-16: keep 把时间变更标成已保持并不再显示;对建议清理发 keep 不改数据", async () => {
    const harness = boot();
    harness.store.write("todos", todosFileSchema, {
      version: 1,
      items: [todo(), todo({ id: TRIM_TODO, title: "整理笔记", date: null, time: null, trimAsked: true })],
    });
    const trim = trimCard();
    harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [timeChange(), trim] });
    const kept = await harness.handler(postForm(`/suggestions/${CARD}/keep`, form(), {}, harness.port));
    expect(kept.status).toBe(303);
    expect(kept.headers.location).toBe("/");
    const afterKeep = harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    expect(afterKeep.find((item) => item.id === CARD)).toMatchObject({ status: "resolved", resolution: "kept" });
    const board = await harness.handler(getRequest("/", {}, harness.port));
    expect(board.body).not.toContain("截止提前到12月17日");
    const ignored = await harness.handler(postForm(`/suggestions/${TRIM_CARD}/keep`, form({ nonce: "abc123def457" }), {}, harness.port));
    expect(ignored.status).toBe(303);
    expect(harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items.find((item) => item.id === TRIM_CARD)).toEqual(trim);
  });

  it("AC-17: retain 标成已保留,之后的 trim 到点不再为这条待办出卡", async () => {
    const harness = boot();
    const idle = todo({ id: TRIM_TODO, title: "整理笔记", date: null, time: null, trimAsked: false });
    harness.store.write("todos", todosFileSchema, { version: 1, items: [idle] });
    const first = enqueue(
      harness.store.read("events", eventsFileSchema, emptyEvents()),
      { userId: "me", type: "timer_due", payload: { kind: "trim", targetId: null, scheduledFor: NOW.toISOString() } },
      NOW,
      () => 0.2,
    );
    harness.store.write("events", eventsFileSchema, first.file);
    harness.worker.kick();
    await harness.worker.waitFor(first.event.id, 1000);
    const created = harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    expect(created).toHaveLength(1);
    expect(created[0]?.kind).toBe("trim");
    const id = created[0]?.id ?? "";
    const response = await harness.handler(postForm(`/suggestions/${id}/retain`, form(), {}, harness.port));
    expect(response.status).toBe(303);
    expect(harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items[0]).toMatchObject({
      status: "resolved",
      resolution: "retained",
    });
    const secondAt = new Date(NOW.getTime() + 86_400_000).toISOString();
    const second = enqueue(
      harness.store.read("events", eventsFileSchema, emptyEvents()),
      { userId: "me", type: "timer_due", payload: { kind: "trim", targetId: null, scheduledFor: secondAt } },
      NOW,
      () => 0.4,
    );
    harness.store.write("events", eventsFileSchema, second.file);
    harness.worker.kick();
    await harness.worker.waitFor(second.event.id, 1000);
    const left = harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    expect(left).toHaveLength(1);
    expect(left[0]?.resolution).toBe("retained");
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).not.toContain("Lumi 的建议");
  });

  it("AC-18: 改日期弹窗预填新时间,确定后待办改期且卡片消失", async () => {
    const harness = boot();
    harness.store.write("todos", todosFileSchema, { version: 1, items: [todo()] });
    harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [timeChange()] });
    const dialog = await harness.handler(getRequest(`/?dialog=date:${TODO}&d=2026-12-17&t=12:00`, {}, harness.port));
    expect(dialog.body).toContain('value="2026-12-17"');
    expect(dialog.body).toContain('value="12:00"');
    const saved = await harness.handler(
      postForm(`/todos/${TODO}/date`, form({ date: "2026-12-17", time: "12:00" }), {}, harness.port),
    );
    expect(saved.status).toBe(303);
    const updated = harness.store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0];
    expect(updated?.date).toBe("2026-12-17");
    expect(updated?.time).toBe("12:00");
    expect(harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items[0]).toMatchObject({
      status: "resolved",
      resolution: "changed",
    });
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).not.toContain("Lumi 的建议");
  });

  it("AC-20: 缺 nonce 返回 400,CSRF 不对返回 403;别人的建议不显示也不能处理", async () => {
    const harness = boot();
    const foreign = timeChange({ id: "s_other0000001", userId: "other", headline: "别人的变化" });
    harness.store.write("todos", todosFileSchema, { version: 1, items: [todo()] });
    harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [timeChange(), foreign] });
    const missing = await harness.handler(
      postForm(`/suggestions/${CARD}/keep`, { csrf: FIXED_CSRF, ret: "/" }, {}, harness.port),
    );
    expect(missing.status).toBe(400);
    const forged = await harness.handler(
      postForm(`/suggestions/${CARD}/keep`, form({ csrf: "not-the-token" }), {}, harness.port),
    );
    expect(forged.status).toBe(403);
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).toContain("截止提前到12月17日");
    expect(page.body).not.toContain("别人的变化");
    const denied = await harness.handler(
      postForm("/suggestions/s_other0000001/keep", form({ nonce: "abc123def458" }), {}, harness.port),
    );
    expect(denied.status).toBe(404);
    expect(harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items.find((item) => item.id === "s_other0000001")).toEqual(foreign);
    expect(harness.store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items.find((item) => item.id === CARD)?.status).toBe("shown");
  });

  it("AC-22: headline、待办标题和来源标题被转义,页面不加脚本", async () => {
    const harness = boot();
    const title = "<script>alert(1)</script>";
    const headline = `a<b>&"c'`;
    const source = "src'onload";
    harness.store.write("todos", todosFileSchema, { version: 1, items: [todo({ title })] });
    harness.store.write("runs", runsFileSchema, { version: 1, items: [sourceRun(source)] });
    harness.store.write("suggestions", suggestionsFileSchema, { version: 1, items: [timeChange({ headline })] });
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).toContain(escapeHtml(title));
    expect(page.body).toContain(escapeHtml(headline));
    expect(page.body).toContain(escapeHtml("来源：" + source));
    expect(withoutLumiScript(page.body).toLowerCase()).not.toContain("<script");
    expect(tagEventAttributes(page.body)).toEqual([]);
  });

  it("AC-23: copy.ts 新增文案通过 P-04 的扫描测试", () => {
    const source = readFileSync(join(process.cwd(), "src/server/copy.ts"), "utf8");
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) => match[0].slice(1, -1));
    const added = literals.filter((text) => /Lumi 的建议|待确认 ·|建议清理|天没动|来源：|改日期|保持不变|保留/.test(text));
    expect(added.length).toBeGreaterThan(0);
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待", "演示版"];
    for (const literal of added) {
      for (const word of banned) expect(literal).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(literal)) expect(literal).not.toMatch(/[,:;?!()]/);
    }
  });
});
