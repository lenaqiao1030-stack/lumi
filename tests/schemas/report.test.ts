import { describe, expect, it } from "vitest";
import { countChars, reportSchema, validateReport } from "../../src/schemas/index.js";

interface DraftHighlight {
  value: string;
  label: string;
  compareTo?: string;
}

interface DraftCard {
  id: string;
  title: string;
  highlight?: DraftHighlight;
  keyPoints: Array<{ text: string; sourceIds: string[] }>;
  relevance: string;
  sourceIds: string[];
  confidence?: "single_source" | "multi_source";
}

interface DraftSource {
  id: string;
  url: string;
  title: string;
  publisher?: string;
}

interface DraftReport {
  id: string;
  date: string;
  domain: "ai";
  status: "complete" | "degraded" | "failed";
  summary: string;
  cards: DraftCard[];
  sources: DraftSource[];
  meta: {
    personalized: boolean;
    degradations: string[];
    stats: {
      searches: number;
      fetches: number;
      candidates: number;
      inputTokens: number;
      outputTokens: number;
      durationMs: number;
    };
  };
}

const SAME_HOST_A = "https://news.example.com/a";
const SAME_HOST_B = "https://news.example.com/b";
const WWW = "https://www.a.com/1";
const APEX = "https://a.com/2";
const OTHER = "https://b.com/y";

function stats(overrides: Record<string, number> = {}) {
  return {
    searches: 1,
    fetches: 1,
    candidates: 1,
    inputTokens: 10,
    outputTokens: 5,
    durationMs: 100,
    ...overrides,
  };
}

function baseReport(): DraftReport {
  return {
    id: "2026-12-02-ai",
    date: "2026-12-02",
    domain: "ai" as const,
    status: "complete" as const,
    summary: "今天没有别的大事",
    cards: [
      {
        id: "c1",
        title: "模型发布了新版本",
        keyPoints: [{ text: "新版本今日上线", sourceIds: ["s1"] }],
        relevance: "因为你关注模型发布",
        sourceIds: ["s1"],
      },
    ],
    sources: [{ id: "s1", url: SAME_HOST_A, title: "甲报道", publisher: "甲" }],
    meta: { personalized: true, degradations: [], stats: stats() },
  };
}

function fullReport(): DraftReport {
  return {
    id: "2026-12-02-ai",
    date: "2026-12-02",
    domain: "ai" as const,
    status: "complete" as const,
    summary: "今天有三件值得看的事",
    cards: [
      {
        id: "c1",
        title: "模型发布了新版本",
        highlight: { value: "+17.1%", label: "首日涨幅", compareTo: "较发行价" },
        keyPoints: [{ text: "新版本今日上线", sourceIds: ["s1"] }],
        relevance: "因为你关注模型发布",
        sourceIds: ["s1", "s2"],
        confidence: "multi_source" as const,
      },
      {
        id: "c2",
        title: "开源协议有更新",
        keyPoints: [{ text: "新协议已经生效", sourceIds: ["s3", "s4"] }],
        relevance: "会影响你使用的工具",
        sourceIds: ["s3", "s4"],
      },
      {
        id: "c3",
        title: "两家公司同时发布",
        keyPoints: [{ text: "两家都发布了产品", sourceIds: ["s4", "s5"] }],
        relevance: "值得对比着看",
        sourceIds: ["s4", "s5"],
        confidence: "single_source" as const,
      },
    ],
    sources: [
      { id: "s1", url: SAME_HOST_A, title: "甲报道", publisher: "甲" },
      { id: "s2", url: SAME_HOST_B, title: "乙报道", publisher: "乙" },
      { id: "s3", url: WWW, title: "丙报道" },
      { id: "s4", url: APEX, title: "丁报道" },
      { id: "s5", url: OTHER, title: "戊报道" },
    ],
    meta: { personalized: true, degradations: [], stats: stats({ searches: 2, fetches: 3, candidates: 8 }) },
  };
}

const fullAllowed = new Set([SAME_HOST_A, SAME_HOST_B, WWW, APEX, OTHER]);

function errorsOf(input: unknown, allowed: ReadonlySet<string> = new Set([SAME_HOST_A])): string[] {
  const result = validateReport(input, { allowedUrls: allowed });
  expect(result.ok).toBe(false);
  if (result.ok) return [];
  return result.errors;
}

