import type { ZodError } from "zod";
import { countChars } from "./count.js";
import { reportInputSchema, type Card, type Report, type ReportInput, type Source } from "./report.js";

const CHAR_LIMIT = {
  title: 20,
  highlightValue: 8,
  highlightLabel: 12,
  highlightCompareTo: 16,
  keyPoint: 25,
  relevance: 30,
  summary: 40,
} as const;

export interface ValidateContext {
  allowedUrls: ReadonlySet<string>;
}

export type ValidationResult = { ok: true; report: Report } | { ok: false; errors: string[] };

type Issue = ZodError["issues"][number];

function formatPath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const segment of path) {
    if (typeof segment === "number") {
      out += `[${segment}]`;
    } else {
      const key = String(segment);
      out += out.length === 0 ? key : `.${key}`;
    }
  }
  return out;
}

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let current = input;
  for (const segment of path) {
    if (typeof current !== "object" || current === null) return undefined;
    if (typeof segment === "number") {
      if (!Array.isArray(current)) return undefined;
      current = current[segment];
      continue;
    }
    current = (current as Record<string, unknown>)[String(segment)];
  }
  return current;
}

function arrayUnit(path: string): string {
  if (path === "cards" || path.endsWith(".cards")) return "张";
  if (path.endsWith("keyPoints")) return "条";
  if (path.endsWith("sourceIds") || path.endsWith("sources")) return "个";
  return "项";
}

function lengthOf(value: unknown): number | undefined {
  if (typeof value === "string") return value.length;
  if (Array.isArray(value)) return value.length;
  return undefined;
}

function formatIssue(issue: Issue, input: unknown): string[] {
  const path = formatPath(issue.path);
  const value = valueAt(input, issue.path);
  const located = (message: string): string => (path.length === 0 ? message : `${path} ${message}`);

  switch (issue.code) {
    case "unrecognized_keys":
      return issue.keys.map((key) => {
        const field = path.length === 0 ? key : `${path}.${key}`;
        return `${field} 是未定义字段`;
      });
    case "invalid_type": {
      if (path.length === 0 && issue.expected === "object") return ["输入必须是对象"];
      if (value === undefined) return [`${path} 缺失`];
      if (issue.expected === "int") return [located("必须是非负整数")];
      return [located("类型错误")];
    }
    case "invalid_value":
      return [value === undefined ? `${path} 缺失` : located("取值无效")];
    case "too_big":
    case "too_small": {
      const actual = lengthOf(value);
      const bound = issue.code === "too_big" ? issue.maximum : issue.minimum;
      const relation = issue.code === "too_big" ? "上限" : "下限";
      if (issue.origin === "array") {
        const size = actual ?? Number(bound);
        return [`${path} 有 ${size} ${arrayUnit(path)},${relation} ${bound}`];
      }
      if (issue.origin === "string" && actual !== undefined) {
        return [`${path} 有 ${actual} 个字符,${relation} ${bound}`];
      }
      if (issue.origin === "number" || issue.origin === "int") return [located("必须是非负整数")];
      return [located("不符合结构要求")];
    }
    case "invalid_format":
      return [located(path === "date" || path.endsWith(".date") ? "必须是合法的 YYYY-MM-DD" : "格式错误")];
    case "custom":
      return [located(issue.message)];
    default:
      return [located("不符合结构要求")];
  }
}

function formatIssues(issues: readonly Issue[], input: unknown): string[] {
  return issues.flatMap((issue) => formatIssue(issue, input));
}

function normalizeUrl(url: string): string {
  const hash = url.indexOf("#");
  const withoutHash = hash === -1 ? url : url.slice(0, hash);
  return withoutHash.endsWith("/") ? withoutHash.slice(0, -1) : withoutHash;
}

function hostnameKey(url: string): string {
  const host = new URL(url).hostname;
  return host.startsWith("www.") ? host.slice(4) : host;
}

function duplicateIdErrors(kind: "cards" | "sources", ids: readonly string[]): string[] {
  const firstIndex = new Map<string, number>();
  const errors: string[] = [];
  ids.forEach((id, index) => {
    const previous = firstIndex.get(id);
    if (previous === undefined) {
      firstIndex.set(id, index);
      return;
    }
    errors.push(`${kind}[${index}].id 与 ${kind}[${previous}].id 重复,都是 ${id}`);
  });
  return errors;
}

function duplicateListErrors(path: string, ids: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts]
    .filter(([, count]) => count > 1)
    .map(([id]) => `${path} 含重复的 ${id}`);
}

function checkCount(
  path: string,
  text: string,
  max: number,
  errors: string[],
  min?: number,
): void {
  const count = countChars(text);
  if (min !== undefined && count < min) errors.push(`${path} 有 ${count} 字,下限 ${min}`);
  if (count > max) errors.push(`${path} 有 ${count} 字,上限 ${max}`);
}

