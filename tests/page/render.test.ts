import { describe, expect, it } from "vitest";
import { renderIndexPage, renderReportPage } from "../../src/page/index.js";
import type { Card, Report, Source } from "../../src/schemas/index.js";

const DATE = "2026-12-03";

function source(id: string, url: string, title: string, publisher?: string): Source {
  const item: Source = { id, url, title };
  if (publisher !== undefined) item.publisher = publisher;
  return item;
}

function card(input: Partial<Card> & Pick<Card, "id" | "tier" | "title">): Card {
  return {
    body: "正文一段。",
    attribution: "confirmed",
    confidence: "multi_source",
    ...input,
  };
}

function report(input: {
  summary?: string;
  status?: Report["status"];
  cards?: Card[];
  sources?: Source[];
  degradations?: string[];
}): Report {
  return {
    id: `${DATE}-ai`,
    version: 2,
    date: DATE,
    domain: "ai",
    status: input.status ?? "complete",
    summary: input.summary ?? "今天值得看模型发布。",
    cards: input.cards ?? [],
    sources: input.sources ?? [],
    meta: {
      userId: "me",
      personalized: false,
      degradations: input.degradations ?? [],
      stats: {
        searches: 1,
        fetches: 1,
        candidates: 1,
        inputTokens: 1,
        outputTokens: 1,
        durationMs: 1,
      },
    },
  };
}

function expectOrder(html: string, parts: readonly string[]): void {
  let cursor = -1;
  for (const part of parts) {
    const index = html.indexOf(part, cursor + 1);
    expect(index).toBeGreaterThan(cursor);
    cursor = index;
  }
}

function tagEventAttributes(html: string): string[] {
  const tags = html.match(/<[^>]*>/g) ?? [];
  return tags.filter((tag) => /\son[a-z0-9:-]*\s*=/i.test(tag));
}

