export interface DraftSource {
  id: string;
  url: string;
  title: string;
  publisher?: string;
}

export interface DraftCardV2 {
  id: string;
  tier: "lead" | "brief";
  title: string;
  body: string;
  attribution: "confirmed" | "reported" | "unverified";
  boundary?: string;
  forYou?: string;
  next?: string;
  confidence?: "single_source" | "multi_source";
}

export interface DraftReportV2 {
  version: 2;
  id: string;
  date: string;
  domain: "ai";
  status: "complete" | "degraded" | "failed";
  summary: string;
  cards: DraftCardV2[];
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

export const SAME_HOST_A = "https://news.example.com/a";
export const SAME_HOST_B = "https://news.example.com/b";
export const WWW = "https://www.a.com/1";
export const APEX = "https://a.com/2";
export const OTHER = "https://b.com/y";

export function stats(overrides: Record<string, number> = {}) {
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

/** 正文去掉 [sN] 来源标记后的计数字符串。 */
export function bodyText(charCount: number, sourceIds: readonly string[] = ["s1"]): string {
  const refs = sourceIds.map((id) => `[${id}]`).join("");
  return "字".repeat(charCount) + refs;
}

export function leadCard(overrides: Partial<DraftCardV2> = {}): DraftCardV2 {
  return {
    id: "c1",
    tier: "lead",
    title: "模型发布了新版本",
    body: bodyText(150, ["s1"]),
    attribution: "confirmed",
    ...overrides,
  };
}

export function briefCard(id: string, overrides: Partial<DraftCardV2> = {}): DraftCardV2 {
  return {
    id,
    tier: "brief",
    title: "开源协议有更新",
    body: bodyText(40, ["s3"]),
    attribution: "confirmed",
    ...overrides,
  };
}

export function baseReportV2(): DraftReportV2 {
  return {
    version: 2,
    id: "2026-12-02-ai",
    date: "2026-12-02",
    domain: "ai",
    status: "complete",
    summary: "今天没有别的大事",
    cards: [leadCard()],
    sources: [{ id: "s1", url: SAME_HOST_A, title: "甲报道", publisher: "甲" }],
    meta: { personalized: true, degradations: [], stats: stats() },
  };
}

export function fullReportV2(): DraftReportV2 {
  return {
    version: 2,
    id: "2026-12-02-ai",
    date: "2026-12-02",
    domain: "ai",
    status: "complete",
    summary: "今天有三件值得看的事",
    cards: [
      leadCard({
        body: bodyText(200, ["s1", "s2"]),
        confidence: "multi_source",
      }),
      briefCard("c2", { body: bodyText(50, ["s3"]) }),
      briefCard("c3", {
        title: "两家公司同时发布",
        body: bodyText(45, ["s4", "s5"]),
        confidence: "single_source",
      }),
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

export const fullAllowed = new Set([SAME_HOST_A, SAME_HOST_B, WWW, APEX, OTHER]);