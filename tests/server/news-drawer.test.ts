import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { escapeHtml } from "../../src/page/render.js";
import { COPY } from "../../src/server/copy.js";
import { renderNewsDrawer, renderNewsList } from "../../src/server/pages/news-drawer.js";
import { briefingsFileSchema, type Card, type Report, type Source } from "../../src/schemas/index.js";
import { briefingRecord, createHarness, getRequest } from "./helpers/harness.js";

const DATE = "2026-12-16";
const BRIEFING = "b_2026-12-16_abcd";

function source(id: string, title: string, publisher?: string): Source {
  return publisher === undefined
    ? { id, url: `https://example.com/${id}`, title }
    : { id, url: `https://example.com/${id}`, title, publisher };
}

function card(partial: Partial<Card> & Pick<Card, "id" | "title" | "body">): Card {
  return {
    tier: "lead",
    attribution: "confirmed",
    confidence: "multi_source",
    ...partial,
  };
}

function newsReport(input: { summary?: string; cards: Card[]; sources?: Source[]; date?: string }): Report {
  const date = input.date ?? DATE;
  return {
    id: `${date}-ai`,
    version: 2,
    date,
    domain: "ai",
    status: "complete",
    summary: input.summary ?? "整篇总结不该出现在列表。",
    cards: input.cards,
    sources: input.sources ?? [source("s1", "来源表标题不该出现", "甲报")],
    meta: {
      userId: "me",
      personalized: false,
      degradations: [],
      stats: { searches: 1, fetches: 1, candidates: 1, inputTokens: 1, outputTokens: 1, durationMs: 1 },
    },
  };
}

function sentenceOf(body: string): string {
  const html = renderNewsList(newsReport({ cards: [card({ id: "c1", title: "标题", body })] }), "/");
  return /<li><a href="\/\?news=c1">标题<\/a>(?:<p>([^<]*)<\/p>)?<\/li>/.exec(html)?.[1] ?? "";
}

function stable(html: string): string {
  return html.replace(/name="nonce" value="[^"]*"/g, 'name="nonce" value="x"');
}

function indexAfter(html: string, prev: number, needle: string): number {
  const at = html.indexOf(needle, prev + 1);
  expect(at, needle).toBeGreaterThan(prev);
  return at;
}

async function pageFor(report: Report, path: string) {
  const harness = createHarness({ reports: new Map([[report.id, report]]) });
  harness.store.write("briefings", briefingsFileSchema, {
    version: 1,
    items: [
      briefingRecord({
        id: BRIEFING,
        date: report.date,
        reportId: report.id,
        createdAt: "2026-12-16T00:00:00.000Z",
      }),
    ],
  });
  return harness.handler(getRequest(path, {}, harness.port));
}

