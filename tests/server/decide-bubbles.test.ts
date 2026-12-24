import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createStoreUndoRegistry } from "../../src/pa/undo-store.js";
import { createWorker } from "../../src/pa/worker.js";
import {
  goalsFileSchema, runSchema, runsFileSchema, suggestionSchema, suggestionsFileSchema, todosFileSchema, undoFileSchema,
  type Suggestion, type Todo,
} from "../../src/schemas/index.js";
import { createHandler } from "../../src/server/handler.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { themeCss } from "../../src/server/theme.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";
import { GOAL_A, makeGoal, makeTodo } from "../helpers/chat-harness.js";
import { openPicker } from "../helpers/picker-page.js";
import { DEFAULT_PORT, FIXED_CSRF, getRequest, postForm } from "./helpers/harness.js";

const TALK = "t_talk00000001";
const REVIEW = "t_review000001";
const LATE = "t_late00000001";
const CARD = "s_talk00000001";
const LATE_CARD = "s_late00000001";
const RUN = "r_talk00000001";
const NONE = { version: 1 as const, items: [] };

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/** 一个服务实例:数据共用,内存各自独立 */
function instance(store: Store, time: { now: Date }) {
  const clock = { now: () => time.now };
  const undo = createStoreUndoRegistry(store, () => time.now.getTime());
  const worker = createWorker({ store, clock, userId: "me", random: Math.random, runBriefingJob: async () => ({ reportId: null }), undo });
  worker.start();
  stops.push(() => worker.stop());
  return createHandler({
    store, clock, userId: "me", port: DEFAULT_PORT, csrfToken: FIXED_CSRF, rules: DEFAULT_RULES, worker,
    undoState: { isActive: (id, now) => undo.isActive(id, now.getTime()) },
    readReport: () => null, briefingJobState: () => worker.briefingJobState(),
  });
}

function suggestion(fields: Partial<Suggestion>): Suggestion {
  return suggestionSchema.parse({
    id: CARD, userId: "me", kind: "time_change", todoId: TALK, goalId: null, materialId: null, runId: RUN, headline: "线上分享改到周四 14:00",
    proposedDate: "2026-12-24", proposedTime: "14:00", status: "shown", queuedFor: null, resolution: null,
    createdAt: "2026-12-21T00:00:00.000Z", shownAt: "2026-12-21T00:00:00.000Z", resolvedAt: null, ...fields,
  });
}

function boot(body = "改到周四 14:00，会后有回放") {
  const store = createMemoryStore();
  const time = { now: new Date(2026, 11, 21, 9, 0, 0, 0) };
  store.write("goals", goalsFileSchema, { version: 1, items: [makeGoal({ id: GOAL_A })] });
  store.write("todos", todosFileSchema, {
    version: 1,
    items: [
      makeTodo({ id: TALK, title: "看线上分享", date: "2026-12-23", time: null, goalId: null, order: 1 }),
      makeTodo({ id: REVIEW, title: "记忆方案评审", date: "2026-12-24", time: "14:00", goalId: GOAL_A, order: 2 }),
      makeTodo({ id: LATE, title: "整理用户访谈", date: "2026-12-20", time: null, goalId: GOAL_A, order: 3 }),
    ],
  });
  store.write("runs", runsFileSchema, {
    version: 1,
    items: [runSchema.parse({
      id: RUN, userId: "me", watchId: "w_talk00000001", scheduledFor: "2026-12-21T00:00:00.000Z", status: "ok", outcome: "relevant",
      timeChange: { date: "2026-12-24", time: "14:00" }, body, sources: [{ id: "s1", url: "https://example.com/a", title: "活动页" }],
      retryOf: null, jobId: null, createdAt: "2026-12-21T00:00:00.000Z",
    })],
  });
  store.write("suggestions", suggestionsFileSchema, {
    version: 1,
    items: [suggestion({}), suggestion({ id: LATE_CARD, kind: "overdue", todoId: LATE, runId: null, headline: "整理用户访谈", proposedDate: "2026-12-21", proposedTime: null })],
  });
  return { store, time, handler: instance(store, time) };
}

