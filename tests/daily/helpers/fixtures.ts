/** 与 M1-02 spec 3.1 一致,测试阶段尚未有实现文件时的本地类型。 */
export interface Material {
  url: string;
  title: string;
  snippet?: string;
  text?: string;
  publishedAt?: string;
}

export const REPORT_DATE = "2026-12-02";

export const MATERIAL_URL = "https://news.example.com/a";
export const MATERIAL_URL_SLASH = `${MATERIAL_URL}/`;
export const MATERIAL_URL_HASH = `${MATERIAL_URL}#section`;

export const OTHER_MATERIAL_URL = "https://news.example.com/b";

export const baseStats = {
  searches: 2,
  fetches: 3,
  inputTokens: 100,
  outputTokens: 40,
  durationMs: 999,
} as const;

export function sampleMaterials(): Material[] {
  return [
    {
      url: MATERIAL_URL,
      title: "甲报道",
      snippet: "摘要甲",
      text: "正文甲",
      publishedAt: "2026-12-01",
    },
  ];
}

export function multiMaterials(): Material[] {
  return [
    {
      url: MATERIAL_URL,
      title: "甲报道",
      text: "正文甲",
    },
    {
      url: OTHER_MATERIAL_URL,
      title: "乙报道",
      snippet: "摘要乙",
    },
  ];
}

/** 模型应输出的最小合规 JSON(仅 summary/cards/sources)。 */
export function validWriterJson(): string {
  return JSON.stringify({
    summary: "今天有重大模型发布",
    cards: [
      {
        id: "c1",
        title: "模型发布了新版本",
        keyPoints: [{ text: "新版本今日上线", sourceIds: ["s1"] }],
        relevance: "值得关注",
        sourceIds: ["s1"],
      },
    ],
    sources: [{ id: "s1", url: MATERIAL_URL, title: "新闻报道" }],
  });
}

/** title 超出字数上限,用于触发校验失败。 */
export function invalidTitleWriterJson(): string {
  return JSON.stringify({
    summary: "今天有重大模型发布",
    cards: [
      {
        id: "c1",
        title: "字".repeat(21),
        keyPoints: [{ text: "新版本今日上线", sourceIds: ["s1"] }],
        relevance: "值得关注",
        sourceIds: ["s1"],
      },
    ],
    sources: [{ id: "s1", url: MATERIAL_URL, title: "新闻报道" }],
  });
}

/** c1 合规,c2 不合规,用于降级保留单卡。 */
export function mixedValidityWriterJson(): string {
  return JSON.stringify({
    summary: "今天两件大事",
    cards: [
      {
        id: "c1",
        title: "模型发布了新版本",
        keyPoints: [{ text: "新版本今日上线", sourceIds: ["s1"] }],
        relevance: "值得关注",
        sourceIds: ["s1"],
      },
      {
        id: "c2",
        title: "字".repeat(21),
        keyPoints: [{ text: "另一要点", sourceIds: ["s1"] }],
        relevance: "也值得看",
        sourceIds: ["s1"],
      },
    ],
    sources: [{ id: "s1", url: MATERIAL_URL, title: "新闻报道" }],
  });
}

/** 引用材料列表之外的网址。 */
export function offMaterialUrlWriterJson(): string {
  return JSON.stringify({
    summary: "今天有重大模型发布",
    cards: [
      {
        id: "c1",
        title: "模型发布了新版本",
        keyPoints: [{ text: "新版本今日上线", sourceIds: ["s1"] }],
        relevance: "值得关注",
        sourceIds: ["s1"],
      },
    ],
    sources: [{ id: "s1", url: "https://evil.example/not-in-materials", title: "假来源" }],
  });
}

export function allInvalidCardsWriterJson(): string {
  return JSON.stringify({
    summary: "今天两件大事",
    cards: [
      {
        id: "c1",
        title: "字".repeat(21),
        keyPoints: [{ text: "要点", sourceIds: ["s1"] }],
        relevance: "关注",
        sourceIds: ["s1"],
      },
      {
        id: "c2",
        title: "字".repeat(21),
        keyPoints: [{ text: "另一要点", sourceIds: ["s1"] }],
        relevance: "也关注",
        sourceIds: ["s1"],
      },
    ],
    sources: [{ id: "s1", url: MATERIAL_URL, title: "新闻报道" }],
  });
}