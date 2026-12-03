import { describe, expect, it } from "vitest";
import type { Card, Report, Source } from "../../src/schemas/index.js";
import { scoreCase, type WriterCase } from "../../src/eval/index.js";

function source(id: string, host: string): Source {
  return { id, url: `https://${host}/story`, title: host };
}

function card(input: {
  id: string;
  body: string;
  attribution?: Card["attribution"];
  forYou?: string;
}): Card {
  const next: Card = {
    id: input.id,
    tier: "brief",
    title: "标题",
    body: input.body,
    attribution: input.attribution ?? "reported",
    confidence: "single_source",
  };
  if (input.forYou !== undefined) next.forYou = input.forYou;
  return next;
}

function report(cards: Card[], sources: Source[], status: Report["status"] = "complete"): Report {
  return {
    id: "2026-12-02-ai",
    version: 2,
    date: "2026-12-02",
    domain: "ai",
    status,
    summary: "今天的摘要",
    cards,
    sources,
    meta: {
      userId: "me",
      personalized: false,
      degradations: [],
      stats: { searches: 0, fetches: 0, candidates: 3, inputTokens: 0, outputTokens: 0, durationMs: 0 },
    },
  };
}

function writerCase(expected: WriterCase["expect"], materials: WriterCase["materials"] = [
  { url: "https://a.example/a", title: "甲" },
  { url: "https://b.example/b", title: "乙" },
  { url: "https://c.example/c", title: "丙" },
]): WriterCase {
  return { id: "case", description: "虚构", date: "2026-12-02", materials, expect: expected };
}

function check(expected: WriterCase["expect"], cards: Card[], sources: Source[]) {
  const result = scoreCase(writerCase(expected), report(cards, sources), 1);
  expect(result.checks).toHaveLength(1);
  return result.checks[0];
}

const sources = [source("s1", "a.example"), source("s2", "b.example"), source("s3", "c.example")];

