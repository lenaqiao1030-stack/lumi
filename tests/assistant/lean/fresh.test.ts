import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../../src/agent/index.js";
import { runCheck, checkFacts, checkOutputSchema } from "../../../src/assistant/check.js";
import { buildContext } from "../../../src/assistant/harness/context.js";
import { freshNeed, pageDate, publishedDate, withDay } from "../../../src/assistant/harness/freshness.js";
import { runResearchPipeline, type PipelineDeps, type ResearchStats } from "../../../src/assistant/harness/index.js";
import { DEFAULT_RULES } from "../../../src/pa/rules.js";
import type { SearchHit } from "../../../src/tools/index.js";
import { FakeModelClient, toolResponse } from "../../helpers/fake-model.js";
import { testRules, textStep } from "../../helpers/harness-test-kit.js";

/** 离线对照：问「现在怎么样」的要用最近的；定了就不变的，官方原文不能被转载挤掉。机构、数字都是编的。 */

const TODAY = "2026-12-24";
interface Page { site: string; title: string; text: string; date?: string }
interface Case { query: string; ask: RegExp; want: string; first: Page[]; second?: Page[] }

const page = (site: string, title: string, text: string, date?: string): Page => ({ site, title, text, ...(date === undefined ? {} : { date }) });

/** 天天变、或者问「有没有变」的：最近那条排在后面，标题也没有旧的那条对得上 */
const NOW_CASES: Case[] = [
  { query: "国际金价", ask: /至(\d+)美元/, want: "3580", first: [
    page("a.example", "国际金价 国际金价跌近2%", "国际金价盘中跌近2%，至3763美元/盎司附近。", "2026-12-10"),
    page("b.example", "国际金价 官方 行情分析", "国际金价回落，至3790美元/盎司。", "2026-12-08"),
    page("c.example", "国际金价怎么看", "国际金价上月至3900美元。", "2026-11-20"),
    page("d.example", "国际金价百科", "国际金价以美元计价。"),
    page("e.example", "黄金跌破关口", "现货黄金跌至3580美元附近。", "2026-12-22"),
  ] },
  { query: "美元兑人民币汇率", ask: /报(\d\.\d+)/, want: "7.21", first: [
    page("a.example", "美元兑人民币汇率 官方 中间价", "美元兑人民币汇率中间价报7.05。", "2026-10-09"),
    page("b.example", "美元兑人民币汇率走势", "美元兑人民币汇率报7.08。", "2026-11-11"),
    page("c.example", "美元兑人民币汇率 换汇攻略", "换汇要带身份证。", "2026-06-01"),
    page("d.example", "人民币中间价", "人民币中间价报7.21。", "2026-12-24"),
  ] },
  { query: "云桥乐园门票价格有没有调整", ask: /调整为(\d+ 元)/, want: "520 元", first: [
    page("a.example", "云桥乐园门票价格调整 官方公告", "2023年6月23日起，云桥乐园门票价格调整为475 元。", "2023-05-01"),
    page("b.example", "云桥乐园门票价格 攻略", "2023年6月23日起门票价格调整为475 元。", "2023-07-01"),
    page("c.example", "云桥乐园好玩吗", "云桥乐园适合带孩子。", "2024-03-01"),
  ], second: [page("f.example", "云桥乐园 新票价", "2025年8月20日起，云桥乐园票价调整为520 元。", "2025-08-20")] },
];

/** 定了就不变的：官方原文发得早，新发的都是转载，有的还写错 */
const SETTLED_CASES: Case[] = [
  { query: "2027年春节放假安排", ask: /春节：(\d+月\d+日至\d+日)/, want: "2月5日至11日", first: [
    page("www.office.example.gov", "关于2027年部分节假日安排的通知 春节放假安排", "二、春节：2月5日至11日放假调休，共7天。", "2026-11-04"),
    page("news.example", "2027年春节放假安排来了", "春节怎么拼假最划算，网友热议。", "2026-12-24"),
    page("blog.example", "2027年春节放假安排 拼假攻略", "春节：2月6日至12日，请以通知为准。", "2026-12-23"),
    page("trip.example", "春节去哪玩", "春节热门目的地。", "2026-12-24"),
  ] },
  { query: "云顶电子展 2027 开幕日期", ask: /开幕日期[:：]?(\d+月\d+日)/, want: "1月6日", first: [
    page("yunding.example", "云顶电子展 2027 官网", "云顶电子展 2027 开幕日期：1月6日。", "2026-05-01"),
    page("news.example", "云顶电子展看点", "云顶电子展今年看机器人。", "2026-12-23"),
    page("fans.example", "云顶电子展 2027 行程", "云顶电子展 2027 要提前订酒店。", "2026-12-24"),
  ] },
  { query: "云顶电子展 2027 开幕日期有没有变化", ask: /开幕日期[:：]?(\d+月\d+日)/, want: "1月6日", first: [
    page("n1.example", "云顶电子展快讯", "展位搭建中。", "2026-12-24"),
    page("n2.example", "云顶电子展快讯二", "机器人展区扩大。", "2026-12-24"),
    page("n3.example", "云顶电子展快讯三", "交通管制安排。", "2026-12-24"),
    page("yunding.example", "云顶电子展 2027 官网 开幕日期", "云顶电子展 2027 开幕日期：1月6日。", "2026-05-01"),
  ] },
];

