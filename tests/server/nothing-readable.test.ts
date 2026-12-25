import { describe, expect, it, vi } from "vitest";
import { runCheck, type CheckRun } from "../../src/assistant/check.js";
import { runNumberCheck } from "../../src/assistant/number-check.js";
import { withQuota, type QuotaGate } from "../../src/assistant/quota.js";
import { createRecheckNotes, runRecheck } from "../../src/assistant/recheck/index.js";
import { BudgetError } from "../../src/cloud/budget.js";
import { firstCheckOwed } from "../../src/pa/catch-up.js";
import { latestLine } from "../../src/pa/watch-view.js";
import { jobsFileSchema, runsFileSchema, watchesFileSchema, type Run } from "../../src/schemas/index.js";
import { createMemoryStore } from "../../src/store/index.js";
import { makeTodo, seedStore } from "../helpers/chat-harness.js";
import { makeWatch } from "../helpers/chat-more-harness.js";
import { steps } from "../helpers/does-harness.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { baseResearchDeps, fetchTool, FIXED_TODAY, searchTool, textStep } from "../helpers/harness-test-kit.js";
import { numberKit } from "../helpers/number-kit.js";
import { bootChatWithRunCheck, makeFailedRun } from "../helpers/watch-check-harness.js";
import { getRequest } from "./helpers/harness.js";
import { numberRuleOf } from "../../src/pa/number-rule.js";

const EMPTY = { version: 1 as const, items: [] };
const NOW = new Date(2026, 11, 16, 9, 5);
const WATCH = "w_empty0000001";
const TODO = "t_empty0000001";
const HIT = { title: "甲", url: "https://news.example/a", snippet: "" };
const check = { jobId: "j_empty0000001", watchId: WATCH, query: "开发者大会 报名时间", today: FIXED_TODAY, target: null };
const blocked: typeof fetch = async () => new Response("", { status: 403 });
const unreadableHtml: typeof fetch = async () => new Response("<html><body>请先完成人机验证</body></html>", { status: 200, headers: { "content-type": "text/html" } });
const netError: typeof fetch = async () => { throw new TypeError("fetch failed"); };
const server503: typeof fetch = async () => new Response("", { status: 503 });

type Deps = ReturnType<typeof baseResearchDeps> & { lean?: boolean };
function deps(lean: boolean, more: Partial<Parameters<typeof baseResearchDeps>[0]> = {}): { deps: Deps; model: FakeModelClient } {
  const model = new FakeModelClient(lean ? [] : [searchTool("s1", "报名"), textStep("没找到")]);
  return { model, deps: { ...baseResearchDeps({ model, hits: [HIT], fetchImpl: blocked, ...more }), lean } };
}
function fetchDeps(lean: boolean, fetchImpl: typeof fetch): { deps: Deps; model: FakeModelClient } {
  const model = new FakeModelClient(lean ? [] : [searchTool("s1", "报名"), fetchTool("f1", HIT.url), textStep("没找到")]);
  return { model, deps: { ...baseResearchDeps({ model, hits: [HIT], fetchImpl }), lean } };
}