let turn = 0;
function form(path: string, extra: Record<string, string> = {}) {
  turn += 1;
  return postForm(path, { csrf: FIXED_CSRF, nonce: `tap${String(turn).padStart(9, "0")}`, ret: "/", ...extra }, {}, DEFAULT_PORT);
}
const todoOf = (store: Store, id: string): Todo | undefined => store.read("todos", todosFileSchema, NONE).items.find((item) => item.id === id);
const cardOf = (store: Store, id: string) => store.read("suggestions", suggestionsFileSchema, NONE).items.find((item) => item.id === id);
const undoIn = (location: string | undefined): string => /undo=(u_[a-z0-9]{12})/.exec(location ?? "")?.[1] ?? "";

describe("P-45 泡泡一点即改", () => {
  it("AC-7: 点一下就改好日期、卡片消失;保持不变同样可以撤销", async () => {
    const { store, handler } = boot();
    const page = (await handler(getRequest("/", {}))).body;
    expect(page).toContain('data-kind="clash"');
    expect(page).toContain('data-moved="12月24日 周四 14:00" data-note="和记忆方案评审撞了"');
    const clash = /<article[^>]*data-kind="clash"[^>]*>((?:<p>[^<]*<\/p>)+)/.exec(page)?.[1] ?? "";
    expect([...clash.matchAll(/<p>([^<]*)<\/p>/g)].map((match) => match[1])).toEqual(["待确认 · 看线上分享", "12月24日 周四 14:00，和「记忆方案评审」撞了", "会后有回放", "来源：活动页"]);
    expect(page).toContain("12月20日 周日到期，12月24日 周四就是「记忆方案评审」。今天补上？");
    const late = await handler(form(`/todos/${LATE}/date`, { date: "2026-12-21", time: "" }));
    expect(late.status).toBe(303);
    expect(todoOf(store, LATE)?.date).toBe("2026-12-21");
    const after = (await handler(getRequest(late.headers.location ?? "/", {}))).body;
    expect(after).toContain("「整理用户访谈」改到今天");
    expect(after).not.toContain('data-kind="overdue"');
    const kept = await handler(form(`/suggestions/${CARD}/keep`));
    expect(cardOf(store, CARD)).toMatchObject({ status: "resolved", resolution: "kept" });
    expect(todoOf(store, TALK)?.date).toBe("2026-12-23");
    await handler(form(`/undo/${undoIn(kept.headers.location)}`));
    expect(cardOf(store, CARD)?.status).toBe("shown");
    expect((await handler(form(`/todos/${TALK}/date`, { date: "2026-13-99", time: "" }))).status).toBe(400);
    expect((await handler(form(`/suggestions/${CARD}/change`))).status).toBe(404);
  });

  it("AC-6: 改看回放后不再占具体时间;来源没写回放就没有这个按钮", async () => {
    const { store, handler } = boot();
    await handler(form(`/suggestions/${CARD}/replay`));
    expect(todoOf(store, TALK)).toMatchObject({ title: "看线上分享（回放）", date: "2026-12-24", time: null });
    const plain = boot("改到周四 14:00");
    expect((await plain.handler(getRequest("/", {}))).body).not.toContain("改看回放");
  });

  it("AC-8: 撤销在另一个服务实例上也有效;超过 30 秒无效,快照会被清掉", async () => {
    const { store, time, handler } = boot();
    const other = instance(store, time);
    const first = await handler(form(`/todos/${TALK}/date`, { date: "2026-12-24", time: "14:00" }));
    expect(todoOf(store, TALK)).toMatchObject({ date: "2026-12-24", time: "14:00" });
    expect((await other(getRequest(first.headers.location ?? "", {}))).body).toContain('class="toast"');
    await other(form(`/undo/${undoIn(first.headers.location)}`));
    expect(todoOf(store, TALK)).toMatchObject({ date: "2026-12-23", time: null });
    expect(cardOf(store, CARD)?.status).toBe("shown");
    const second = await handler(form(`/todos/${TALK}/date`, { date: "2026-12-24", time: "14:00" }));
    time.now = new Date(time.now.getTime() + 31_000);
    await other(form(`/undo/${undoIn(second.headers.location)}`));
    expect(todoOf(store, TALK)?.date).toBe("2026-12-24");
    expect(store.read("undo", undoFileSchema, NONE).items).toEqual([]);
  });

  it("AC-9: 看板上「怎么样了?」是带输入框和跳过的卡片,待办页和目标页仍是顶部的输入条", async () => {
    const { handler } = boot();
    const done = await handler(form(`/todos/${REVIEW}/done`));
    expect(done.headers.location).toContain(`ask=${REVIEW}`);
    const page = (await handler(getRequest(done.headers.location ?? "", {}))).body;
    const ask = /<article[^>]*data-kind="done"[\s\S]*?<\/article>/.exec(page)?.[0] ?? "";
    expect(ask).toContain("怎么样了？");
    expect(ask).toContain('action="/chat"');
    expect(ask).toContain(`value="goal:${GOAL_A}"`);
    expect(ask).toContain("data-skip");
    expect(page).not.toContain('<div class="ask">');
    for (const path of [`/todos/${REVIEW}`, `/goals/${GOAL_A}`]) {
      expect((await handler(getRequest(`${path}?ask=${REVIEW}`, {}))).body).toContain('<main>\n<div class="ask">');
    }
  });

  it("AC-10: 脚本最多放 3 个泡泡,一起出现时只响一次", () => {
    const js = readFileSync(join(process.cwd(), "public/lumi.js"), "utf8");
    for (const name of ["SLOTS", "SLOTS_M"]) {
      const slots = new RegExp(`const ${name} = (\\[\\[.*\\]\\]);`).exec(js)?.[1] ?? "[]";
      expect(JSON.parse(slots)).toHaveLength(3);
    }
    expect(js).toContain("readCards().slice(0, SLOTS.length)");
    expect(js).toContain("if (performance.now() - askedAt < 4000) return null;");
  });

  it("AC-7: 撤销提示底色不透明;手机上面板开着时停在面板正上方", () => {
    const rule = /\n\.toast \{[^}]*\}/.exec(themeCss())?.[0] ?? "";
    expect(rule).toContain("background: var(--color-surface-solid)");
    expect(rule).toContain("bottom: var(--lumi-lift, var(--space-lg))");
    expect(readFileSync(join(process.cwd(), "public/lumi.js"), "utf8")).toContain('root.style.setProperty("--lumi-lift", next)');
  });

  it("AC-11: 按钮在没有脚本时也能完成同样的事;减少动态效果时撤销提示仍停留", async () => {
    const { handler } = boot();
    const page = (await handler(getRequest("/", {}))).body;
    for (const action of ["replay", "keep"]) expect(page).toContain(`<form method="post" action="/suggestions/${CARD}/${action}">`);
    expect(page).toContain(`<form method="post" action="/todos/${LATE}/done">`);
    const reduced = themeCss().slice(themeCss().indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain(".toast { animation-delay: var(--undo-wait) !important; }");
    expect(reduced).not.toContain("--undo-wait: 0s");
    expect(readFileSync(join(process.cwd(), "public/lumi.js"), "utf8")).toContain("if (RM) return Promise.resolve();");
  });

  it("AC-16: 看板的卡片和「···」、待办详情、目标页的「改日期」是同一个入口;重复的和做完的没有", async () => {
    const { store, handler } = boot();
    const file = store.read("todos", todosFileSchema, NONE);
    store.write("todos", todosFileSchema, {
      ...file,
      items: [...file.items, makeTodo({ id: "t_active000001", title: "起来活动", kind: "repeat", repeat: { everyMinutes: 60, from: "10:00", to: "18:00", days: "everyday" }, repeatLog: { date: "2026-12-21", count: 0 }, date: null, time: null, goalId: GOAL_A, order: 4 })],
    });
    const entries = async (path: string) => [...(await handler(getRequest(path, {}))).body.matchAll(/<a([^>]*)>改日期<\/a>/g)].map((match) => match[1] ?? "");
    const board = await entries("/");
    expect(board).toHaveLength(5);
    for (const [path, count] of [[`/todos/${TALK}`, 1], [`/goals/${GOAL_A}`, 2], ["/todos/t_active000001", 0]] as const) {
      const found = await entries(path);
      expect(found, path).toHaveLength(count);
      board.push(...found);
    }
    for (const attrs of board) expect(attrs).toMatch(/href="[^"]*\?dialog=date:t_[^"]*"[^>]* data-pick="t_\w+" data-title="[^"]+" data-old="[\d-]+" data-date="[\d-]+"/);
    await handler(form(`/todos/${TALK}/done`));
    expect(await entries(`/todos/${TALK}`)).toHaveLength(0);
  });

  it("AC-17: 日期选择能选别的日期、改时间、清空时间,撤销后待办和卡片都回来", async () => {
    const { store, handler } = boot();
    let undo = "";
    const submit = async (action: string, fields: Record<string, string>): Promise<void> => {
      undo = undoIn((await handler(postForm(action, fields, {}, DEFAULT_PORT))).headers.location);
    };
    const page = openPicker((await handler(getRequest("/", {}))).body, "/todos", submit);
    const card = page.links().find((link) => link.dataset.card === CARD);
    if (card === undefined) throw new Error("卡片上没有「改日期」");
    page.open(card);
    expect(page.get("#lumi-pick-n").textContent).toBe("看线上分享");
    expect(page.picked()).toEqual(["2026-12-24"]);
    expect(page.day("2026-12-23").getAttribute("class")).toBe("old");
    expect(page.day("2026-12-21").getAttribute("aria-current")).toBe("date");
    expect(page.get('[name="time"]').value).toBe("14:00");
    page.button("明天").fire("click");
    expect(page.picked()).toEqual(["2026-12-22"]);
    expect(todoOf(store, TALK)?.date).toBe("2026-12-23");
    page.button("›").fire("click");
    expect(page.get("#lumi-pick-m").textContent).toBe("2027年1月");
    page.day("2027-01-05").fire("click");
    page.type("25:00");
    await page.ok();
    expect(page.get("#lumi-pick-e").textContent).toBe("时间要写成 09:00 这样");
    expect(todoOf(store, TALK)?.date).toBe("2026-12-23");
    page.type("930");
    await page.ok();
    expect(todoOf(store, TALK)).toMatchObject({ date: "2027-01-05", time: "09:30" });
    expect(cardOf(store, CARD)?.status).toBe("resolved");
    expect((await handler(getRequest(`/?undo=${undo}`, {}))).body).toContain("「看线上分享」改到2027年1月5日 周二 09:30");
    await handler(form(`/undo/${undo}`));
    expect(todoOf(store, TALK)).toMatchObject({ date: "2026-12-23", time: null });
    expect(cardOf(store, CARD)?.status).toBe("shown");
    page.button("清空").fire("click");
    page.get('[name="nonce"]').value = "tapclear0001";
    await page.ok();
    expect(todoOf(store, TALK)).toMatchObject({ date: "2027-01-05", time: null });
  });

  it("AC-18: 只用键盘能选好日期;Esc 关闭后焦点回到原来的按钮;读屏念完整日期", async () => {
    const { store, handler } = boot();
    const submit = (action: string, fields: Record<string, string>) => handler(postForm(action, fields, {}, DEFAULT_PORT));
    const page = openPicker((await handler(getRequest(`/todos/${TALK}`, {}))).body, `/todos/${TALK}`, submit);
    const link = page.links()[0];
    if (link === undefined) throw new Error("待办详情没有「改日期」");
    page.open(link);
    expect(page.box()?.getAttribute("role")).toBe("dialog");
    expect(page.active().dataset.day).toBe("2026-12-23");
    expect(page.active().getAttribute("aria-label")).toBe("2026年12月23日，星期三，原来的日期");
    page.key("ArrowDown");
    page.key("ArrowRight");
    page.key("ArrowRight");
    expect(page.active().getAttribute("aria-label")).toBe("2027年1月1日，星期五");
    page.key("PageUp");
    page.key("End");
    expect(page.active().dataset.day).toBe("2026-12-06");
    page.key("Escape");
    expect(page.box()).toBeNull();
    expect(page.active().tag).toBe("summary");
    expect(todoOf(store, TALK)?.date).toBe("2026-12-23");
    page.open(link);
    page.key("ArrowLeft");
    page.key("ArrowLeft");
    expect(page.active().getAttribute("aria-label")).toBe("2026年12月21日，星期一，今天");
    page.key("Enter");
    await page.done();
    expect(todoOf(store, TALK)?.date).toBe("2026-12-21");
  });

  it("AC-19: 没有脚本时「改日期」打开弹窗,新日期已经填好,改完同样能撤销", async () => {
    const { store, handler } = boot();
    const board = (await handler(getRequest("/", {}))).body;
    const href = new RegExp(`href="([^"]+)"[^>]*data-card="${CARD}"`).exec(board)?.[1]?.replaceAll("&amp;", "&") ?? "";
    const dialog = /<div[^>]*role="dialog"[\s\S]*?<\/form>/.exec((await handler(getRequest(href, {}))).body)?.[0] ?? "";
    expect(dialog).toContain(`action="/todos/${TALK}/date"`);
    expect(dialog).toContain('value="2026-12-24"');
    expect(dialog).toContain('value="14:00"');
    const done = await handler(form(`/todos/${TALK}/date`, { date: "2026-12-25", time: "" }));
    expect(todoOf(store, TALK)?.date).toBe("2026-12-25");
    await handler(form(`/undo/${undoIn(done.headers.location)}`));
    expect(todoOf(store, TALK)?.date).toBe("2026-12-23");
    expect(themeCss()).toContain('[role="dialog"] > form > div:last-of-type { margin-bottom: var(--space-lg); }');
  });

  it("AC-20: 每张卡的按钮照产品文档:文字写死,最多 3 个,只有最左边一个主按钮,删除要再确认", async () => {
    const { store, handler } = boot();
    const buttons = (page: string, kind: string): [string, string][] => {
      const card = new RegExp(`<article[^>]*data-kind="${kind}"[\\s\\S]*?</article>`).exec(page)?.[0] ?? "";
      return [...card.matchAll(/<(?:a|button)[^>]*class="btn-(\w+)"[^>]*>([^<]*)</g)].map((match) => [match[2] ?? "", match[1] ?? ""]);
    };
    const board = (await handler(getRequest("/", {}))).body;
    expect(buttons(board, "clash")).toEqual([["改看回放", "primary"], ["改日期", "secondary"], ["保持不变", "secondary"]]);
    expect(buttons(board, "overdue")).toEqual([["改日期", "primary"], ["标记完成", "secondary"], ["删除", "secondary"]]);
    expect(board.match(/<article[\s\S]*?<\/article>/g)?.join("")).not.toMatch(/<p><a[^>]*>改日期/);
    expect(buttons((await boot("改到周四 14:00").handler(getRequest("/", {}))).body, "clash")).toEqual([["改日期", "primary"], ["保持不变", "secondary"]]);
    expect((await handler(getRequest(`/?dialog=delete:${LATE}`, {}))).body).toContain(`action="/todos/${LATE}/delete"`);
    expect(todoOf(store, LATE)).toBeDefined();
    await handler(form(`/todos/${REVIEW}/date`, { date: "2026-12-30", time: "" }));
    const change = (await handler(getRequest("/", {}))).body;
    expect(change).toContain('data-kind="change"');
    expect(change).toContain('data-moved="改到12月24日 周四 14:00"');
    expect(buttons(change, "change")).toEqual([["改日期", "primary"], ["保持不变", "secondary"]]);
  });
});