describe("report schema", () => {
  it("AC-1: 合规报告通过校验,confidence 按主机名计算并覆盖输入", () => {
    const result = validateReport(fullReport(), { allowedUrls: fullAllowed });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report.cards.map((card) => card.confidence)).toEqual([
      "single_source",
      "single_source",
      "multi_source",
    ]);
    expect(reportSchema.safeParse(result.report).success).toBe(true);

    const subdomain = baseReport();
    subdomain.sources = [
      { id: "s1", url: "https://blog.a.com/1", title: "甲报道" },
      { id: "s2", url: "https://WWW.A.com/y", title: "乙报道" },
    ];
    const card = subdomain.cards[0];
    if (card) {
      card.sourceIds = ["s1", "s2"];
      card.keyPoints = [{ text: "新版本今日上线", sourceIds: ["s1", "s2"] }];
    }
    const sub = validateReport(subdomain, {
      allowedUrls: new Set(["https://blog.a.com/1", "https://WWW.A.com/y"]),
    });
    expect(sub.ok).toBe(true);
    if (sub.ok) expect(sub.report.cards[0]?.confidence).toBe("multi_source");

    const folded = baseReport();
    folded.sources = [
      { id: "s1", url: "https://WWW.A.com/x", title: "甲报道" },
      { id: "s2", url: "https://a.com/y", title: "乙报道" },
    ];
    const foldedCard = folded.cards[0];
    if (foldedCard) foldedCard.sourceIds = ["s1", "s2"];
    const sameHost = validateReport(folded, {
      allowedUrls: new Set(["https://WWW.A.com/x", "https://a.com/y"]),
    });
    expect(sameHost.ok).toBe(true);
    if (sameHost.ok) expect(sameHost.report.cards[0]?.confidence).toBe("single_source");
  });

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
    const cases: Array<{ apply: (report: DraftReport, text: string) => void; path: string; max: number }> = [
      {
        path: "cards[0].title",
        max: 20,
        apply: (report, text) => {
          const card = report.cards[0];
          if (card) card.title = text;
        },
      },
      {
        path: "cards[0].highlight.value",
        max: 8,
        apply: (report, text) => {
          const card = report.cards[0];
          if (card) card.highlight = { value: text, label: "首日涨幅", compareTo: "较发行价" };
        },
      },
      {
        path: "cards[0].highlight.label",
        max: 12,
        apply: (report, text) => {
          const card = report.cards[0];
          if (card) card.highlight = { value: "+17.1%", label: text, compareTo: "较发行价" };
        },
      },
      {
        path: "cards[0].highlight.compareTo",
        max: 16,
        apply: (report, text) => {
          const card = report.cards[0];
          if (card) card.highlight = { value: "+17.1%", label: "首日涨幅", compareTo: text };
        },
      },
      {
        path: "cards[0].keyPoints[0].text",
        max: 25,
        apply: (report, text) => {
          const point = report.cards[0]?.keyPoints[0];
          if (point) point.text = text;
        },
      },
      {
        path: "cards[0].relevance",
        max: 30,
        apply: (report, text) => {
          const card = report.cards[0];
          if (card) card.relevance = text;
        },
      },
      {
        path: "summary",
        max: 40,
        apply: (report, text) => {
          report.summary = text;
        },
      },
    ];

    for (const item of cases) {
      const over = baseReport();
      item.apply(over, "字".repeat(item.max + 1));
      expect(errorsOf(over)).toContain(`${item.path} 有 ${item.max + 1} 字,上限 ${item.max}`);

      const exact = baseReport();
      item.apply(exact, "字".repeat(item.max));
      const result = validateReport(exact, { allowedUrls: new Set([SAME_HOST_A]) });
      expect(result.ok, item.path).toBe(true);
    }

    const report = baseReport();
    report.cards.push({
      id: "c2",
      title: "字".repeat(26),
      keyPoints: [{ text: "新版本今日上线", sourceIds: ["s1"] }],
      relevance: "因为你关注模型发布",
      sourceIds: ["s1"],
    });
    expect(errorsOf(report)).toContain("cards[1].title 有 26 字,上限 20");
  });

  it("AC-4: 来源引用、子集、未引用和重复 id 各自报错", () => {
    const missing = baseReport();
    const card = missing.cards[0];
    if (card) {
      card.sourceIds = ["s1", "s9"];
      card.keyPoints = [
        { text: "新版本今日上线", sourceIds: ["s1"] },
        { text: "价格同步公布", sourceIds: ["s1"] },
        { text: "文档已经更新", sourceIds: ["s9"] },
      ];
    }
    expect(errorsOf(missing)).toEqual(
      expect.arrayContaining([
        "cards[0].sourceIds 引用的 s9 不在 sources 里",
        "cards[0].keyPoints[2] 引用的 s9 不在 sources 里",
      ]),
    );

    const subset = baseReport();
    subset.sources.push({ id: "s2", url: SAME_HOST_B, title: "乙报道" });
    const subsetCard = subset.cards[0];
    if (subsetCard) subsetCard.keyPoints = [{ text: "新版本今日上线", sourceIds: ["s2"] }];
    const subsetErrors = errorsOf(subset, new Set([SAME_HOST_A, SAME_HOST_B]));
    expect(subsetErrors).toContain("cards[0].keyPoints[0] 引用的 s2 不在该卡片的 sourceIds 里");
    expect(subsetErrors.some((error) => error.includes("不在 sources 里"))).toBe(false);

    const unused = baseReport();
    unused.sources.push({ id: "s2", url: SAME_HOST_B, title: "乙报道" });
    expect(errorsOf(unused, new Set([SAME_HOST_A, SAME_HOST_B]))).toContain("sources[1] 未被任何卡片引用");

    const duplicateCards = baseReport();
    duplicateCards.cards.push({
      id: "c1",
      title: "另一条也重要",
      keyPoints: [{ text: "新版本今日上线", sourceIds: ["s1"] }],
      relevance: "因为你关注模型发布",
      sourceIds: ["s1"],
    });
    expect(errorsOf(duplicateCards)).toContain("cards[1].id 与 cards[0].id 重复,都是 c1");

    const duplicateSources = baseReport();
    duplicateSources.sources.push({ id: "s1", url: SAME_HOST_B, title: "乙报道" });
    expect(errorsOf(duplicateSources, new Set([SAME_HOST_A, SAME_HOST_B]))).toContain(
      "sources[1].id 与 sources[0].id 重复,都是 s1",
    );

    const duplicateRefs = baseReport();
    const refCard = duplicateRefs.cards[0];
    if (refCard) refCard.sourceIds = ["s1", "s1"];
    expect(errorsOf(duplicateRefs)).toContain("cards[0].sourceIds 含重复的 s1");
  });

  it("AC-4: 要点 sourceIds 重复且都在卡片来源里时通过", () => {
    const report = baseReport();
    const card = report.cards[0];
    if (card) card.keyPoints = [{ text: "新版本今日上线", sourceIds: ["s1", "s1"] }];
    expect(validateReport(report, { allowedUrls: new Set([SAME_HOST_A]) }).ok).toBe(true);
  });

  it("AC-5: 来源网址必须在 allowedUrls 中,末尾斜杠和片段视为同一网址", () => {
    const blocked = baseReport();
    blocked.sources[0] = { id: "s1", url: "https://example.com/missing", title: "甲报道" };
    expect(errorsOf(blocked, new Set([SAME_HOST_A]))).toContain(
      "sources[0].url 不是本次搜到或读到的网址",
    );

    const indexed = baseReport();
    indexed.cards.push(
      {
        id: "c2",
        title: "第二条也要看",
        keyPoints: [{ text: "新版本今日上线", sourceIds: ["s2"] }],
        relevance: "因为你关注模型发布",
        sourceIds: ["s2"],
      },
      {
        id: "c3",
        title: "第三条也要看",
        keyPoints: [{ text: "新版本今日上线", sourceIds: ["s3"] }],
        relevance: "因为你关注模型发布",
        sourceIds: ["s3"],
      },
      {
        id: "c4",
        title: "第四条也要看",
        keyPoints: [{ text: "新版本今日上线", sourceIds: ["s4"] }],
        relevance: "因为你关注模型发布",
        sourceIds: ["s4"],
      },
    );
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
      const report = baseReport();
      report.sources[0] = { id: "s1", url: sourceUrl, title: "甲报道" };
      const result = validateReport(report, { allowedUrls: new Set([allowedUrl]) });
      expect(result.ok, `${sourceUrl} vs ${allowedUrl}`).toBe(true);
    }
  });

  it("AC-6: 同时存在多个错误时一次全部列出", () => {
    const report = baseReport();
    report.summary = "字".repeat(41);
    const card = report.cards[0];
    if (card) {
      card.title = "字".repeat(21);
      card.keyPoints = [{ text: "新版本今日上线", sourceIds: ["s9"] }];
    }
    report.sources.push({ id: "s2", url: "https://blocked.example/no", title: "乙报道" });
    const errors = errorsOf(report);
    expect(errors).toEqual([
      "cards[0].keyPoints[0] 引用的 s9 不在 sources 里",
      "cards[0].keyPoints[0] 引用的 s9 不在该卡片的 sourceIds 里",
      "sources[1] 未被任何卡片引用",
      "sources[1].url 不是本次搜到或读到的网址",
      "summary 有 41 字,上限 40",
      "cards[0].title 有 21 字,上限 20",
    ]);
  });

  it("AC-7: 结构错误转成中文错误信息,非对象也不抛异常", () => {
    expect(() => validateReport(null, { allowedUrls: new Set() })).not.toThrow();
    expect(() => validateReport("不是对象", { allowedUrls: new Set() })).not.toThrow();
    expect(() => validateReport(undefined, { allowedUrls: new Set() })).not.toThrow();
    expect(errorsOf(null, new Set())).toEqual(["输入必须是对象"]);
    expect(errorsOf("不是对象", new Set())).toEqual(["输入必须是对象"]);

    const missing = baseReport();
    const missingCard: { title?: string } = missing.cards[0] ?? {};
    delete missingCard.title;
    expect(errorsOf(missing)).toContain("cards[0].title 缺失");

    const wrongType = baseReport();
    const typed = wrongType as unknown as { cards: Array<{ title: unknown }> };
    const first = typed.cards[0];
    if (first) first.title = 123;
    expect(errorsOf(wrongType)).toContain("cards[0].title 类型错误");

    const extra = baseReport();
    const withExtra = extra as unknown as { cards: Array<Record<string, unknown>> };
    const extraCard = withExtra.cards[0];
    if (extraCard) extraCard.extra = true;
    expect(errorsOf(extra)).toContain("cards[0].extra 是未定义字段");

    const tooManyCards = baseReport();
    tooManyCards.cards = Array.from({ length: 6 }, (_, index) => ({
      id: `c${index + 1}`,
      title: "模型发布了新版本",
      keyPoints: [{ text: "新版本今日上线", sourceIds: ["s1"] }],
      relevance: "因为你关注模型发布",
      sourceIds: ["s1"],
    }));
    expect(errorsOf(tooManyCards)).toContain("cards 有 6 张,上限 5");

    const tooManyPoints = baseReport();
    const pointCard = tooManyPoints.cards[0];
    if (pointCard) {
      pointCard.keyPoints = [
        { text: "新版本今日上线", sourceIds: ["s1"] },
        { text: "价格同步公布", sourceIds: ["s1"] },
        { text: "文档已经更新", sourceIds: ["s1"] },
        { text: "用户可以下载", sourceIds: ["s1"] },
      ];
    }
    expect(errorsOf(tooManyPoints)).toContain("cards[0].keyPoints 有 4 条,上限 3");

    const tooManySources = baseReport();
    const sourceCard = tooManySources.cards[0];
    if (sourceCard) sourceCard.sourceIds = ["s1", "s2", "s3", "s4"];
    expect(errorsOf(tooManySources)).toContain("cards[0].sourceIds 有 4 个,上限 3");

    const badStats = baseReport();
    badStats.meta.stats.searches = -1;
    expect(errorsOf(badStats)).toContain("meta.stats.searches 必须是非负整数");

    const floatStats = baseReport();
    floatStats.meta.stats.fetches = 1.5;
    expect(errorsOf(floatStats)).toContain("meta.stats.fetches 必须是非负整数");

    const badDate = baseReport();
    badDate.date = "2026-02-31";
    expect(errorsOf(badDate)).toContain("date 必须是合法的 YYYY-MM-DD");

    const nonLeap = baseReport();
    nonLeap.date = "2026-02-29";
    expect(errorsOf(nonLeap)).toContain("date 必须是合法的 YYYY-MM-DD");

    const leap = baseReport();
    leap.date = "2024-02-29";
    leap.id = "2024-02-29-ai";
    expect(validateReport(leap, { allowedUrls: new Set([SAME_HOST_A]) }).ok).toBe(true);

    const badId = baseReport();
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
    const report = baseReport();
    report.cards = [];
    report.sources = [];
    report.summary = "今天 AI 领域没有值得看的";
    report.meta.personalized = false;
    const result = validateReport(report, { allowedUrls: new Set() });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report.cards).toEqual([]);
    expect(result.report.sources).toEqual([]);
  });

  it("AC-9: 没有 highlight 时通过,缺 value 或 label 时报错", () => {
    const without = validateReport(baseReport(), { allowedUrls: new Set([SAME_HOST_A]) });
    expect(without.ok).toBe(true);

    const missingValue = baseReport();
    const valueCard = missingValue.cards[0] as unknown as { highlight: Record<string, unknown> };
    valueCard.highlight = { label: "首日涨幅" };
    expect(errorsOf(missingValue)).toContain("cards[0].highlight.value 缺失");

    const missingLabel = baseReport();
    const labelCard = missingLabel.cards[0] as unknown as { highlight: Record<string, unknown> };
    labelCard.highlight = { value: "+17.1%" };
    expect(errorsOf(missingLabel)).toContain("cards[0].highlight.label 缺失");
  });
});