describe("renderReportPage", () => {
  it("AC-1: 按报告顺序输出日期、总览、头条、短讯标题和来源", () => {
    const html = renderReportPage(
      report({
        cards: [
          card({ id: "c1", tier: "lead", title: "模型今天发布", confidence: "single_source", body: "头条正文。" }),
          card({ id: "c2", tier: "brief", title: "短讯甲标题", body: "短讯甲。" }),
          card({ id: "c3", tier: "brief", title: "短讯乙标题", body: "短讯乙。" }),
        ],
        sources: [
          source("s1", "https://a.example/1", "甲来源标题", "甲报"),
          source("s2", "https://b.example/2", "乙来源标题"),
        ],
      }),
    );
    expectOrder(html, [
      DATE,
      "今天值得看模型发布。",
      "头条",
      "模型今天发布",
      "短讯",
      "短讯甲标题",
      "短讯",
      "短讯乙标题",
      "s1 甲报",
      "甲来源标题",
      "s2 乙来源标题",
    ]);
    expect(html).toContain('class="card card-lead"');
    expect(html).toContain('class="card card-brief"');
    expect(html).toContain("border-left");
    expect(html).toContain('href="index.html"');
    expect(html).toContain(">往期</a>");
    expect(html).toContain('<p class="domain">AI</p>');
    expect(html).toContain("由 Lumi 生成 · 2026-12-03");
    expect(html.length).toBeLessThan(100_000);
  });

  it("AC-2: [s1] 链到来源网址,不存在的 [s9] 保持原文", () => {
    const url = "https://news.example.com/a?x=1&y=2";
    const html = renderReportPage(
      report({
        cards: [card({ id: "c1", tier: "lead", title: "带来源", body: "详见 [s1],缺的是 [s9]。" })],
        sources: [source("s1", url, "甲报道")],
      }),
    );
    expect(html).toContain(`<sup><a href="${url.replaceAll("&", "&amp;")}" target="_blank" rel="noopener noreferrer">s1</a></sup>`);
    expect(html).toContain("[s9]");
    expect(html).not.toContain("[s1]");
    expect(html).not.toMatch(/<a[^>]*>s9<\/a>/);
  });

  it("AC-3: 空行分段,连续的「- 」行渲染为列表", () => {
    const html = renderReportPage(
      report({
        cards: [
          card({
            id: "c1",
            tier: "brief",
            title: "分段",
            body: "第一段。\n\n第二段甲。\n第二段乙。\n\n- 要点一\n- 要点二\n\n-没有空格\n\n第三段。",
          }),
        ],
      }),
    );
    expectOrder(html, [
      "<p>第一段。</p>",
      "<p>第二段甲。<br>第二段乙。</p>",
      "<ul><li>要点一</li><li>要点二</li></ul>",
      "<p>-没有空格</p>",
      "<p>第三段。</p>",
    ]);
    expect(html).not.toContain("<li>没有空格</li>");
  });

  it("AC-4: 可信度三档、边界说明和单一来源标注", () => {
    const html = renderReportPage(
      report({
        cards: [
          card({
            id: "c1",
            tier: "lead",
            title: "已确认卡",
            attribution: "confirmed",
            confidence: "single_source",
            boundary: "不要显示这条边界",
          }),
          card({
            id: "c2",
            tier: "brief",
            title: "据报道卡",
            attribution: "reported",
            confidence: "multi_source",
            boundary: "仅转述媒体",
          }),
          card({
            id: "c3",
            tier: "brief",
            title: "未证实卡",
            attribution: "unverified",
            boundary: "尚无官方回应",
          }),
        ],
      }),
    );
    expect(html).toContain("已确认");
    expect(html).toContain("据报道");
    expect(html).toContain("未证实");
    expect(html).toContain("仅转述媒体");
    expect(html).toContain("尚无官方回应");
    expect(html).not.toContain("不要显示这条边界");
    expect(html.match(/\(单一来源\)/g)).toEqual(["(单一来源)"]);
    expect(html.indexOf("已确认卡(单一来源)")).toBeGreaterThan(-1);
  });

  it("AC-5: 有 forYou 和建议任务时显示,没有时不出现", () => {
    const present = renderReportPage(
      report({
        cards: [
          card({
            id: "c1",
            tier: "lead",
            title: "有关系",
            forYou: "面试可以讲这条",
            suggestedTasks: [
              { kind: "remind", label: "记下发布会" },
              { kind: "research", label: "对照文档" },
            ],
          }),
        ],
      }),
    );
    expect(present).toContain("和你的关系");
    expect(present).toContain("面试可以讲这条");
    expect(present).toContain("→ 记下发布会");
    expect(present).toContain("→ 对照文档");
    expect(present).not.toContain("remind");
    expect(present).not.toMatch(/<a[^>]*>→/);

    const absent = renderReportPage(
      report({ cards: [card({ id: "c1", tier: "brief", title: "没关系", body: "只有正文。" })] }),
    );
    expect(absent).not.toContain("和你的关系");
    expect(absent).not.toContain("→");
  });

  it("AC-6: 文字字段里的标记被转义,页面不含脚本、框架、表单、图片和事件属性", () => {
    const payload = `<script>alert(1)</script>" onmouseover="x&amp;'`;
    const escaped = "&lt;script&gt;alert(1)&lt;/script&gt;&quot; onmouseover=&quot;x&amp;amp;&#39;";
    const html = renderReportPage(
      report({
        summary: payload,
        cards: [
          card({
            id: "c1",
            tier: "lead",
            title: payload,
            body: payload,
            attribution: "reported",
            boundary: payload,
            forYou: payload,
            suggestedTasks: [{ kind: "todo", label: payload }],
          }),
        ],
        sources: [source("s1", "https://a.example/1", payload, payload)],
      }),
    );
    expect(html.split(escaped).length - 1).toBe(8);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<img");
    expect(tagEventAttributes(html)).toEqual([]);
  });

  it("AC-7: 含 CSP、viewport 和中文语言,样式不引用外部地址", () => {
    const html = renderReportPage(
      report({
        cards: [card({ id: "c1", tier: "brief", title: "版式" })],
        sources: [source("s1", "https://a.example/1", "甲报道")],
      }),
    );
    expect(html).toContain('<html lang="zh-CN">');
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    );
    const style = /<style>([\s\S]*)<\/style>/.exec(html)?.[1] ?? "";
    expect(style).toContain("prefers-color-scheme");
    expect(style).toContain("680px");
    expect(style).not.toMatch(/https?:|@import|@font-face/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).toContain('href="https://a.example/1"');
  });

  it("AC-8: degraded 和 failed 列出每条降级原因,failed 没有卡片也是完整页面", () => {
    const degraded = renderReportPage(
      report({
        status: "degraded",
        summary: "今天只留下一条。",
        degradations: ["丢弃 1 张卡", "来源不足"],
        cards: [card({ id: "c1", tier: "brief", title: "留下的短讯" })],
      }),
    );
    expectOrder(degraded, ["今天只留下一条。", "丢弃 1 张卡", "来源不足", "留下的短讯"]);

    const failed = renderReportPage(
      report({
        status: "failed",
        summary: "今天没有写成。",
        degradations: ["没有材料", "已中止"],
      }),
    );
    expect(failed.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(failed).toContain('<html lang="zh-CN">');
    expectOrder(failed, ["今天没有写成。", "没有材料", "已中止"]);
    expect(failed).not.toContain("头条");
    expect(failed).not.toContain("短讯");

    const complete = renderReportPage(report({ degradations: ["不该出现的降级"] }));
    expect(complete).not.toContain("不该出现的降级");
  });

  it("AC-11: 同一输入两次调用结果相同", () => {
    const input = report({
      cards: [card({ id: "c1", tier: "lead", title: "同样的标题", body: "同样的正文 [s1]。" })],
      sources: [source("s1", "https://a.example/1", "甲报道", "甲报")],
    });
    expect(renderReportPage(input)).toBe(renderReportPage(input));
  });
});

describe("renderIndexPage", () => {
  it("AC-12: 只保留合法日期,去重后从新到旧,空目录有提示", () => {
    const input = [
      "2026-01-02",
      "../x",
      "2026-13-40",
      "2026-03-01",
      "2026-01-02",
      "2024-02-29",
      "2023-02-29",
      "2026-02-29",
    ];
    const snapshot = [...input];
    const html = renderIndexPage(input);
    expect(input).toEqual(snapshot);
    expectOrder(html, [
      'href="2026-03-01-ai.html"',
      ">2026-03-01</a>",
      'href="2026-01-02-ai.html"',
      'href="2024-02-29-ai.html"',
    ]);
    expect(html.match(/2026-01-02-ai\.html/g)).toEqual(["2026-01-02-ai.html"]);
    expect(html).not.toContain("../x");
    expect(html).not.toContain("2026-13-40");
    expect(html).not.toContain("2023-02-29");
    expect(html).not.toContain("2026-02-29");
    expect(html).toContain('<html lang="zh-CN">');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    );
    expect(html).toContain("Lumi AI 日报 · 往期");
    expect(html).not.toContain("<script");

    const empty = renderIndexPage([]);
    expect(empty).toContain("还没有日报");
    expect(empty).not.toContain("-ai.html");
    expect(empty).toContain("Content-Security-Policy");
    expect(empty).toContain("viewport");
    expect(renderIndexPage(["../x", "2026-13-40"])).toContain("还没有日报");
  });
});