function confidenceFor(sourceIds: readonly string[], sourcesById: ReadonlyMap<string, Source>): Card["confidence"] {
  const hosts = new Set<string>();
  for (const id of sourceIds) {
    const source = sourcesById.get(id);
    if (source !== undefined) hosts.add(hostnameKey(source.url));
  }
  return hosts.size >= 2 ? "multi_source" : "single_source";
}

function semanticErrors(report: ReportInput, ctx: ValidateContext): string[] {
  const errors: string[] = [];
  const sourcesById = new Map<string, Source>();
  for (const source of report.sources) {
    if (!sourcesById.has(source.id)) sourcesById.set(source.id, source);
  }

  errors.push(...duplicateIdErrors("cards", report.cards.map((card) => card.id)));
  errors.push(...duplicateIdErrors("sources", report.sources.map((source) => source.id)));

  const referenced = new Set<string>();
  report.cards.forEach((card, cardIndex) => {
    const sourcePath = `cards[${cardIndex}].sourceIds`;
    errors.push(...duplicateListErrors(sourcePath, card.sourceIds));
    for (const id of new Set(card.sourceIds)) {
      referenced.add(id);
      if (!sourcesById.has(id)) errors.push(`${sourcePath} 引用的 ${id} 不在 sources 里`);
    }
    const cardSources = new Set(card.sourceIds);
    card.keyPoints.forEach((point, pointIndex) => {
      const pointPath = `cards[${cardIndex}].keyPoints[${pointIndex}]`;
      errors.push(...duplicateListErrors(`${pointPath}.sourceIds`, point.sourceIds));
      for (const id of new Set(point.sourceIds)) {
        referenced.add(id);
        if (!sourcesById.has(id)) errors.push(`${pointPath} 引用的 ${id} 不在 sources 里`);
        if (!cardSources.has(id)) errors.push(`${pointPath} 引用的 ${id} 不在该卡片的 sourceIds 里`);
      }
    });
  });

  report.sources.forEach((source, index) => {
    if (!referenced.has(source.id)) errors.push(`sources[${index}] 未被任何卡片引用`);
  });

  const allowed = new Set([...ctx.allowedUrls].map(normalizeUrl));
  report.sources.forEach((source, index) => {
    if (!allowed.has(normalizeUrl(source.url))) {
      errors.push(`sources[${index}].url 不是本次搜到或读到的网址`);
    }
  });

  checkCount("summary", report.summary, CHAR_LIMIT.summary, errors, 1);
  report.cards.forEach((card, cardIndex) => {
    checkCount(`cards[${cardIndex}].title`, card.title, CHAR_LIMIT.title, errors, 1);
    if (card.highlight !== undefined) {
      checkCount(
        `cards[${cardIndex}].highlight.value`,
        card.highlight.value,
        CHAR_LIMIT.highlightValue,
        errors,
      );
      checkCount(
        `cards[${cardIndex}].highlight.label`,
        card.highlight.label,
        CHAR_LIMIT.highlightLabel,
        errors,
      );
      if (card.highlight.compareTo !== undefined) {
        checkCount(
          `cards[${cardIndex}].highlight.compareTo`,
          card.highlight.compareTo,
          CHAR_LIMIT.highlightCompareTo,
          errors,
        );
      }
    }
    checkCount(`cards[${cardIndex}].relevance`, card.relevance, CHAR_LIMIT.relevance, errors, 1);
    card.keyPoints.forEach((point, pointIndex) => {
      checkCount(
        `cards[${cardIndex}].keyPoints[${pointIndex}].text`,
        point.text,
        CHAR_LIMIT.keyPoint,
        errors,
        1,
      );
    });
  });

  const expectedId = `${report.date}-${report.domain}`;
  if (report.id !== expectedId) errors.push(`id 应为 ${expectedId},实际是 ${report.id}`);
  return errors;
}

function withConfidence(report: ReportInput): Report {
  const sourcesById = new Map(report.sources.map((source) => [source.id, source]));
  return {
    ...report,
    cards: report.cards.map((card) => {
      const next: Card = {
        id: card.id,
        title: card.title,
        keyPoints: card.keyPoints,
        relevance: card.relevance,
        sourceIds: card.sourceIds,
        confidence: confidenceFor(card.sourceIds, sourcesById),
      };
      if (card.highlight !== undefined) next.highlight = card.highlight;
      return next;
    }),
  };
}

export function validateReport(input: unknown, ctx: ValidateContext): ValidationResult {
  const parsed = reportInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: formatIssues(parsed.error.issues, input) };
  const errors = semanticErrors(parsed.data, ctx);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, report: withConfidence(parsed.data) };
}
