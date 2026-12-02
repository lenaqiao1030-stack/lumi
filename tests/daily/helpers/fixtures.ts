/** 与 M1-02 spec 3.1 一致,测试阶段尚未有实现文件时的本地类型。 */
export const DEFAULT_USER_ID = "me";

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

function bodyWithSources(chars: number, sourceIds: readonly string[] = ["s1"]): string {
  const refs = sourceIds.map((id) => `[${id}]`).join("");
  return "字".repeat(chars) + refs;
}

function v2Card(input: {
  id: string;
  tier: "lead" | "brief";
  title: string;
  body?: string;
  attribution?: "confirmed" | "reported" | "unverified";
  boundary?: string;
  forYou?: string;
  suggestedTasks?: Array<{ kind: string; label: string }>;
  sourceIds?: readonly string[];
}): Record<string, unknown> {
  const refs = input.sourceIds ?? ["s1"];
  const minChars = input.tier === "lead" ? 150 : 40;
  const card: Record<string, unknown> = {
    id: input.id,
    tier: input.tier,
    title: input.title,
    body: input.body ?? bodyWithSources(minChars, refs),
    attribution: input.attribution ?? "confirmed",
  };
  if (input.boundary !== undefined) card.boundary = input.boundary;
  if (input.forYou !== undefined) card.forYou = input.forYou;
  if (input.suggestedTasks !== undefined) card.suggestedTasks = input.suggestedTasks;
  return card;
}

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

/** 模型应输出的最小合规 JSON(仅 summary/cards/sources,v2 卡片结构)。 */
export function validWriterJson(): string {
  return JSON.stringify({
    summary: "今天有重大模型发布",
    cards: [
      v2Card({
        id: "c1",
        tier: "lead",
        title: "模型发布了新版本",
      }),
    ],
    sources: [{ id: "s1", url: MATERIAL_URL, title: "新闻报道" }],
  });
}

/** title 超出字数上限,用于触发校验失败。 */
export function invalidTitleWriterJson(): string {
  return JSON.stringify({
    summary: "今天有重大模型发布",
    cards: [
      v2Card({
        id: "c1",
        tier: "lead",
        title: "字".repeat(31),
      }),
    ],
    sources: [{ id: "s1", url: MATERIAL_URL, title: "新闻报道" }],
  });
}

/** c1 合规,c2 不合规,用于降级保留单卡。 */
export function mixedValidityWriterJson(): string {
  return JSON.stringify({
    summary: "今天两件大事",
    cards: [
      v2Card({
        id: "c1",
        tier: "lead",
        title: "模型发布了新版本",
      }),
      v2Card({
        id: "c2",
        tier: "brief",
        title: "字".repeat(31),
      }),
    ],
    sources: [{ id: "s1", url: MATERIAL_URL, title: "新闻报道" }],
  });
}

/** 引用材料列表之外的网址。 */
export function offMaterialUrlWriterJson(): string {
  return JSON.stringify({
    summary: "今天有重大模型发布",
    cards: [
      v2Card({
        id: "c1",
        tier: "lead",
        title: "模型发布了新版本",
      }),
    ],
    sources: [{ id: "s1", url: "https://evil.example/not-in-materials", title: "假来源" }],
  });
}

export function allInvalidCardsWriterJson(): string {
  return JSON.stringify({
    summary: "今天两件大事",
    cards: [
      v2Card({
        id: "c1",
        tier: "lead",
        title: "字".repeat(31),
      }),
      v2Card({
        id: "c2",
        tier: "brief",
        title: "字".repeat(31),
      }),
    ],
    sources: [{ id: "s1", url: MATERIAL_URL, title: "新闻报道" }],
  });
}