describe("新闻列表与抽屉", () => {
  it("AC-6: 看板每张卡只有标题链接和一句摘要,不含总结、核实程度、来源表和建议任务", async () => {
    const report = newsReport({
      cards: [
        card({
          id: "c1",
          title: "新闻标题甲",
          body: "- 第一句[s1]摘要。第二句不显示。",
          suggestedTasks: [{ kind: "todo", label: "建议任务不该出现" }],
        }),
        card({ id: "a b", title: "新闻标题乙", body: "乙的一句。后面没有。" }),
      ],
    });
    const page = await pageFor(report, "/");
    expect(page.body).toContain('href="/?news=c1"');
    expect(page.body).toContain('href="/?news=a%20b"');
    expect(page.body).toContain("新闻标题甲");
    expect(page.body).toContain("第一句摘要");
    expect(page.body).toContain("新闻标题乙");
    expect(page.body).toContain("乙的一句");
    expect(page.body).not.toContain("整篇总结不该出现在列表。");
    expect(page.body).not.toContain("已确认");
    expect(page.body).not.toContain("据报道");
    expect(page.body).not.toContain("未证实");
    expect(page.body).not.toContain("来源表标题不该出现");
    expect(page.body).not.toContain("建议任务不该出现");
    expect(page.body).not.toContain("第二句不显示");
    expect(page.body).not.toContain("<h2>来源</h2>");
  });

  it("AC-7: 一句摘要去掉引用和行首破折号,截到句末或换行;超过 60 字加省略号,正好 60 字不加", () => {
    expect(sentenceOf("甲[s1]乙。")).toBe("甲乙");
    expect(sentenceOf("- 甲。乙")).toBe("甲");
    expect(sentenceOf("甲 - 乙。")).toBe("甲 - 乙");
    expect(sentenceOf("- [s2]甲[s1]。")).toBe("甲");
    expect(sentenceOf("甲\n乙。")).toBe("甲");
    expect(sentenceOf("甲！乙")).toBe("甲");
    expect(sentenceOf("甲？乙")).toBe("甲");
    expect(sentenceOf("甲。乙！丙")).toBe("甲");
    expect(sentenceOf("甲[s]。")).toBe("甲[s]");
    expect(sentenceOf("[s1]")).toBe("");
    expect(sentenceOf("- ")).toBe("");
    const sixty = "字".repeat(60);
    expect(sentenceOf(sixty)).toBe(sixty);
    expect(sentenceOf(sixty + "。")).toBe(sixty);
    expect(sentenceOf("字".repeat(61))).toBe(sixty + "…");
    expect(sentenceOf(sixty)).not.toContain("…");
  });

  it("AC-8: 往期详情用同一列表,链接带早报编号;没有早报和报告读不到时文字不变", async () => {
    const report = newsReport({
      cards: [card({ id: "c1", title: "往期标题", body: "往期一句。" })],
    });
    const detail = await pageFor(report, `/news/${BRIEFING}`);
    expect(detail.body).toContain(renderNewsList(report, `/news/${BRIEFING}`));
    expect(detail.body).toContain(`href="/news/${BRIEFING}?news=c1"`);
    expect(detail.body).not.toContain("整篇总结不该出现在列表。");

    const empty = createHarness({ reports: new Map() });
    const board = await empty.handler(getRequest("/", {}, empty.port));
    expect(board.body).toContain("今天的早报还没生成。");

    empty.store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [
        briefingRecord({
          id: BRIEFING,
          date: DATE,
          reportId: null,
          createdAt: "2026-12-16T00:00:00.000Z",
        }),
      ],
    });
    const failed = await empty.handler(getRequest(`/news/${BRIEFING}`, {}, empty.port));
    expect(failed.body).toContain("新闻生成失败");
    expect(failed.body).not.toContain("往期标题");
    expect(failed.body).not.toContain('class="drawer"');
  });

  it("AC-9: 打开存在的卡片时抽屉按顺序出现,关闭链接指向看板,气泡仍是默认文字", async () => {
    const report = newsReport({
      cards: [
        card({
          id: "c1",
          title: "抽屉标题",
          body: "抽屉正文[s1]。",
          forYou: "和你有关的一句",
          attribution: "confirmed",
        }),
      ],
    });
    const page = await pageFor(report, "/?news=c1");
    expect(page.body).toContain('<aside class="drawer" role="dialog" aria-labelledby="news-drawer-title">');
    const aside = page.body.slice(page.body.indexOf('<aside class="drawer"'));
    let cursor = -1;
    cursor = indexAfter(aside, cursor, "已确认");
    cursor = indexAfter(aside, cursor, '<h2 id="news-drawer-title">抽屉标题</h2>');
    cursor = indexAfter(aside, cursor, "12月16日 · 1 个来源");
    cursor = indexAfter(aside, cursor, "抽屉正文");
    cursor = indexAfter(aside, cursor, "与你的关系");
    cursor = indexAfter(aside, cursor, "和你有关的一句");
    cursor = indexAfter(aside, cursor, "<h3>来源</h3>");
    indexAfter(aside, cursor, '<a href="/">关闭</a>');
    expect(page.body).toContain(COPY.bubbleDefault1);
    expect(page.body).toContain(COPY.bubbleDefault2);
    expect(page.body).toContain('class="bubble" href="/chat"');
    expect(page.body).not.toContain("/chat?ctx=");
  });

  it("AC-10: 来源数只算正文里出现且 sources 里存在的不同编号", async () => {
    const report = newsReport({
      cards: [card({ id: "c1", title: "计数", body: "引用[s1]又[s1]以及[s3]。" })],
      sources: [source("s1", "甲标题", "甲报"), source("s2", "不该计入的来源", "乙报"), source("s3", "丙标题")],
    });
    const page = await pageFor(report, "/?news=c1");
    expect(page.body).toContain("12月16日 · 2 个来源");
    expect(page.body).toContain("s1 · 甲报");
    expect(page.body).toContain("s3 · 丙标题");
    expect(page.body).not.toContain("不该计入的来源");
    expect(page.body).not.toContain("s2 ·");
  });

  it("AC-11: 没有 forYou 不显示关系;已确认或没有 boundary 不显示还不确定的是", () => {
    const plain = newsReport({
      cards: [card({ id: "c1", title: "甲", body: "正文。", attribution: "confirmed", boundary: "不该出现的边界" })],
    });
    const confirmed = renderNewsDrawer(plain, "c1", "/") ?? "";
    expect(confirmed).not.toContain("与你的关系");
    expect(confirmed).not.toContain("还不确定的是");
    expect(confirmed).not.toContain("不该出现的边界");

    const reported = newsReport({
      cards: [card({ id: "c1", title: "甲", body: "正文。", attribution: "reported" })],
    });
    expect(renderNewsDrawer(reported, "c1", "/")).not.toContain("还不确定的是");

    const uncertain = newsReport({
      cards: [
        card({
          id: "c1",
          title: "甲",
          body: "正文。",
          attribution: "unverified",
          boundary: "人数还没核实",
          forYou: "和面试有关",
        }),
      ],
    });
    const drawer = renderNewsDrawer(uncertain, "c1", "/") ?? "";
    expect(drawer).toContain("与你的关系");
    expect(drawer).toContain("和面试有关");
    expect(drawer).toContain("还不确定的是");
    expect(drawer).toContain("人数还没核实");
    expect(renderNewsDrawer(uncertain, "missing", "/")).toBeNull();
  });

  it("AC-12: 来源链接新窗口打开;标题、正文和 forYou 里的脚本被转义,页面没有 script", async () => {
    const title = "<script>alert(1)</script>";
    const body = "<script>alert(2)</script>正文[s1]。";
    const forYou = "<script>alert(3)</script>";
    const report = newsReport({
      cards: [card({ id: "c1", title, body, forYou, attribution: "reported", boundary: "还不确定" })],
      sources: [source("s1", "甲标题", "甲报")],
    });
    const page = await pageFor(report, "/?news=c1");
    expect(page.body).toContain(escapeHtml(title));
    expect(page.body).toContain(escapeHtml("<script>alert(2)</script>正文"));
    expect(page.body).toContain(escapeHtml(forYou));
    expect(page.body.toLowerCase()).not.toContain("<script");
    expect(page.body).toContain(
      `<a href="https://example.com/s1" target="_blank" rel="noopener noreferrer">${escapeHtml("s1 · 甲报")}</a>`,
    );
  });

  it("AC-13: 不存在或空的 news 不输出抽屉,页面与不带参数相同;往期关闭链接去掉 news", async () => {
    const report = newsReport({
      cards: [card({ id: "c1", title: "标题", body: "一句。" })],
    });
    const harness = createHarness({ reports: new Map([[report.id, report]]) });
    harness.store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [
        briefingRecord({
          id: BRIEFING,
          date: DATE,
          reportId: report.id,
          createdAt: "2026-12-16T00:00:00.000Z",
        }),
      ],
    });
    const plain = await harness.handler(getRequest("/", {}, harness.port));
    const missing = await harness.handler(getRequest("/?news=不存在", {}, harness.port));
    const blank = await harness.handler(getRequest("/?news=", {}, harness.port));
    expect(missing.body).not.toContain('class="drawer"');
    expect(blank.body).not.toContain('class="drawer"');
    expect(stable(missing.body)).toBe(stable(plain.body));
    expect(stable(blank.body)).toBe(stable(plain.body));

    const detail = await harness.handler(getRequest(`/news/${BRIEFING}`, {}, harness.port));
    const detailMissing = await harness.handler(getRequest(`/news/${BRIEFING}?news=没有`, {}, harness.port));
    expect(stable(detailMissing.body)).toBe(stable(detail.body));
    const opened = await harness.handler(getRequest(`/news/${BRIEFING}?news=c1`, {}, harness.port));
    expect(opened.body).toContain(`<a href="/news/${BRIEFING}">关闭</a>`);
  });

  it("AC-14: copy.ts 新增文案通过全角标点扫描,且不含稍等一类词", () => {
    const sourceText = readFileSync("src/server/copy.ts", "utf8");
    const stripped = sourceText.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) =>
      match[0].slice(1, -1),
    );
    const added = literals.filter((text) => /与你的关系|还不确定的是|个来源|来源|关闭/.test(text));
    expect(added).toEqual(expect.arrayContaining(["与你的关系", "还不确定的是", " 个来源", "来源", "关闭"]));
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待", "演示版"];
    for (const literal of added) {
      for (const word of banned) expect(literal).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(literal)) expect(literal).not.toMatch(/[,:;?!()]/);
    }
  });
});
