import { describe, expect, it } from "vitest";
import { reportSchema, validateReport } from "../../src/schemas/index.js";
import {
  SAME_HOST_A,
  SAME_HOST_B,
  baseReportV2,
  bodyText,
  briefCard,
  fullAllowed,
  fullReportV2,
  leadCard,
} from "./v2-helpers.js";

function errorsOf(input: unknown, allowed: ReadonlySet<string> = new Set([SAME_HOST_A])): string[] {
  const result = validateReport(input, { allowedUrls: allowed });
  expect(result.ok).toBe(false);
  if (result.ok) return [];
  return result.errors;
}

describe("report schema v2", () => {
  it("AC-1: 合规 v2 报告通过校验,confidence 按 body 引用的来源主机数计算并覆盖输入", () => {
    const result = validateReport(fullReportV2(), { allowedUrls: fullAllowed });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report.version).toBe(2);
    expect(result.report.cards.map((card) => card.confidence)).toEqual([
      "single_source",
      "single_source",
      "multi_source",
    ]);
    expect(reportSchema.safeParse(result.report).success).toBe(true);

    const subdomain = baseReportV2();
    subdomain.sources = [
      { id: "s1", url: "https://blog.a.com/1", title: "甲报道" },
      { id: "s2", url: "https://WWW.A.com/y", title: "乙报道" },
    ];
    subdomain.cards = [
      leadCard({ body: bodyText(150, ["s1", "s2"]) }),
    ];
    const sub = validateReport(subdomain, {
      allowedUrls: new Set(["https://blog.a.com/1", "https://WWW.A.com/y"]),
    });
    expect(sub.ok).toBe(true);
    if (sub.ok) expect(sub.report.cards[0]?.confidence).toBe("multi_source");

    const folded = baseReportV2();
    folded.sources = [
      { id: "s1", url: "https://WWW.A.com/x", title: "甲报道" },
      { id: "s2", url: "https://a.com/y", title: "乙报道" },
    ];
    folded.cards = [leadCard({ body: bodyText(150, ["s1", "s2"]) })];
    const sameHost = validateReport(folded, {
      allowedUrls: new Set(["https://WWW.A.com/x", "https://a.com/y"]),
    });
    expect(sameHost.ok).toBe(true);
    if (sameHost.ok) expect(sameHost.report.cards[0]?.confidence).toBe("single_source");
  });

  it("AC-2: body 引用不存在来源时报错", () => {
    const report = baseReportV2();
    report.cards[0] = leadCard({ body: bodyText(150, ["s1", "s9"]) });
    expect(errorsOf(report)).toContain("cards[0].body 引用的 s9 不在 sources 里");
  });

  it("AC-2: 某来源未被任何 body 引用时报错", () => {
    const report = baseReportV2();
    report.sources.push({ id: "s2", url: SAME_HOST_B, title: "乙报道" });
    expect(errorsOf(report, new Set([SAME_HOST_A, SAME_HOST_B]))).toContain("sources[1] 未被任何卡片引用");
  });

  it("AC-2: 卡片 body 未引用任何来源时报错", () => {
    const report = baseReportV2();
    report.cards[0] = leadCard({ body: "字".repeat(150) });
    expect(errorsOf(report)).toContain("cards[0].body 未引用任何来源");
  });

  it("AC-2: 单卡 body 引用超过 4 个来源时报错", () => {
    const report = baseReportV2();
    report.sources = [
      { id: "s1", url: SAME_HOST_A, title: "一" },
      { id: "s2", url: SAME_HOST_B, title: "二" },
      { id: "s3", url: "https://c.example/1", title: "三" },
      { id: "s4", url: "https://d.example/1", title: "四" },
      { id: "s5", url: "https://e.example/1", title: "五" },
    ];
    report.cards = [leadCard({ body: bodyText(150, ["s1", "s2", "s3", "s4", "s5"]) })];
    expect(errorsOf(report, new Set(report.sources.map((s) => s.url)))).toContain(
      "cards[0].body 引用了 5 个来源,上限 4",
    );
  });

  it("AC-3: 头条 body 去掉标记后低于下限或高于上限时报错,边界通过", () => {
    const under = baseReportV2();
    under.cards[0] = leadCard({ body: bodyText(149, ["s1"]) });
    expect(errorsOf(under)).toContain("cards[0].body 去掉来源标记后 149 字,头条下限 150");

    const over = baseReportV2();
    over.cards[0] = leadCard({ body: bodyText(351, ["s1"]) });
    expect(errorsOf(over)).toContain("cards[0].body 去掉来源标记后 351 字,头条上限 350");

    const exactLow = baseReportV2();
    exactLow.cards[0] = leadCard({ body: bodyText(150, ["s1"]) });
    expect(validateReport(exactLow, { allowedUrls: new Set([SAME_HOST_A]) }).ok).toBe(true);

    const exactHigh = baseReportV2();
    exactHigh.cards[0] = leadCard({ body: bodyText(350, ["s1"]) });
    expect(validateReport(exactHigh, { allowedUrls: new Set([SAME_HOST_A]) }).ok).toBe(true);
  });

  it("AC-3: 短讯 body 去掉标记后低于下限或高于上限时报错,边界通过", () => {
    const report = baseReportV2();
    report.cards = [
      leadCard({ body: bodyText(150, ["s1"], "头条先讲这件事") }),
      briefCard("c2", { body: bodyText(40, ["s1"], "短讯另起一个头") }),
    ];

    const under = structuredClone(report);
    under.cards[1] = briefCard("c2", { body: bodyText(39, ["s1"], "短讯另起一个头") });
    expect(errorsOf(under, new Set([SAME_HOST_A]))).toContain(
      "cards[1].body 去掉来源标记后 39 字,短讯下限 40",
    );

    const over = structuredClone(report);
    over.cards[1] = briefCard("c2", { body: bodyText(121, ["s1"], "短讯另起一个头") });
    expect(errorsOf(over, new Set([SAME_HOST_A]))).toContain(
      "cards[1].body 去掉来源标记后 121 字,短讯上限 120",
    );

    const exactLow = structuredClone(report);
    exactLow.cards[1] = briefCard("c2", { body: bodyText(40, ["s1"], "短讯另起一个头") });
    expect(validateReport(exactLow, { allowedUrls: new Set([SAME_HOST_A]) }).ok).toBe(true);

    const exactHigh = structuredClone(report);
    exactHigh.cards[1] = briefCard("c2", { body: bodyText(120, ["s1"], "短讯另起一个头") });
    expect(validateReport(exactHigh, { allowedUrls: new Set([SAME_HOST_A]) }).ok).toBe(true);
  });

  it("AC-3: 计篇幅时去掉 body 中的 [sN] 标记", () => {
    const report = baseReportV2();
    report.cards[0] = leadCard({
      body: `${"字".repeat(145)}中间[s1]末尾`,
    });
    expect(errorsOf(report)).toContain("cards[0].body 去掉来源标记后 149 字,头条下限 150");
  });

  it("AC-4: reported 或 unverified 且缺少 boundary 时报错", () => {
    const reported = baseReportV2();
    reported.cards[0] = leadCard({ attribution: "reported" });
    expect(errorsOf(reported)).toContain("cards[0] 的 attribution 为 reported,缺少 boundary");

    const unverified = baseReportV2();
    unverified.cards[0] = leadCard({ attribution: "unverified" });
    expect(errorsOf(unverified)).toContain("cards[0] 的 attribution 为 unverified,缺少 boundary");
  });

  it("AC-4: confirmed 时 boundary 可省略", () => {
    const report = baseReportV2();
    report.cards[0] = leadCard({ attribution: "confirmed" });
    expect(validateReport(report, { allowedUrls: new Set([SAME_HOST_A]) }).ok).toBe(true);
  });

  it("AC-5: 两张卡 body 前 6 字相同时报错", () => {
    const report = baseReportV2();
    const prefix = "今天头条大事";
    report.cards = [
      leadCard({ body: `${prefix}${"字".repeat(144)}[s1]` }),
      briefCard("c2", { body: `${prefix}${"字".repeat(34)}[s1]` }),
    ];
    expect(errorsOf(report)).toEqual(
      expect.arrayContaining(["cards[1].body 与 cards[0].body 开头相同「今天头条大事」"]),
    );
  });

  it("AC-5: 两张卡 forYou 前 4 字相同时报错", () => {
    const report = baseReportV2();
    report.cards = [
      leadCard({ forYou: "面试可讲这件事" }),
      briefCard("c2", { forYou: "面试可讲另一件" }),
    ];
    expect(errorsOf(report)).toContain('cards[1].forYou 与 cards[0].forYou 开头相同「面试可讲」');
  });

  it("AC-5: forYou 都省略时通过", () => {
    const report = baseReportV2();
    report.cards = [
      leadCard({ body: bodyText(150, ["s1"], "头条先讲这件事") }),
      briefCard("c2", { body: bodyText(40, ["s1"], "短讯另起一个头") }),
    ];
    expect(validateReport(report, { allowedUrls: new Set([SAME_HOST_A]) }).ok).toBe(true);
  });

  it("AC-6: lead 超过 1 张时报错", () => {
    const report = baseReportV2();
    report.cards = [leadCard(), leadCard({ id: "c2", title: "第二条头条" })];
    expect(errorsOf(report)).toContain("cards 有 2 张头条,上限 1");
  });

  it("AC-6: lead 不在第一时报错", () => {
    const report = baseReportV2();
    report.cards = [briefCard("c2", { body: bodyText(40, ["s1"]) }), leadCard()];
    expect(errorsOf(report)).toContain("cards[0] 必须是 tier lead 的头条,实际是 brief");
  });

  it("AC-6: complete 且有卡但没有 lead 时报错", () => {
    const report = baseReportV2();
    report.status = "complete";
    report.cards = [briefCard("c2"), briefCard("c3", { id: "c3", body: bodyText(41, ["s1"]) })];
    expect(errorsOf(report)).toContain("status 为 complete 且 cards 非空时必须恰好 1 张头条");
  });

  it("AC-6: degraded 报告可以没有 lead", () => {
    const report = baseReportV2();
    report.status = "degraded";
    report.cards = [
      briefCard("c2", { body: bodyText(40, ["s1"], "短讯先说一件事") }),
      briefCard("c3", { id: "c3", body: bodyText(41, ["s1"], "另一条短讯开头") }),
    ];
    const result = validateReport(report, { allowedUrls: new Set([SAME_HOST_A]) });
    expect(result.ok).toBe(true);
  });

  it("AC-10: 报告 version 必须为 2", () => {
    const missing = baseReportV2() as unknown as { version?: number };
    delete missing.version;
    expect(errorsOf(missing)).toContain("version 缺失");

    const wrong = baseReportV2();
    (wrong as { version: number }).version = 1;
    expect(errorsOf(wrong)).toContain("version 应为 2");
  });
});