async function boot(run: () => Promise<CheckRun>) {
  const app = bootChatWithRunCheck({ start: NOW, random: steps(), runCheck: run });
  seedStore(app.store, { todos: [makeTodo({ id: TODO, goalId: null })], watches: [makeWatch({ id: WATCH, source: "with_todo", todoId: TODO, until: null })] });
  app.worker.enqueueTimer({ kind: "watch", targetId: WATCH, scheduledFor: NOW.toISOString() });
  for (let round = 0; round < 4; round += 1) {
    await app.worker.runOnce();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const page = async (path: string): Promise<string> => (await app.handler(getRequest(path, {}, app.port))).body;
  return { ...app, page, runs: app.store.read("runs", runsFileSchema, EMPTY).items, watch: app.store.read("watches", watchesFileSchema, EMPTY).items[0] };
}

describe("P-78 搜到了，但没有一页能看", () => {
  it.each([true, false])("AC-13: 不算失败，也不多问模型（代码先查 %s）", async (lean) => {
    const kit = deps(lean);
    const run = await runCheck(check, kit.deps);
    expect(run).toMatchObject({ ok: true, empty: true, sources: [], output: { outcome: "no_change", timeChange: null, body: null } });
    expect(kit.model.requests).toHaveLength(lean ? 0 : 2);
  });

  it.each([true, false])("AC-13: 搜索本身失败，照旧算没查成（代码先查 %s）", async (lean) => {
    const kit = deps(lean);
    kit.deps.search.search = async () => { throw new Error("搜索 500"); };
    expect(await runCheck(check, kit.deps)).toMatchObject({ ok: false, error: "搜索都没有成功" });
  });

  it.each([true, false])("AC-13: 网页断网或对方 5xx，照旧算没查成，不变成没找到（代码先查 %s）", async (lean) => {
    for (const bad of [netError, server503]) {
      const run = await runCheck(check, fetchDeps(lean, bad).deps);
      expect(run.ok).toBe(false);
    }
    const captcha = await runCheck(check, fetchDeps(lean, unreadableHtml).deps);
    if (lean) expect(captcha).toMatchObject({ ok: true, empty: true, sources: [], output: { outcome: "no_change", timeChange: null, body: null } });
  });

  it("AC-13: 网页超时、第二轮搜索抛错或额度拦下，照旧算失败，不变成没找到", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const hanging: typeof fetch = () => new Promise<Response>(() => {});
      const running = runCheck(check, deps(true, { fetchImpl: hanging }).deps);
      await vi.advanceTimersByTimeAsync(9_000);
      expect((await running).ok).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    let calls = 0;
    const secondFails = deps(true, { hits: [] });
    secondFails.deps.search.search = async () => {
      calls += 1;
      if (calls === 1) return [];
      throw new Error("搜索 502");
    };
    expect((await runCheck(check, secondFails.deps)).ok).toBe(false);

    let quotaCalls = 0;
    const gate: QuotaGate = { before: async () => null, blocked: (error) => error instanceof BudgetError, why: async () => "today" };
    const overBudget = deps(true, { hits: [] });
    overBudget.deps.search.search = async () => {
      quotaCalls += 1;
      if (quotaCalls === 1) return [];
      throw new BudgetError("visitor");
    };
    const stopped = await withQuota(gate, { model: overBudget.deps.model, writerModel: overBudget.deps.model, search: overBudget.deps.search }, (clients) =>
      runCheck(check, { ...overBudget.deps, ...clients }),
    );
    expect(stopped).toMatchObject({ ok: false, blocked: "today" });
  });

  it("AC-13: 追踪页写没找到、明天再查；不重试，也不来打扰", async () => {
    let asked = 0;
    const app = await boot(async () => { asked += 1; return runCheck(check, deps(true).deps); });
    const page = await app.page("/watches");
    expect(page).toContain("今天 09:05 没找到能看的公开信息，明天再查。");
    expect(page).not.toContain("没查成");
    expect(app.runs).toMatchObject([{ status: "ok", outcome: "no_change", retryOf: null }]);
    expect(app.watch?.nextCheckAt).toBe(new Date(2026, 11, 17, 9).toISOString());
    const jobs = app.store.read("jobs", jobsFileSchema, EMPTY).items;
    expect(firstCheckOwed(app.watch!, { runs: app.runs, jobs, stops: [] })).toBe(false);
    expect(asked).toBe(1);
    expect(await app.page("/")).not.toContain('class="suggestion"');
    // 过了一天再看，不说「明天」
    expect(latestLine(app.runs, new Date(2026, 11, 17, 8))).toBe("昨天 09:05 没找到能看的公开信息。");
    expect(await app.page(`/todos/${TODO}`)).toContain("没找到能看的公开信息。");
  });

  it("AC-13: 搜索失败、断网、5xx 时追踪页照旧写没查成，一会儿再试", async () => {
    for (const run of [
      () => {
        const kit = deps(true);
        kit.deps.search.search = async () => { throw new Error("搜索 500"); };
        return runCheck(check, kit.deps);
      },
      () => runCheck(check, deps(true, { fetchImpl: netError }).deps),
      () => runCheck(check, deps(true, { fetchImpl: server503 }).deps),
    ]) {
      const app = await boot(run);
      expect(await app.page("/watches")).toContain("今天 09:05 没查成，晚点再查。");
      expect(app.watch?.nextCheckAt).toBe(new Date(2026, 11, 16, 10, 5).toISOString());
    }
  });

  it("AC-13: 盯数字的一样：没有一页能看，算没查到数，不重试", async () => {
    const kit = numberKit();
    kit.pages = [{ site: "gold.example", title: "金价", text: "" }];
    const rule = numberRuleOf("国际金价，下跌");
    if (rule === null) throw new Error("没认出来");
    const run = await kit.run({ query: "国际金价，下跌", today: "2026-12-24", number: { rule, known: [] } });
    expect(run).toMatchObject({ ok: true, readings: [] });

    const numInput = { jobId: "j_numempty0001", watchId: WATCH, query: "国际金价，下跌", today: FIXED_TODAY, target: null, number: { rule, known: [] } };
    expect(await runNumberCheck(numInput, deps(true, { fetchImpl: blocked }).deps)).toMatchObject({ ok: true, empty: true, readings: [], output: { outcome: "no_change", timeChange: null, body: null } });
    expect(await runNumberCheck(numInput, deps(true, { fetchImpl: unreadableHtml }).deps)).toMatchObject({ ok: true, empty: true, readings: [], output: { outcome: "no_change", timeChange: null, body: null } });
  });

  it.each([true, false])("AC-13: 盯数字遇到搜索抛错、断网、5xx 照旧算失败，不变成没找到（代码先查 %s）", async (lean) => {
    const rule = numberRuleOf("国际金价，下跌");
    if (rule === null) throw new Error("没认出来");
    const numInput = { jobId: "j_numfail00001", watchId: WATCH, query: "国际金价，下跌", today: FIXED_TODAY, target: null, number: { rule, known: [] } };

    const brokenSearch = deps(lean);
    brokenSearch.deps.search.search = async () => { throw new Error("搜索 500"); };
    expect((await runNumberCheck(numInput, brokenSearch.deps)).ok).toBe(false);

    for (const bad of [netError, server503]) {
      expect((await runNumberCheck(numInput, fetchDeps(lean, bad).deps)).ok).toBe(false);
    }

    if (lean) {
      let calls = 0;
      const secondFails = deps(true, { hits: [] });
      secondFails.deps.search.search = async () => {
        calls += 1;
        if (calls === 1) return [];
        throw new Error("搜索 503");
      };
      expect((await runNumberCheck(numInput, secondFails.deps)).ok).toBe(false);
    }
  });

  it("AC-13: 盯数字网页超时照旧算失败，追踪页写没查成并重试", async () => {
    const rule = numberRuleOf("国际金价，下跌");
    if (rule === null) throw new Error("没认出来");
    const numInput = { jobId: "j_numtime00001", watchId: WATCH, query: "国际金价，下跌", today: FIXED_TODAY, target: null, number: { rule, known: [] } };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const hanging: typeof fetch = () => new Promise<Response>(() => {});
      const running = runNumberCheck(numInput, deps(true, { fetchImpl: hanging }).deps);
      await vi.advanceTimersByTimeAsync(9_000);
      expect((await running).ok).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    const app = await boot(() => runNumberCheck(numInput, deps(true, { fetchImpl: server503 }).deps));
    expect(await app.page("/watches")).toContain("今天 09:05 没查成，晚点再查。");
    expect(app.watch?.nextCheckAt).toBe(new Date(2026, 11, 16, 10, 5).toISOString());
  });

  it("AC-13: 上次的网页这次都不给看，也写没找到；连不上才算没查成", async () => {
    const saved = (): ReturnType<typeof createRecheckNotes> => {
      const notes = createRecheckNotes(createMemoryStore());
      notes.put({ watchId: WATCH, query: check.query, checkedAt: NOW.toISOString(), searchedOn: FIXED_TODAY, missedDays: 0, missedOn: null, seen: [],
        pages: [{ url: HIT.url, title: "甲", seenAt: NOW.toISOString(), digest: "0123456789abcdef", lines: "", excerpt: ["报名还没开始"] }] });
      return notes;
    };
    const run = (fetchImpl: typeof fetch) => runRecheck(check, deps(true, { fetchImpl }).deps, saved(), { outOfBudget: () => false });
    expect(await run(blocked)).toMatchObject({ ok: true, empty: true, tokens: 0 });
    expect(await run(async () => { throw new TypeError("fetch failed"); })).toMatchObject({ ok: false });
    expect(await run(async () => new Response("", { status: 503 }))).toMatchObject({ ok: false });
  });
});

describe("P-78 只列了最近几次", () => {
  const many = (count: number): Run[] => Array.from({ length: count }, (_, index) => makeFailedRun(WATCH, {
    id: `r_many${String(index).padStart(8, "0")}`, status: "ok", outcome: "no_change", createdAt: new Date(2026, 10, 1, 9, index).toISOString(),
  }));
  async function pages(count: number): Promise<[string, string]> {
    const app = await boot(async () => ({ ok: false, error: "x", tokens: 0 }));
    app.store.write("runs", runsFileSchema, { version: 1, items: many(count) });
    return [await app.page("/watches"), await app.page(`/todos/${TODO}`)];
  }

  it("AC-12: 追踪页 10 次、待办页 30 次，列不下时写一共几次", async () => {
    const [watches, todo] = await pages(45);
    expect(watches).toContain("只列最近 10 次，一共查过 45 次");
    expect(todo).toContain("只列最近 30 次，一共查过 45 次");
  });

  it("AC-12: 列得下就不写", async () => {
    const [watches, todo] = await pages(10);
    expect(watches).toContain("追踪记录");
    expect(watches + todo).not.toContain("只列最近");
    expect((await pages(30))[1]).not.toContain("只列最近");
  });
});
