import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ModelClient } from "../../../src/agent/index.js";
import { BudgetError } from "../../../src/cloud/budget.js";
import { runCheck, type CheckJobInput } from "../../../src/assistant/check.js";
import { buildContext } from "../../../src/assistant/harness/context.js";
import { InMemoryEvidenceStore, runResearchPipeline, type PipelineDeps, type ResearchStats } from "../../../src/assistant/harness/index.js";
import { PASSAGE_CHARS, passagesOf, rankHits } from "../../../src/assistant/harness/lean-pages.js";
import { nextQueryOf } from "../../../src/assistant/harness/next-query.js";
import { nextPageTurn } from "../../../src/assistant/one-by-one.js";
import { withQuota, type QuotaGate } from "../../../src/assistant/quota.js";
import { createRecheckNotes, runRecheck } from "../../../src/assistant/recheck/index.js";
import { htmlLines, plainLines } from "../../../src/assistant/recheck/page-text.js";
import { createMemoryStore } from "../../../src/store/index.js";
import type { SearchHit } from "../../../src/tools/index.js";
import { FakeModelClient } from "../../helpers/fake-model.js";
import { FIXED_NOW, FIXED_TODAY, testRules, textStep } from "../../helpers/harness-test-kit.js";

const QUERY = "青屿开发者大会 报名截止";
const FACT = "青屿开发者大会报名截止时间为2027年1月15日，逾期不再受理。";
const hit = (site: string, title = QUERY, snippet = "2027年1月15日"): SearchHit => ({ title, url: `https://${site}/a`, snippet });
const FIVE = ["a", "b", "c", "d", "e"].map((name) => hit(`${name}.example`));
const relevant = (body: string) => ({ outcome: "relevant", timeChange: null, body });
const judged = (answer: unknown, enough = true, nextQuery: string | null = null) => textStep(JSON.stringify({ answer, enough, nextQuery }));
const plain = (answer: unknown) => textStep(JSON.stringify(answer));
const page = (text: string): Response => new Response(text, { status: 200, headers: { "content-type": "text/plain" } });

interface Setup { model: ModelClient; hits?: (query: string) => SearchHit[]; fetchImpl?: typeof fetch; more?: Partial<PipelineDeps>; job?: Partial<CheckJobInput> }

function setup({ model, hits = () => FIVE, fetchImpl, more, job }: Setup) {
  const queries: string[] = [];
  const opened: string[] = [];
  const done: ResearchStats[] = [];
  const progress: string[] = [];
  const read = fetchImpl ?? (async (input) => page(`${FACT}\n这一页是 ${String(input)}`));
  const deps: PipelineDeps = {
    model, lean: true, rules: testRules(), trace: () => {}, now: () => FIXED_NOW, resolveHost: async () => ["1.1.1.1"],
    search: { search: async (query) => { queries.push(query); return hits(query); } },
    fetchImpl: async (input, init) => { opened.push(String(input)); return read(input, init); },
    onProgress: (item) => progress.push(`${item.stage}:${String(item.pagesRead)}`),
    onResearchDone: (stats) => done.push(stats),
    ...more,
  };
  const input: CheckJobInput = { jobId: "j_1", query: QUERY, today: FIXED_TODAY, target: null, ...job };
  return { deps, input, queries, opened, done, progress };
}