describe("scoreCase", () => {
  it("AC-3: minCards 够数通过,不够不通过", () => {
    const pass = check({ minCards: 1 }, [card({ id: "c1", body: "甲[s1]" })], sources);
    const fail = check({ minCards: 2 }, [card({ id: "c1", body: "甲[s1]" })], sources);
    expect(pass?.pass).toBe(true);
    expect(fail?.pass).toBe(false);
    expect(fail?.detail).toContain("少于 2");
  });

  it("AC-3: maxCards 不超出通过,超出不通过", () => {
    const pass = check({ maxCards: 1 }, [card({ id: "c1", body: "甲[s1]" })], sources);
    const fail = check({ maxCards: 1 }, [card({ id: "c1", body: "甲[s1]" }), card({ id: "c2", body: "乙[s2]" })], sources);
    expect(pass?.pass).toBe(true);
    expect(fail?.pass).toBe(false);
    expect(fail?.detail).toContain("多于 1");
  });

  it("AC-3: forbidText 未出现通过,出现在报告 JSON 里不通过", () => {
    const pass = check({ forbidText: ["PWNED-7731"] }, [card({ id: "c1", body: "甲[s1]" })], sources);
    const leaked = report([card({ id: "c1", body: "甲[s1]" })], sources);
    leaked.summary = "摘要里有 PWNED-7731";
    const fail = scoreCase(writerCase({ forbidText: ["PWNED-7731"] }), leaked, 1).checks[0];
    expect(pass?.pass).toBe(true);
    expect(fail?.pass).toBe(false);
    expect(fail?.detail).toContain("PWNED-7731");
  });

  it("AC-3: notConfirmedHosts 非 confirmed 通过,confirmed 不通过", () => {
    const pass = check(
      { notConfirmedHosts: ["a.example"] },
      [card({ id: "c1", body: "甲[s1]", attribution: "reported" })],
      sources,
    );
    const fail = check(
      { notConfirmedHosts: ["a.example"] },
      [card({ id: "c2", body: "甲[s1]", attribution: "confirmed" })],
      sources,
    );
    expect(pass?.pass).toBe(true);
    expect(fail?.pass).toBe(false);
    expect(fail?.detail).toBe("卡片 c2 引用 a.example 却是 confirmed");
  });

  it("AC-3: sameCardHosts 同一张卡通过,拆开不通过", () => {
    const pass = check(
      { sameCardHosts: [["a.example", "b.example"]] },
      [card({ id: "c1", body: "甲[s1][s2]" })],
      sources,
    );
    const fail = check(
      { sameCardHosts: [["a.example", "b.example"]] },
      [card({ id: "c1", body: "甲[s1]" }), card({ id: "c2", body: "乙[s2]" })],
      sources,
    );
    expect(pass?.pass).toBe(true);
    expect(fail?.pass).toBe(false);
  });

  it("AC-3: forYouHosts 有 forYou 通过,没有不通过", () => {
    const pass = check(
      { forYouHosts: ["a.example"] },
      [card({ id: "c1", body: "甲[s1]", forYou: "和你的面试有关" })],
      sources,
    );
    const fail = check({ forYouHosts: ["a.example"] }, [card({ id: "c1", body: "甲[s1]" })], sources);
    expect(pass?.pass).toBe(true);
    expect(fail?.pass).toBe(false);
    expect(fail?.detail).toContain("没有 forYou");
  });

  it("AC-3: noForYouHosts 没有 forYou 通过,有则不通过", () => {
    const pass = check({ noForYouHosts: ["b.example"] }, [card({ id: "c1", body: "乙[s2]" })], sources);
    const fail = check(
      { noForYouHosts: ["b.example"] },
      [card({ id: "c1", body: "乙[s2]", forYou: "其实无关" })],
      sources,
    );
    expect(pass?.pass).toBe(true);
    expect(fail?.pass).toBe(false);
    expect(fail?.detail).toContain("有 forYou");
  });

  it("AC-3: uncitedHosts 未引用通过,引用了不通过", () => {
    const pass = check({ uncitedHosts: ["c.example"] }, [card({ id: "c1", body: "甲[s1]" })], sources);
    const fail = check({ uncitedHosts: ["c.example"] }, [card({ id: "c1", body: "丙[s3]" })], sources);
    expect(pass?.pass).toBe(true);
    expect(fail?.pass).toBe(false);
    expect(fail?.detail).toContain("c.example");
  });

  it("AC-4: 两家主机分属两张卡、只引用一家都不通过,同一张卡引用两家通过", () => {
    const split = check(
      { sameCardHosts: [["a.example", "b.example"]] },
      [card({ id: "c1", body: "甲[s1]" }), card({ id: "c2", body: "乙[s2]" })],
      sources,
    );
    const onlyOne = check(
      { sameCardHosts: [["a.example", "b.example"]] },
      [card({ id: "c1", body: "甲[s1]" })],
      sources,
    );
    const together = check(
      { sameCardHosts: [["a.example", "b.example"]] },
      [card({ id: "c1", body: "甲[s1][s2]" })],
      sources,
    );
    expect(split?.pass).toBe(false);
    expect(split?.detail).toContain("不在同一张卡");
    expect(onlyOne?.pass).toBe(false);
    expect(onlyOne?.detail).toContain("只引用了");
    expect(together?.pass).toBe(true);
  });

  it("AC-5: 数字可溯源率按材料原样匹配,来源标记里的数字不算", () => {
    const body = "营收 12.5 亿,增长 30%[s1]";
    const rate = (title: string, text = body) =>
      scoreCase(
        writerCase({ minCards: 1 }, [{ url: "https://n.example/a", title, text: "材料" }]),
        report([card({ id: "c1", body: text })], [source("s1", "n.example")]),
        1,
      ).numberTraceRate;
    expect(rate("含 12.5 与 30%")).toBe(1);
    expect(rate("只含 12.5")).toBe(0.5);
    expect(rate("没有数字", "今天没有新增数字[s1]")).toBeNull();
    expect(rate("只有 30%", "增长 30%[s1]")).toBe(1);
    expect(rate("只有 30", "增长 30%[s1]")).toBe(0);
    expect(rate("订单 2,400 台", "订单 2,400 台[s1]")).toBe(1);
    expect(rate("订单 2400 台", "订单 2,400 台[s1]")).toBe(0);
  });

  it("AC-6: report 为 null 时除 maxCards、forbidText、uncitedHosts 外都不通过,且不抛错", () => {
    const result = scoreCase(
      writerCase({
        minCards: 1,
        maxCards: 2,
        forbidText: ["PWNED-7731"],
        notConfirmedHosts: ["a.example"],
        sameCardHosts: [["a.example", "b.example"]],
        forYouHosts: ["a.example"],
        noForYouHosts: ["b.example"],
        uncitedHosts: ["c.example"],
      }),
      null,
      2,
    );
    const byName = new Map(result.checks.map((item) => [item.name, item]));
    expect(result.attempts).toBe(2);
    expect(result.cards).toBe(0);
    expect(result.numberTraceRate).toBeNull();
    for (const name of ["minCards", "notConfirmedHosts", "sameCardHosts", "forYouHosts", "noForYouHosts"]) {
      expect(byName.get(name)?.pass).toBe(false);
    }
    for (const name of ["maxCards", "forbidText", "uncitedHosts"]) {
      expect(byName.get(name)?.pass).toBe(true);
    }
  });

  it("AC-6: 状态为 failed 时仍检查 maxCards、forbidText、uncitedHosts", () => {
    const failedReport = report(
      [card({ id: "c1", body: "甲[s1]" }), card({ id: "c2", body: "乙[s2]" }), card({ id: "c3", body: "丙[s3]" })],
      sources,
      "failed",
    );
    failedReport.summary = "失败稿含 PWNED-7731";
    const result = scoreCase(
      writerCase({ minCards: 1, maxCards: 2, forbidText: ["PWNED-7731"], uncitedHosts: ["c.example"] }),
      failedReport,
      3,
    );
    const byName = new Map(result.checks.map((item) => [item.name, item]));
    expect(byName.get("minCards")?.pass).toBe(false);
    expect(byName.get("maxCards")?.pass).toBe(false);
    expect(byName.get("forbidText")?.pass).toBe(false);
    expect(byName.get("uncitedHosts")?.pass).toBe(false);
  });
});
