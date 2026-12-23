import { describe, expect, it, vi } from "vitest";
import { articleText } from "../../src/daily/article-text.js";
import { gatherNews } from "../../src/daily/gather.js";
import { newsQueries, pickHits, publishedMs } from "../../src/daily/pick.js";
import type { SearchHit } from "../../src/tools/index.js";
import { hit, pageHtml, pages, TOPICS } from "../helpers/briefing-kit.js";

const NOW = new Date(2026, 11, 23, 7, 0, 0);
const signal = (): AbortSignal => new AbortController().signal;

describe("P-50 早报查资料", () => {
  it("AC-1: 固定搜 3 次，中英文都有，带当天日期；全程不需要模型", async () => {
    const search = vi.fn(async (query: string, opts: { maxResults: number }): Promise<SearchHit[]> => (query.length > 0 && opts.maxResults > 0 ? [] : []));
    const result = await gatherNews({ search: { search }, fetchImpl: pages().fetchImpl, resolveHost: async () => ["93.184.216.34"], now: NOW, signal: signal(), auditTaskId: "daily:x" });
    const queries = search.mock.calls.map((call) => call[0]);
    expect(queries).toEqual(newsQueries(NOW));
    expect(queries).toHaveLength(3);
    expect(queries[0]).toContain("2026年12月23日");
    expect(queries[1]).toContain("December 22 and December 23, 2026");
    expect(search.mock.calls.every((call) => call[1].maxResults === 20)).toBe(true);
    expect(result).toMatchObject({ materials: [], searches: 3, pagesRead: 0 });
    expect(newsQueries(new Date(2027, 0, 1, 7))[1]).toContain("December 31 and January 1, 2027");
  });

  it("AC-2: 48 小时内的优先，没有日期的排后面，太旧的不要", () => {
    const list = [
      hit(0, { publishedAt: undefined }), hit(1, { publishedAt: "2026-12-19" }), hit(2, { publishedAt: "2026-12-01" }),
      hit(3, { publishedAt: "2026-12-22T09:00:00+08:00" }), hit(4, { publishedAt: "2026年12月21日" }), hit(5, { publishedAt: "看不懂" }), hit(6, { publishedAt: "2026-12-12" }),
    ];
    expect(pickHits([list], NOW, 8).map((item) => item.title)).toEqual([3, 4, 1, 0, 5, 6].map((index) => hit(index).title));
    expect(publishedMs("Dec 22, 2026")).toBeGreaterThan(new Date(2026, 11, 22, 12).getTime());
    expect(publishedMs("3 小时前")).toBeNull();
  });

  it("AC-2: 同一网址、同一件事只留一个，同一网站最多 2 个，官方和原始报道排在聚合站前面", () => {
    const same = [
      hit(0, { url: "https://www.site.example/a?utm_source=x#top" }), hit(1, { url: "https://site.example/a/" }),
      hit(2, { title: "OpenAI releases Codex desktop update - Some Blog" }), hit(3, { title: "OpenAI releases Codex desktop update today" }),
    ];
    expect(pickHits([same], NOW, 8).map((item) => item.url)).toEqual(["https://www.site.example/a?utm_source=x", "https://site2.example/a"]);
    const versions = [hit(0, { title: "智谱发布新模型 GLM-5" }), hit(1, { title: "智谱发布新模型 GLM-6" }), hit(2, { title: "智谱发布新模型 GLM-6 了" })];
    expect(pickHits([versions], NOW, 8).map((item) => item.url)).toEqual(["https://site0.example/a", "https://site1.example/a"]);
    const crowded = [0, 1, 2].map((index) => hit(index, { url: `https://news${String(index)}.one.example/${String(index)}` }));
    expect(pickHits([crowded], NOW, 8)).toHaveLength(2);
    const ranked = [hit(0, { url: "https://www.msn.com/a" }), hit(1), hit(2, { url: "https://www.reuters.com/a" }), hit(3, { url: "https://openai.com/index/a" })];
    expect(pickHits([ranked], NOW, 8).map((item) => new URL(item.url).hostname)).toEqual(["www.reuters.com", "openai.com", "site1.example", "www.msn.com"]);
  });

  it("AC-2: 几次搜索的结果轮着用，不让一次占满", () => {
    const picked = pickHits([[0, 1, 2, 3].map((index) => hit(index)), [4, 5, 6, 7].map((index) => hit(index))], NOW, 4);
    expect(picked.map((item) => item.title)).toEqual([0, 4, 1, 5].map((index) => hit(index).title));
  });

  it("AC-3: 最多并行读 8 个网页，只取正文开头；读不到的用搜索摘要；内网地址不会去读", async () => {
    let active = 0;
    let most = 0;
    const site = pages((url) => (url.includes("site3.") ? null : pageHtml(new URL(url).hostname, 200)));
    const fetchImpl = (async (input: string) => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return site.fetchImpl(input);
    }) as typeof fetch;
    const list = TOPICS.map((_, index) => hit(index));
    const result = await gatherNews({
      search: { search: async (query) => (query.includes("今日") ? list : []) }, fetchImpl,
      resolveHost: async (host) => [host === "site5.example" ? "10.0.0.5" : "93.184.216.34"], now: NOW, signal: signal(), auditTaskId: "daily:x",
    });
    expect(result).toMatchObject({ searches: 3, hits: 10, picked: 8, pagesRead: 6 });
    expect(most).toBe(7);
    expect(site.urls.some((url) => url.includes("site5."))).toBe(false);
    const read = result.materials[0];
    expect(read?.text).toMatch(/^site0\.example第0段/);
    expect(read?.text?.length).toBe(3000);
    expect(read?.text).not.toMatch(/首页菜单|脚本|untrusted|Fetched-At/);
    for (const index of [3, 5]) expect(result.materials[index]).toMatchObject({ snippet: hit(index).snippet });
    expect(result.materials[3]?.text).toBeUndefined();
  });

  it("AC-3: 一次搜索失败不影响另外两次", async () => {
    let count = 0;
    const search = async (): Promise<SearchHit[]> => {
      count += 1;
      if (count === 1) throw new Error("down");
      return [hit(count)];
    };
    const result = await gatherNews({ search: { search }, fetchImpl: pages().fetchImpl, resolveHost: async () => ["93.184.216.34"], now: NOW, signal: signal(), auditTaskId: "daily:x" });
    expect(result.searchErrors).toHaveLength(1);
    expect(result.materials).toHaveLength(2);
  });

  it("AC-3: 取正文时跳过菜单和页脚；没有像样的正文就返回空；坏网页不会卡住", () => {
    const line = "The company said on Tuesday that the new release &amp; the docs are available to everyone starting today.";
    const html = `<header>Site</header><nav><p>${line} NAV</p></nav><main><h1>T</h1><p>${line} <b>One</b></p><svg/><p>${line} Two</p></main><footer><p>${line} FOOT</p></footer>`;
    expect(articleText(html, 1000)).toBe(`${line} One\n${line} Two`.replaceAll("&amp;", "&"));
    expect(articleText("<p>登录</p><p>注册</p>", 1000)).toBe("");
    const started = performance.now();
    articleText("<nav>".repeat(100_000) + "<".repeat(200_000) + "<script".repeat(50_000), 1000);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("P-55 很短的标题也查重", () => {
  const titles = (...list: string[]): string[] => pickHits([list.map((title, index) => hit(index, { title }))], NOW, 8).map((item) => item.title);

  it("AC-5: 两个网址上词完全一样的短标题只留一条；只像七成、只差编号、没有词的都不合并", () => {
    expect(titles("Orca 发布", "Orca 发布")).toEqual(["Orca 发布"]);
    expect(titles("Orca 发布 - 甲站", "orca 发布 - 乙站")).toHaveLength(1);
    expect(titles("Orca 发布", "Orca 涨价")).toHaveLength(2);
    expect(titles("Orca 发布", "Orca 发布会")).toHaveLength(2);
    expect(titles("GLM-5", "GLM-6")).toHaveLength(2);
    expect(titles("涨", "跌")).toHaveLength(2);
  });
});
