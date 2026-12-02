import type { ZodError } from "zod";
import { bodyWithoutSourceMarkers, sourceIdsInBody } from "./citations.js";
import { countChars, leadingByCount } from "./count.js";
import { reportInputSchema, type Card, type Report, type ReportInput, type Source } from "./report.js";

const CHAR_LIMIT = {
  title: 30,
  boundary: 60,
  forYou: 80,
  label: 20,
  summary: 60,
} as const;

const BODY_LIMIT = {
  lead: { min: 150, max: 350, label: "头条" },
  brief: { min: 40, max: 120, label: "短讯" },
} as const;

const MAX_SOURCES_PER_CARD = 4;
const BODY_PREFIX_UNITS = 6;
const FOR_YOU_PREFIX_UNITS = 4;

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
  if (path.endsWith("sources")) return "个";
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
      if (path === "version" && value !== undefined) return ["version 应为 2"];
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

function openingErrors(cards: ReportInput["cards"]): string[] {
  const errors: string[] = [];
  for (let left = 0; left < cards.length; left += 1) {
    for (let right = left + 1; right < cards.length; right += 1) {
      const earlier = cards[left];
      const later = cards[right];
      if (earlier === undefined || later === undefined) continue;
      const earlierBody = leadingByCount(earlier.body, BODY_PREFIX_UNITS);
      const laterBody = leadingByCount(later.body, BODY_PREFIX_UNITS);
      if (
        countChars(earlierBody) >= BODY_PREFIX_UNITS &&
        earlierBody === laterBody
      ) {
        errors.push(`cards[${right}].body 与 cards[${left}].body 开头相同「${earlierBody}」`);
      }
      if (earlier.forYou === undefined || later.forYou === undefined) continue;
      const earlierForYou = leadingByCount(earlier.forYou, FOR_YOU_PREFIX_UNITS);
      const laterForYou = leadingByCount(later.forYou, FOR_YOU_PREFIX_UNITS);
      if (countChars(earlierForYou) >= FOR_YOU_PREFIX_UNITS && earlierForYou === laterForYou) {
        errors.push(`cards[${right}].forYou 与 cards[${left}].forYou 开头相同「${earlierForYou}」`);
      }
    }
  }
  return errors;
}

function leadErrors(report: ReportInput): string[] {
  const errors: string[] = [];
  const leadCount = report.cards.filter((card) => card.tier === "lead").length;
  if (leadCount > 1) errors.push(`cards 有 ${leadCount} 张头条,上限 1`);
  const first = report.cards[0];
  if (leadCount > 0 && first !== undefined && first.tier !== "lead") {
    errors.push(`cards[0] 必须是 tier lead 的头条,实际是 ${first.tier}`);
  }
  if (report.status === "complete" && report.cards.length > 0 && leadCount !== 1) {
    errors.push("status 为 complete 且 cards 非空时必须恰好 1 张头条");
  }
  return errors;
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
    const ids = sourceIdsInBody(card.body);
    if (ids.length === 0) errors.push(`cards[${cardIndex}].body 未引用任何来源`);
    if (ids.length > MAX_SOURCES_PER_CARD) {
      errors.push(`cards[${cardIndex}].body 引用了 ${ids.length} 个来源,上限 ${MAX_SOURCES_PER_CARD}`);
    }
    for (const id of ids) {
      referenced.add(id);
      if (!sourcesById.has(id)) errors.push(`cards[${cardIndex}].body 引用的 ${id} 不在 sources 里`);
    }
    if (card.attribution !== "confirmed" && card.boundary === undefined) {
      errors.push(`cards[${cardIndex}] 的 attribution 为 ${card.attribution},缺少 boundary`);
    }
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
    const plainCount = countChars(bodyWithoutSourceMarkers(card.body));
    const limit = BODY_LIMIT[card.tier];
    if (plainCount < limit.min) {
      errors.push(`cards[${cardIndex}].body 去掉来源标记后 ${plainCount} 字,${limit.label}下限 ${limit.min}`);
    }
    if (plainCount > limit.max) {
      errors.push(`cards[${cardIndex}].body 去掉来源标记后 ${plainCount} 字,${limit.label}上限 ${limit.max}`);
    }
    if (card.boundary !== undefined) {
      checkCount(`cards[${cardIndex}].boundary`, card.boundary, CHAR_LIMIT.boundary, errors);
    }
    if (card.forYou !== undefined) {
      checkCount(`cards[${cardIndex}].forYou`, card.forYou, CHAR_LIMIT.forYou, errors);
    }
    if (card.suggestedTasks !== undefined) {
      const seenKind = new Map<string, number>();
      card.suggestedTasks.forEach((task, taskIndex) => {
        checkCount(
          `cards[${cardIndex}].suggestedTasks[${taskIndex}].label`,
          task.label,
          CHAR_LIMIT.label,
          errors,
          1,
        );
        const previous = seenKind.get(task.kind);
        if (previous === undefined) {
          seenKind.set(task.kind, taskIndex);
          return;
        }
        errors.push(
          `cards[${cardIndex}].suggestedTasks[${taskIndex}].kind 与 suggestedTasks[${previous}].kind 重复,都是 ${task.kind}`,
        );
      });
    }
  });
  errors.push(...openingErrors(report.cards));
  errors.push(...leadErrors(report));

  const expectedId = `${report.date}-${report.domain}`;
  if (report.id !== expectedId) errors.push(`id 应为 ${expectedId},实际是 ${report.id}`);
  return errors;
}

function withConfidence(report: ReportInput): Report {
  const sourcesById = new Map(report.sources.map((source) => [source.id, source]));
  return {
    id: report.id,
    version: 2,
    date: report.date,
    domain: report.domain,
    status: report.status,
    summary: report.summary,
    cards: report.cards.map((card) => {
      const next: Card = {
        id: card.id,
        tier: card.tier,
        title: card.title,
        body: card.body,
        attribution: card.attribution,
        confidence: confidenceFor(sourceIdsInBody(card.body), sourcesById),
      };
      if (card.boundary !== undefined) next.boundary = card.boundary;
      if (card.forYou !== undefined) next.forYou = card.forYou;
      if (card.suggestedTasks !== undefined) next.suggestedTasks = card.suggestedTasks;
      return next;
    }),
    sources: report.sources,
    meta: report.meta,
  };
}

export function validateReport(input: unknown, ctx: ValidateContext): ValidationResult {
  const parsed = reportInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: formatIssues(parsed.error.issues, input) };
  const errors = semanticErrors(parsed.data, ctx);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, report: withConfidence(parsed.data) };
}