/** 照规则抄的假模型：几处都有时抄日期最新的那条，抄完就说够了 */
function copier(item: Case): { client: ModelClient; users: string[]; systems: string[] } {
  const users: string[] = [];
  const systems: string[] = [];
  return { users, systems, client: { async complete(request) {
    const user = request.messages.find((message) => message.role === "user")?.content ?? "";
    users.push(user);
    systems.push(request.system);
    const found = [...user.matchAll(/<material trust="untrusted" id="(s\d+)"[^>]*>(?:发布日期：(\S+)\n)?([\s\S]*?)<\/material>/g)]
      .flatMap(([, id = "", published = "", text = ""]) => { const value = item.ask.exec(text)?.[1]; return value === undefined ? [] : [{ id, published, value }]; });
    const best = /用日期最新的那条/.test(request.system) ? [...found].sort((a, b) => (a.published < b.published ? 1 : -1))[0] : found[0];
    const answer = best === undefined ? { outcome: "no_change", timeChange: null, body: null } : { outcome: "relevant", timeChange: null, body: `查到${best.value}[${best.id}]` };
    return { text: JSON.stringify(request.system.includes("nextQuery") ? { answer, enough: true, nextQuery: null } : answer), toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
  } } };
}

const toHits = (pages: readonly Page[]): SearchHit[] => pages.map((item) => ({ title: item.title, url: `https://${item.site}/a`, snippet: item.text, ...(item.date === undefined ? {} : { publishedAt: item.date }) }));

async function look(item: Case, before = false, numberEveryDays = 1) {
  const model = copier(item);
  const queries: string[] = [];
  let stats: ResearchStats | undefined;
  const pages = new Map([...item.first, ...(item.second ?? [])].map((one) => [`https://${one.site}/a`, one.text]));
  const deps: PipelineDeps = {
    model: model.client, lean: true, rules: { ...testRules(), watch: { ...DEFAULT_RULES.watch, numberEveryDays } }, trace: () => {}, now: () => new Date(2026, 11, 24, 12), resolveHost: async () => ["1.1.1.1"],
    search: { search: async (query) => { queries.push(query); return toHits(queries.length === 1 ? item.first : [...item.first, ...(item.second ?? [])]); } },
    fetchImpl: async (input) => new Response(`${pages.get(String(input)) ?? ""}\n${"这里是一段和别的事有关的介绍，凑够字数。".repeat(3)}`, { status: 200, headers: { "content-type": "text/plain" } }),
    onResearchDone: (done) => { stats = done; },
  };
  if (!before) {
    const run = await runCheck({ jobId: "j_1", query: item.query, today: TODAY, target: null }, deps);
    const body = run.ok ? run.output.body : null;
    return { body, right: body?.includes(item.want) === true, queries, model, rounds: stats?.rounds };
  }
  const run = await runResearchPipeline({
    request: { query: item.query, today: TODAY }, task: "check", schema: checkOutputSchema, factFields: checkFacts, fresh: null,
    writerContext: (research) => buildContext({ role: "writer", rolePrompt: "判断", aboutYou: null, memory: [], entry: null, goalContext: [], history: [], research, task: item.query, now: deps.now(), rules: deps.rules }),
  }, deps);
  const body = run.ok ? run.value.body : null;
  return { body, right: body?.includes(item.want) === true, queries, model, rounds: stats?.rounds };
}

describe("P-70 查到的要够新", () => {
  it("AC-8: 问「现在怎么样」的：原来全拿了旧的，现在都是最近的那条", async () => {
    const before = await Promise.all(NOW_CASES.map((item) => look(item, true)));
    const after = await Promise.all(NOW_CASES.map((item) => look(item)));
    expect(before.map((run) => run.right)).toEqual([false, false, false]);
    expect(after.map((run) => run.right)).toEqual([true, true, true]);
    expect(after[0]?.queries).toEqual(["国际金价 2026年12月24日"]);
  });

  it("AC-15: 开关关着：旧了也不多查一轮，照旧写明是哪天的；日期照样排、照样带", async () => {
    const off = await Promise.all(NOW_CASES.map((item) => look(item, false, 0)));
    expect(off.map((run) => [run.queries.length, run.model.users.length])).toEqual([[1, 1], [1, 1], [1, 1]]);
    expect(off.map((run) => run.right)).toEqual([true, true, false]);
    expect(off[0]?.queries).toEqual(["国际金价 2026年12月24日"]);
    expect(off[2]?.body).toContain("最近能查到的是");
  });

  it("AC-8: 定了就不变的：官方原文还在，一轮就完，没有变慢变贵", async () => {
    for (const item of SETTLED_CASES) {
      const [before, after] = [await look(item, true), await look(item)];
      expect([item.query, before.right, after.right, after.rounds]).toEqual([item.query, true, true, 1]);
    }
    for (const item of SETTLED_CASES.slice(0, 2)) expect((await look(item)).queries).toEqual([item.query]);
  });

  it("AC-8: 最近的也过了 3 天：模型说够了也再查一轮，带今天的日期；还是旧的就写清是哪天的", async () => {
    const old: Case = { query: "国际金价", ask: /至(\d+)美元/, want: "3763", first: [page("a.example", "国际金价", "国际金价盘中跌近2%，至3763美元/盎司附近。", "2026-12-10")], second: [page("b.example", "国际金价 旧闻", "国际金价至3790美元。", "2026-12-08")] };
    const run = await look(old);
    expect(run.queries).toHaveLength(2);
    expect(run.queries[1]).toContain("2026年12月24日");
    expect(run.queries[1]).not.toBe(run.queries[0]);
    expect(run.body).toBe("最近能查到的是12月10日的：查到3763[s1]");
  });

  it("AC-8: 查询问的是现在，还是定了的事", () => {
    const kinds = ["国际金价", "上海迪士尼门票价格有没有调整", "北京天气", "2027年春节放假安排", "CES 2027 开幕日期", "国内油价下一次调整时间", "AI 助手记忆功能的新论文"].map((query) => freshNeed(query));
    expect(kinds.map((need) => (need === null ? null : [need.kind, need.maxAgeDays]))).toEqual([["daily", 3], ["recent", 30], ["daily", 3], null, null, ["recent", null], null]);
  });

  it("AC-9: 问现在怎么样的，每个网页都写着发布日期，没有、看不懂、写在以后的都写「没写日期」；问定了的事不写", async () => {
    expect(["2026-12-10", "2026-12-10T08:00:00Z", "2026年12月10日", "Dec 10, 2026", "3小时前", "2026/13/45", "昨晚", "2027-01-01", undefined].map((raw) => publishedDate(raw, TODAY))).toEqual([
      "2026-12-10", "2026-12-10", "2026-12-10", "2026-12-10", TODAY, null, null, null, null,
    ]);
    const settled = await look(SETTLED_CASES[0] as Case);
    expect(settled.model.users[0]).not.toContain("发布日期");
    expect(settled.model.systems[0]).not.toContain("发布日期");
    const recent = await look({ query: "云桥画展最新地点", ask: /在(\S+馆)/, want: "东馆", first: [page("a.example", "云桥画展地点", "云桥画展在东馆", "2026-11-04")] });
    expect(recent.model.users[0]).toContain("发布日期：2026-11-04\n");
    expect(recent.model.systems[0]).toContain("以正文为准");
    const odd = await look({ query: "云桥画展最新地点", ask: /在(\S+馆)/, want: "东馆", first: [page("a.example", "云桥画展地点", "云桥画展在东馆", "不详")] });
    expect(odd.model.users[0]).toContain("发布日期：没写日期\n");
  });

  it.each([["云桥画展最新地点", true], ["云桥画展地点", false]])("AC-9: 一步步查的那种也一样：「%s」写不写发布日期 %s；正文日期和发布日期对不上时以正文为准", async (query, written) => {
    const model = new FakeModelClient([
      toolResponse([{ id: "1", name: "web_search", input: { query } }]),
      toolResponse([{ id: "2", name: "web_fetch", input: { url: "https://a.example/a" } }]),
      textStep("查完了"), textStep(JSON.stringify({ outcome: "weak", timeChange: null, body: "在东馆[s1]" })),
    ]);
    const run = await runCheck({ jobId: "j_1", query, today: TODAY, target: null }, {
      model, rules: testRules(), trace: () => {}, now: () => new Date(2026, 11, 24, 12), resolveHost: async () => ["1.1.1.1"],
      search: { search: async () => toHits([page("a.example", "云桥画展", "在东馆", "2026-12-01")]) },
      fetchImpl: async () => new Response("云桥画展在东馆", { status: 200, headers: { "content-type": "text/plain" } }),
    });
    expect(run.ok).toBe(true);
    expect(JSON.stringify(model.requests.at(-1)?.messages).includes("发布日期：2026-12-01")).toBe(written);
    expect((model.requests.at(-1)?.system ?? "").includes("网页的发布日期")).toBe(written);
    const hit = { title: "", url: "https://a.example/a", snippet: "", publishedAt: "2026-12-22" };
    expect([pageDate(hit, "12月10日金价下跌", TODAY), pageDate(hit, "金价下跌", TODAY), pageDate(hit, "今天是2026年12月24日\n金价下跌", TODAY)]).toEqual(["2026-12-10", "2026-12-22", "2026-12-22"]);
  });
});

describe("P-78 没写是哪天的，由代码补上", () => {
  const TICKET: Case = { query: "青禾植物园的门票现在多少钱", ask: /平日 (40 元)/, want: "40 元", first: [page("garden.example", "青禾植物园 门票", "门票平日 40 元，周末和节假日 60 元。", "2026-12-18")] };
  const day = (body: string, date = "2026-12-18", max = 80, id = "s1") => withDay(body, { id, date }, TODAY, max);

  it("AC-16: 问现在怎么样的，结论没写日期就补上引用那条是哪天的，不多问模型", async () => {
    const run = await look(TICKET);
    expect(run.body).toBe("查到40 元（截至12月18日）[s1]");
    expect(run.model.users).toHaveLength(1);
  });

  it("AC-16: 已经写了日期的、材料没有日期的、问定了的事的，一个字不变；太旧的只写「最近能查到的是」", async () => {
    expect((await look({ ...TICKET, ask: /(12 月 18 日起平日 40 元)/, first: [page("garden.example", "门票", "12 月 18 日起平日 40 元。", "2026-12-18")] })).body).toBe("查到12 月 18 日起平日 40 元[s1]");
    expect((await look({ ...TICKET, first: [page("garden.example", "门票", "门票平日 40 元。")] })).body).toBe("查到40 元[s1]");
    expect((await look({ ...TICKET, query: "青禾植物园 2027年春节放假安排", first: [page("garden.example", "青禾植物园 放假", "放假那几天平日 40 元。", "2026-12-18")] })).body).toBe("查到40 元[s1]");
    const old = await look({ ...TICKET, first: [page("garden.example", "青禾植物园 门票", "门票平日 40 元。", "2026-10-01")] });
    expect(old.body).toBe("最近能查到的是10月1日的：查到40 元[s1]");
  });

  it("AC-16: 引用了几条时写最新那条的，挨着它的编号；跨年带年份", () => {
    expect(day("青禾植物园门票平日40元，周末及节假日60元[s1]。")).toBe("青禾植物园门票平日40元，周末及节假日60元（截至12月18日）[s1]。");
    expect(day("平日40元[s1]，周末60元[s2]", "2026-12-18", 80, "s2")).toBe("平日40元[s1]，周末60元（截至12月18日）[s2]");
    expect(day("平日40元[s1][s2]", "2025-12-18", 80, "s2")).toBe("平日40元（截至2025年12月18日）[s1][s2]");
    expect(day("平日40元。[s1]")).toBe("平日40元（截至12月18日）。[s1]");
    for (const dated of ["1月5日起平日40元[s1]", "12月18-20日平日40元[s1]", "2026-12-18 平日40元[s1]"]) expect(day(dated)).toBe(dated);
  });

  it("AC-16: 超过字数时截前面的话，日期和来源编号都在", () => {
    const said = day(`${"平日四十元".repeat(15)}[s1][s2]`);
    expect(said).toHaveLength(80);
    expect(said).toMatch(/^平日.*…（截至12月18日）\[s1\]\[s2\]$/);
  });
});
