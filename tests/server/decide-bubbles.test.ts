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
    expect(page).toContain('data-moved="和记忆方案评审撞了"');
    for (const label of ["改看回放", "改到周四 14:00", "保持不变", "改日期"]) expect(page).toContain(`>${label}<`);
    const clash = /<article[^>]*data-kind="clash"[^>]*>((?:<p>[^<]*<\/p>)+)/.exec(page)?.[1] ?? "";
    expect([...clash.matchAll(/<p>([^<]*)<\/p>/g)].map((match) => match[1])).toEqual(["待确认 · 看线上分享", "周四 14:00，和「记忆方案评审」撞了", "会后有回放", "来源：活动页"]);
    expect(page).toContain("昨天到期，周四就是「记忆方案评审」。今天补上？");
    const late = await handler(form(`/suggestions/${LATE_CARD}/change`, { date: "2026-12-21" }));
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
    expect((await handler(form(`/suggestions/${CARD}/change`, { date: "2026-13-99" }))).status).toBe(400);
  });

  it("AC-6: 改看回放后不再占具体时间;来源没写回放就没有这个按钮", async () => {
    const { store, handler } = boot();
    await handler(form(`/suggestions/${CARD}/replay`));
    expect(todoOf(store, TALK)).toMatchObject({ title: "看线上分享（回放）", date: "2026-12-24", time: null });
    const plain = boot("改到周四 14:00");
    expect((await plain.handler(getRequest("/", {}))).body).not.toContain("改看回放");
  });

  it("AC-8: 撤销在另一个服务实例上也有效;超过 5 秒无效,快照会被清掉", async () => {
    const { store, time, handler } = boot();
    const other = instance(store, time);
    const first = await handler(form(`/suggestions/${CARD}/change`));
    expect(todoOf(store, TALK)).toMatchObject({ date: "2026-12-24", time: "14:00" });
    expect((await other(getRequest(first.headers.location ?? "", {}))).body).toContain('class="toast"');
    await other(form(`/undo/${undoIn(first.headers.location)}`));
    expect(todoOf(store, TALK)).toMatchObject({ date: "2026-12-23", time: null });
    expect(cardOf(store, CARD)?.status).toBe("shown");
    const second = await handler(form(`/suggestions/${CARD}/change`));
    time.now = new Date(time.now.getTime() + 6000);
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
    for (const action of ["change", "replay", "keep"]) expect(page).toContain(`<form method="post" action="/suggestions/${CARD}/${action}">`);
    expect(page).toContain(`<form method="post" action="/todos/${LATE}/done">`);
    const reduced = themeCss().slice(themeCss().indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain(".toast { animation-delay: var(--undo-wait) !important; }");
    expect(reduced).not.toContain("--undo-wait: 0s");
    expect(readFileSync(join(process.cwd(), "public/lumi.js"), "utf8")).toContain("if (RM) return Promise.resolve();");
  });
});
