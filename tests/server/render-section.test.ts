import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderIndexPage, renderReportPage } from "../../src/page/render.js";
import type { Card, Report, Source } from "../../src/schemas/index.js";

const DATE = "2026-12-03";

function source(id: string, url: string, title: string): Source {
  return { id, url, title };
}

function card(input: Partial<Card> & Pick<Card, "id" | "tier" | "title">): Card {
  return {
    body: "正文一段。",
    attribution: "confirmed",
    confidence: "multi_source",
    ...input,
  };
}

function sampleReport(): Report {
  return {
    id: `${DATE}-ai`,
    version: 2,
    date: DATE,
    domain: "ai",
    status: "complete",
    summary: "今天值得看模型发布。",
    cards: [
      card({ id: "c1", tier: "lead", title: "模型今天发布", confidence: "single_source", body: "头条正文。" }),
      card({ id: "c2", tier: "brief", title: "短讯甲标题", body: "短讯甲。" }),
    ],
    sources: [source("s1", "https://a.example/1", "甲来源标题")],
    meta: {
      userId: "me",
      personalized: false,
      degradations: [],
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

describe("renderReportSection", () => {
  it("AC-12: renderReportPage 与 renderIndexPage 输出与冻结基线逐字节相同", () => {
    const report = sampleReport();
    const indexInput = ["2026-03-01", "2026-01-02", "../x"];
    const reportHtml = renderReportPage(report);
    const indexHtml = renderIndexPage(indexInput);
    const baselineReport = readFileSync(new URL("./fixtures/render-report-baseline.html", import.meta.url), "utf8");
    const baselineIndex = readFileSync(new URL("./fixtures/render-index-baseline.html", import.meta.url), "utf8");
    expect(reportHtml).toBe(baselineReport);
    expect(indexHtml).toBe(baselineIndex);
  });
});