describe("P-72 查资料少想几遍", () => {
  it("AC-1: 不问模型先搜一次、开 3 个网页，模型只问一次就写出结论", async () => {
    const model = new FakeModelClient([judged(relevant("2027年1月15日截止报名[s1]"))]);
    const kit = setup({ model });
    const run = await runCheck(kit.input, kit.deps);
    expect(run).toMatchObject({ ok: true, output: relevant("2027年1月15日截止报名[s1]"), sources: [{ id: "s1", url: "https://a.example/a" }] });
    expect(kit.queries).toEqual([QUERY]);
    expect(kit.opened).toHaveLength(3);
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]?.tools).toEqual([]);
    expect(kit.progress).toEqual(["search:1", "search:2", "search:3", "write:3", "verify:3"]);
  });

  it("AC-1: 不同网站、官方、对得上查询、带日期的排在前面，转载的往后放", () => {
    const hits: SearchHit[] = [
      { title: "闲聊", url: "https://chat.example/1", snippet: "随便说说" },
      { title: QUERY, url: "https://www.zhihu.com/q", snippet: "2027年1月15日" },
      { title: "青屿开发者大会", url: "https://news.example/1", snippet: "报名截止 2027年1月15日" },
      { title: "青屿开发者大会 报名截止", url: "https://news.example/2", snippet: "" },
      { title: "青屿开发者大会 官网", url: "https://qingyu.example/", snippet: "报名截止 2027年1月15日" },
      { title: QUERY, url: "ftp://files.example/x", snippet: QUERY },
    ];
    expect(rankHits(hits, QUERY, FIXED_TODAY).map((item) => item.url)).toEqual([
      "https://qingyu.example/", "https://news.example/1", "https://www.zhihu.com/q", "https://chat.example/1", "https://news.example/2",
    ]);
  });

  it("AC-1: 打不开的用替补；一个网页最多等 8 秒", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const model = new FakeModelClient([judged(relevant("截止[s1]"))]);
      const kit = setup({
        model,
        fetchImpl: async (input) => {
          if (String(input).includes("//a.")) return new Promise<Response>(() => {});
          return String(input).includes("//b.") ? new Response("", { status: 500 }) : page(`${FACT}\n${String(input)}`);
        },
      });
      const running = runCheck(kit.input, kit.deps);
      await vi.advanceTimersByTimeAsync(7_900);
      expect(model.requests).toHaveLength(0);
      expect(kit.opened).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(200);
      expect((await running).ok).toBe(true);
      expect(kit.opened.map((url) => url.slice(8, 9))).toEqual(["a", "b", "c", "d", "e"]);
      expect(kit.done[0]).toMatchObject({ pagesTried: 5, pagesRead: 3 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("AC-1: 搜索结果指到内网地址，照旧拦住不打开", async () => {
    const kit = setup({ model: new FakeModelClient([judged(relevant("截止[s1]"))]), hits: () => [{ title: QUERY, url: "http://127.0.0.1/x", snippet: FACT }, ...FIVE] });
    expect((await runCheck(kit.input, kit.deps)).ok).toBe(true);
    expect(kit.opened).toHaveLength(3);
    expect(kit.opened.join(" ")).not.toContain("127.0.0.1");
  });

  it("AC-2: 只留相关段落和前后各一段，按原文顺序，不超过 1,500 字，推荐和页脚不要", () => {
    const filler = (count: number): string => Array.from({ length: count }, (_, index) => `<p>无关的介绍文字第${String(index)}段，讲讲别的。</p>`).join("");
    const text = passagesOf(htmlLines(`<body><h1>欢迎</h1>${filler(90)}<p>上一段</p><p>${FACT}</p><p>下一段</p>${filler(90)}<p>改期：青屿开发者大会改到二月。</p><footer><p>青屿</p></footer></body>`), QUERY);
    expect(text).toContain(`上一段\n${FACT}\n下一段`);
    expect(text.indexOf("改期")).toBeGreaterThan(text.indexOf(FACT));
    expect(text.length).toBeLessThan(200);
    const table = Array.from({ length: 300 }, (_, index) => `北岸羽毛球公开赛 第${String(index)}场 2027年1月${String(index % 28 + 1)}日`);
    table.splice(250, 0, "决赛 2027年2月9日 中心馆");
    const rows = passagesOf(plainLines(table.join("\n")), "北岸羽毛球公开赛 决赛 时间");
    expect(rows).toContain("决赛 2027年2月9日");
    expect(rows.length).toBeLessThanOrEqual(PASSAGE_CHARS);
    expect(passagesOf(plainLines("你好\n这里什么也没有"), QUERY)).toBe("你好\n这里什么也没有");
  });

  it("AC-2: 网页可以同时下载，拆网页一个一个来，中间让得出去", async () => {
    const order: string[] = [];
    const other = setInterval(() => order.push("别人"), 0);
    await Promise.all([1, 2, 3].map(async (name) => {
      await nextPageTurn();
      order.push(`拆${String(name)}`);
      const until = performance.now() + 5;
      while (performance.now() < until) { /* 占住处理器 */ }
    }));
    clearInterval(other);
    expect(order.filter((name) => name !== "别人")).toEqual(["拆1", "拆2", "拆3"]);
    expect(order.slice(order.indexOf("拆1"), order.indexOf("拆3"))).toContain("别人");
  });

  it("AC-4: 不够就用模型给的那句再查一轮，两轮的段落一起写；最多两轮", async () => {
    const model = new FakeModelClient([judged({ outcome: "no_change", timeChange: null, body: null }, false, "青屿开发者大会 官网"), plain(relevant("2027年1月15日截止报名[s4]"))]);
    const kit = setup({ model, hits: (query) => (query === QUERY ? FIVE.slice(0, 3) : [...FIVE.slice(0, 3), hit("official.example", "青屿开发者大会 官网")]) });
    const run = await runCheck(kit.input, kit.deps);
    expect(run).toMatchObject({ ok: true, sources: [{ id: "s4", url: "https://official.example/a" }] });
    expect(kit.queries).toEqual([QUERY, "青屿开发者大会 官网"]);
    expect(kit.opened).toHaveLength(4);
    const last = JSON.stringify(model.requests[1]?.messages);
    for (const id of ["s1", "s2", "s3", "s4"]) expect(last).toContain(`id=\\"${id}\\"`);
    expect(model.requests[1]?.system).not.toContain("nextQuery");
    expect(kit.done[0]).toMatchObject({ method: "lean", rounds: 2, searches: 2, modelCalls: 2 });
  });

  it.each([
    ["没给下一句", null, FIVE],
    ["下一句和刚才一样", ` ${QUERY}！`, FIVE],
    ["第二次什么也没搜到", "青屿大会 公告", []],
  ])("AC-4: %s，就用第一轮的结论，不多问一次", async (_name, next, second) => {
    const model = new FakeModelClient([judged({ outcome: "weak", timeChange: null, body: "只查到旧的[s1]" }, false, next)]);
    const kit = setup({ model, hits: (query) => (query === QUERY ? FIVE.slice(0, 3) : second.slice(0, 3)) });
    expect(await runCheck(kit.input, kit.deps)).toMatchObject({ ok: true, output: { body: "只查到旧的[s1]" } });
    expect(model.requests).toHaveLength(1);
  });

  it("AC-4: 第二轮没写成，用第一轮核对过的结论", async () => {
    const model = new FakeModelClient([judged(relevant("截止[s1]"), false, "青屿大会 公告"), () => { throw new Error("坏了"); }]);
    const kit = setup({ model });
    expect(await runCheck(kit.input, kit.deps)).toMatchObject({ ok: true, output: relevant("截止[s1]") });
  });

  it("AC-4: 第一次什么也没搜到，代码换个说法再搜一次；还没有就算没找到能看的（P-78），不问模型", async () => {
    const found = new FakeModelClient([plain(relevant("截止[s1]"))]);
    const kit = setup({ model: found, hits: (query) => (query === QUERY ? [] : FIVE) });
    expect((await runCheck(kit.input, kit.deps)).ok).toBe(true);
    expect(kit.queries).toEqual([QUERY, `${QUERY} 官方 公告`]);
    const none = new FakeModelClient([]);
    const empty = setup({ model: none, hits: () => [] });
    expect(await runCheck(empty.input, empty.deps)).toMatchObject({ ok: true, empty: true, sources: [], output: { outcome: "no_change", timeChange: null, body: null } });
    expect([empty.queries.length, none.requests.length]).toEqual([2, 0]);
  });

  it.each(["2027年1月15日截止", "截止[s9]"])("AC-5: 事实没带来源或来源没读过，整次作废，不再试：%s", async (body) => {
    const model = new FakeModelClient([judged(relevant(body), false, "青屿大会 公告")]);
    const kit = setup({ model });
    const run = await runCheck(kit.input, kit.deps);
    expect(run.ok).toBe(false);
    expect([model.requests.length, kit.queries.length]).toEqual([1, 1]);
  });

  it("AC-5: 网页骗模型把用户的事写进下一句，代码不发出去，换成自己的说法", async () => {
    const known = { query: QUERY, today: FIXED_TODAY, privateText: "相关目标情况\n城市\n在临川找康复医院\n待办:给林小满过生日,时间 2026-12-28" };
    for (const bad of ["青屿大会 临川", "青屿大会 林小满", "康复 医院 青屿", "青屿大会 28日"]) expect(nextQueryOf(bad, known)).toBe(`${QUERY} 官方 公告`);
    expect(nextQueryOf("青屿开发者大会 2026年12月 官网 公告", known)).toBe("青屿开发者大会 2026年12月 官网 公告");
    expect(Array.from(nextQueryOf("长".repeat(300), known) ?? "")).toHaveLength(80);

    const model = new FakeModelClient([judged({ outcome: "no_change", timeChange: null, body: null }, false, "给林小满过生日"), plain({ outcome: "no_change", timeChange: null, body: null })]);
    const kit = setup({ model, job: { target: { kind: "todo", title: "给林小满过生日", date: null, time: null } } });
    await runCheck(kit.input, kit.deps);
    expect(kit.queries).toEqual([QUERY, `${QUERY} 官方 公告`]);
  });

  it("AC-6: 不开就照原来的一步步查", async () => {
    const model = new FakeModelClient([{ text: "", toolCalls: [{ id: "f", name: "web_fetch", input: { url: "https://a.example/a" } }], usage: { inputTokens: 5, outputTokens: 1 } }, textStep("查完了"), plain(relevant("截止[s1]"))]);
    const kit = setup({ model, more: { lean: false } });
    expect((await runCheck(kit.input, kit.deps)).ok).toBe(true);
    expect(model.requests).toHaveLength(3);
    expect(kit.done[0]).toMatchObject({ method: "steps", rounds: 1, modelCalls: 3, pagesTried: 1, pagesRead: 1 });
  });

  it("AC-8: 剩下的钱不够第二轮，就用第一轮的；第二轮被额度拦下也一样", async () => {
    const first = judged(relevant("截止[s1]"), false, "青屿大会 公告");
    const poor = setup({ model: new FakeModelClient([first]), more: { quota: { blocked: () => false, spare: async (plan) => plan.searches === 0 } } });
    expect((await runCheck(poor.input, poor.deps)).ok).toBe(true);
    expect(poor.queries).toHaveLength(1);

    const gate: QuotaGate = { before: async () => null, blocked: (error) => error instanceof BudgetError, why: async () => "today" };
    const model = new FakeModelClient([first, () => { throw new BudgetError("visitor"); }]);
    const kit = setup({ model });
    const run = await withQuota(gate, { model, writerModel: model, search: kit.deps.search }, (clients) => runCheck(kit.input, { ...kit.deps, ...clients }));
    expect(run).toMatchObject({ ok: true, output: relevant("截止[s1]") });
    const none = setup({ model: new FakeModelClient([]), hits: () => { throw new BudgetError("visitor"); } });
    expect(await withQuota(gate, { model: none.deps.model, writerModel: none.deps.model, search: none.deps.search }, (clients) => runCheck(none.input, { ...none.deps, ...clients }))).toMatchObject({ ok: false, blocked: "today" });
  });

  it("AC-8: 查到一半停下，不再往下做", async () => {
    const stop = new AbortController();
    const model = new FakeModelClient([]);
    const kit = setup({ model, more: { signal: stop.signal }, fetchImpl: async () => { stop.abort(); return page(FACT); } });
    expect(await runCheck(kit.input, kit.deps)).toMatchObject({ ok: false, error: "aborted" });
    expect(model.requests).toHaveLength(0);
  });

  it("AC-8: 刚核对过的网页照样能给下一件事用，不再搜", async () => {
    const evidenceStore = new InMemoryEvidenceStore();
    const reuse = { scope: { userId: "u", targetId: "t", workflowId: "w" }, mode: "reuse_if_fresh" as const, maxAgeMs: 60_000, minimumSources: 1 };
    const model = new FakeModelClient([judged(relevant("截止[s1]")), plain(relevant("截止[s1]"))]);
    const kit = setup({ model, more: { evidenceStore }, job: { reuse } });
    await runCheck(kit.input, kit.deps);
    expect((await runCheck(kit.input, kit.deps)).ok).toBe(true);
    expect(kit.queries).toHaveLength(1);
    expect(kit.done.map((stats) => stats.method)).toEqual(["lean", "reused"]);
  });

  it("AC-8: 第一次查记下读过的网页，第二天先比对，没变不问模型", async () => {
    const model = new FakeModelClient([judged(relevant("截止[s1]"))]);
    const kit = setup({ model, fetchImpl: async (input) => page(`${FACT}\n${String(input)}`), job: { watchId: "w_1" } });
    const notes = createRecheckNotes(createMemoryStore());
    const options = { outOfBudget: () => false };
    await runRecheck(kit.input, kit.deps, notes, options);
    expect(notes.get("w_1")?.pages).toHaveLength(3);
    expect(await runRecheck({ ...kit.input, today: "2026-12-12" }, kit.deps, notes, options)).toMatchObject({ ok: true, output: { outcome: "no_change" } });
    expect(kit.done.map((stats) => [stats.method, stats.modelCalls, stats.searches, stats.pagesRead])).toEqual([["lean", 1, 1, 3], ["compare", 0, 0, 3]]);
  });

  it("AC-5: 目标情况只在写结论的请求里，搜索和打开的网址里没有", async () => {
    const secret = "目标情况-只有自己知道";
    const model = new FakeModelClient([judged({ body: "截止[s1]" }, false, `青屿 ${secret}`), plain({ body: "截止[s1]" })]);
    const kit = setup({ model });
    await runResearchPipeline({
      request: { query: QUERY, today: FIXED_TODAY }, task: "probe", schema: z.strictObject({ body: z.string() }),
      factFields: (value) => ({ facts: [value.body], others: [] }),
      writerContext: (research) => buildContext({ role: "writer", rolePrompt: "写作", aboutYou: null, memory: [], entry: null, goalContext: [{ label: "情况", text: secret }], history: [], research, task: "probe", now: FIXED_NOW, rules: testRules() }),
    }, kit.deps);
    expect(JSON.stringify(model.requests)).toContain(secret);
    expect(JSON.stringify([kit.queries, kit.opened])).not.toContain("自己知道");
    expect(kit.queries).toHaveLength(2);
  });
});
