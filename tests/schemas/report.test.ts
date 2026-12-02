import { describe, expect, it } from "vitest";
import { countChars, validateReport } from "../../src/schemas/index.js";
import {
  SAME_HOST_A,
  SAME_HOST_B,
  WWW,
  baseReportV2,
  bodyText,
  briefCard,
  leadCard,
  type DraftReportV2,
} from "./v2-helpers.js";

function errorsOf(input: unknown, allowed: ReadonlySet<string> = new Set([SAME_HOST_A])): string[] {
  const result = validateReport(input, { allowedUrls: allowed });
  expect(result.ok).toBe(false);
  if (result.ok) return [];
  return result.errors;
}

describe("report schema", () => {
  it("AC-2: countChars 按词计英文数字,汉字与全角标点逐个计,空白不计", () => {
    expect(countChars("OpenAI 发布 GPT-5.5")).toBe(4);
    expect(countChars("3.7 万 token")).toBe(3);
    expect(countChars("+17.1%")).toBe(3);
    expect(countChars("111.50")).toBe(1);
    expect(countChars("纯中文按字数计")).toBe(7);
    expect(countChars("，")).toBe(1);
    expect(countChars("  \n\t")).toBe(0);
  });

  it("AC-3: 字数超出上限 1 字时报错,恰好等于上限时通过", () => {
    const cases: Array<{ apply: (report: DraftReportV2, text: string) => void; path: string; max: number }> = [
      {
        path: "cards[0].title",
        max: 30,
        apply: (report, text) => {
          const card = report.cards[0];
          if (card) card.title = text;
        },
      },
      {
        path: "cards[0].boundary",
        max: 60,
        apply: (report, text) => {
          const card = report.cards[0];
          if (card) {
            card.attribution = "reported";
            card.boundary = text;
          }
        },
      },
      {
        path: "cards[0].forYou",
        max: 80,
        apply: (report, text) => {
          const card = report.cards[0];
          if (card) card.forYou = text;
        },
      },
      {
        path: "cards[0].suggestedTasks[0].label",
        max: 20,
        apply: (report, text) => {
          const card = report.cards[0];
          if (card) card.suggestedTasks = [{ kind: "track", label: text }];
        },
      },
      {
        path: "summary",
        max: 60,
        apply: (report, text) => {
          report.summary = text;
        },
      },
    ];

    for (const item of cases) {
      const over = baseReportV2();
      item.apply(over, "字".repeat(item.max + 1));
      expect(errorsOf(over)).toContain(`${item.path} 有 ${item.max + 1} 字,上限 ${item.max}`);

      const exact = baseReportV2();
      item.apply(exact, "字".repeat(item.max));
      const result = validateReport(exact, { allowedUrls: new Set([SAME_HOST_A]) });
      expect(result.ok, item.path).toBe(true);
    }

    const report = baseReportV2();
    report.cards.push(
      briefCard("c2", {
        title: "字".repeat(31),
        body: bodyText(40, ["s1"]),
      }),
    );
    expect(errorsOf(report)).toContain("cards[1].title 有 31 字,上限 30");
  });

  it("AC-4: 来源引用、未引用和重复 id 各自报错", () => {
    const missing = baseReportV2();
    missing.cards[0] = leadCard({
      body: bodyText(150, ["s1", "s9"]),
    });
    expect(errorsOf(missing)).toContain("cards[0].body 引用的 s9 不在 sources 里");

    const unused = baseReportV2();
    unused.sources.push({ id: "s2", url: SAME_HOST_B, title: "乙报道" });
    expect(errorsOf(unused, new Set([SAME_HOST_A, SAME_HOST_B]))).toContain("sources[1] 未被任何卡片引用");

    const duplicateCards = baseReportV2();
    duplicateCards.cards.push(
      briefCard("c1", {
        title: "另一条也重要",
        body: bodyText(40, ["s1"]),
      }),
    );
    expect(errorsOf(duplicateCards)).toContain("cards[1].id 与 cards[0].id 重复,都是 c1");

    const duplicateSources = baseReportV2();
    duplicateSources.sources.push({ id: "s1", url: SAME_HOST_B, title: "乙报道" });
    expect(errorsOf(duplicateSources, new Set([SAME_HOST_A, SAME_HOST_B]))).toContain(
      "sources[1].id 与 sources[0].id 重复,都是 s1",
    );
  });

  it("AC-5: 来源网址必须在 allowedUrls 中,末尾斜杠和片段视为同一网址", () => {
    const blocked = baseReportV2();
    blocked.sources[0] = { id: "s1", url: "https://example.com/missing", title: "甲报道" };
    expect(errorsOf(blocked, new Set([SAME_HOST_A]))).toContain(
      "sources[0].url 不是本次搜到或读到的网址",
    );

    const indexed = baseReportV2();
    indexed.cards = [
      leadCard(),
      briefCard("c2", { body: bodyText(40, ["s2"]) }),
      briefCard("c3", { body: bodyText(40, ["s3"]) }),
      briefCard("c4", { body: bodyText(40, ["s4"]) }),
    ];
    indexed.sources = [
      { id: "s1", url: SAME_HOST_A, title: "甲报道" },
      { id: "s2", url: SAME_HOST_B, title: "乙报道" },
      { id: "s3", url: WWW, title: "丙报道" },
      { id: "s4", url: "https://blocked.example/no", title: "丁报道" },
    ];
    expect(errorsOf(indexed, new Set([SAME_HOST_A, SAME_HOST_B, WWW]))).toContain(
      "sources[3].url 不是本次搜到或读到的网址",
    );

    const equivalents = [
      ["https://example.com/a/", "https://example.com/a"],
      ["https://example.com/a#section", "https://example.com/a"],
      ["https://example.com/a/#frag", "https://example.com/a"],
      ["https://example.com/a", "https://example.com/a/"],
      ["https://example.com/a", "https://example.com/a#x"],
    ] as const;
    for (const [sourceUrl, allowedUrl] of equivalents) {
      const report = baseReportV2();
      report.sources[0] = { id: "s1", url: sourceUrl, title: "甲报道" };
      const result = validateReport(report, { allowedUrls: new Set([allowedUrl]) });
      expect(result.ok, `${sourceUrl} vs ${allowedUrl}`).toBe(true);
    }
  });

  it("AC-6: 同时存在多个错误时一次全部列出", () => {
    const report = baseReportV2();
    report.summary = "字".repeat(61);
    const card = report.cards[0];
    if (card) {
      card.title = "字".repeat(31);
      card.body = bodyText(150, ["s9"]);
    }
    report.sources.push({ id: "s2", url: "https://blocked.example/no", title: "乙报道" });
    const errors = errorsOf(report);
    expect(errors).toEqual([
      "cards[0].body 引用的 s9 不在 sources 里",
      "sources[0] 未被任何卡片引用",
      "sources[1] 未被任何卡片引用",
      "sources[1].url 不是本次搜到或读到的网址",
      "summary 有 61 字,上限 60",
      "cards[0].title 有 31 字,上限 30",
    ]);
  });

  it("AC-7: 结构错误转成中文错误信息,非对象也不抛异常", () => {
    expect(() => validateReport(null, { allowedUrls: new Set() })).not.toThrow();
    expect(() => validateReport("不是对象", { allowedUrls: new Set() })).not.toThrow();
    expect(() => validateReport(undefined, { allowedUrls: new Set() })).not.toThrow();
    expect(errorsOf(null, new Set())).toEqual(["输入必须是对象"]);
    expect(errorsOf("不是对象", new Set())).toEqual(["输入必须是对象"]);

    const missing = baseReportV2();
    const missingCard: { title?: string } = missing.cards[0] ?? {};
    delete missingCard.title;
    expect(errorsOf(missing)).toContain("cards[0].title 缺失");

    const wrongType = baseReportV2();
    const typed = wrongType as unknown as { cards: Array<{ title: unknown }> };
    const first = typed.cards[0];
    if (first) first.title = 123;
    expect(errorsOf(wrongType)).toContain("cards[0].title 类型错误");

    const extra = baseReportV2();
    const withExtra = extra as unknown as { cards: Array<Record<string, unknown>> };
    const extraCard = withExtra.cards[0];
    if (extraCard) extraCard.extra = true;
    expect(errorsOf(extra)).toContain("cards[0].extra 是未定义字段");

    const tooManyCards = baseReportV2();
    tooManyCards.cards = Array.from({ length: 6 }, (_, index) =>
      index === 0
        ? leadCard()
        : briefCard(`c${index + 1}`, { body: bodyText(40, ["s1"]) }),
    );
    expect(errorsOf(tooManyCards)).toContain("cards 有 6 张,上限 5");

    const badStats = baseReportV2();
    badStats.meta.stats.searches = -1;
    expect(errorsOf(badStats)).toContain("meta.stats.searches 必须是非负整数");

    const floatStats = baseReportV2();
    floatStats.meta.stats.fetches = 1.5;
    expect(errorsOf(floatStats)).toContain("meta.stats.fetches 必须是非负整数");

    const badDate = baseReportV2();
    badDate.date = "2026-02-31";
    expect(errorsOf(badDate)).toContain("date 必须是合法的 YYYY-MM-DD");

    const nonLeap = baseReportV2();
    nonLeap.date = "2026-02-29";
    expect(errorsOf(nonLeap)).toContain("date 必须是合法的 YYYY-MM-DD");

    const leap = baseReportV2();
    leap.date = "2024-02-29";
    leap.id = "2024-02-29-ai";
    expect(validateReport(leap, { allowedUrls: new Set([SAME_HOST_A]) }).ok).toBe(true);

    const badId = baseReportV2();
    badId.id = "not-the-date";
    expect(errorsOf(badId)).toContain("id 应为 2026-12-02-ai,实际是 not-the-date");

    for (const input of [null, "不是对象", missing, wrongType, extra]) {
      const result = validateReport(input, { allowedUrls: new Set([SAME_HOST_A]) });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.every((error) => !/Invalid|Expected|Unrecognized|Too big|Too small/i.test(error))).toBe(
          true,
        );
      }
    }
  });

  it("AC-8: 没有卡片和来源且 summary 合规时通过", () => {
    const report = baseReportV2();
    report.cards = [];
    report.sources = [];
    report.summary = "今天 AI 领域没有值得看的";
    report.meta.personalized = false;
    const result = validateReport(report, { allowedUrls: new Set() });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report.cards).toEqual([]);
    expect(result.report.sources).toEqual([]);
    expect(result.report.version).toBe(2);
  });

  it("AC-9: tier 与 attribution 取值非法时报错", () => {
    const badTier = baseReportV2();
    (badTier.cards[0] as { tier: string }).tier = "cover";
    expect(errorsOf(badTier)).toContain("cards[0].tier 取值无效");

    const badAttribution = baseReportV2();
    (badAttribution.cards[0] as { attribution: string }).attribution = "rumor";
    expect(errorsOf(badAttribution)).toContain("cards[0].attribution 取值无效");
  });
});