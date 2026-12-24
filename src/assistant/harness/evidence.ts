import { createHash } from "node:crypto";
import { z } from "zod";
import type { ResearchPage } from "./context.js";

const MAX_EVIDENCE_AGE_MS = 24 * 60 * 60_000;
const MAX_PAGE_CHARS = 3000;
const DUPLICATE_PAGE_TEXT = "（正文与已读来源重复，未再次带回。）";
const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "ref_src",
]);

const evidenceScopeSchema = z.strictObject({
  userId: z.string().min(1).max(200),
  targetId: z.string().min(1).max(200),
  workflowId: z.string().min(1).max(200),
});

const evidenceReusePolicySchema = z.strictObject({
  scope: evidenceScopeSchema,
  mode: z.enum(["reuse_if_fresh", "refresh"]),
  maxAgeMs: z.number().int().min(1).max(MAX_EVIDENCE_AGE_MS),
  minimumSources: z.number().int().min(1).max(16),
});

const researchPageSchema = z.strictObject({
  id: z.string().regex(/^s[1-9]\d*$/),
  title: z.string().min(1).max(500),
  url: z.string().min(1).max(4000),
  text: z.string().min(1).max(MAX_PAGE_CHARS),
  published: z.string().max(10).nullable().optional(),
  date: z.string().max(10).optional(),
});

const evidenceEntrySchema = z.strictObject({
  scope: evidenceScopeSchema,
  queryDigest: z.string().length(64),
  capturedAtMs: z.number().int().nonnegative(),
  validForMs: z.number().int().min(1).max(MAX_EVIDENCE_AGE_MS),
  pages: z.array(researchPageSchema).min(1).max(16),
});

export type EvidenceScope = z.infer<typeof evidenceScopeSchema>;
export type EvidenceReusePolicy = z.infer<typeof evidenceReusePolicySchema>;
export type EvidenceEntry = z.infer<typeof evidenceEntrySchema>;

/**
 * 存储只接收已核验的公开证据。实现可以落内存或数据库，但不能把查询正文放进键或日志。
 * get 返回 unknown，让读取端对脏数据重新做 zod 校验。
 */
export interface EvidenceStore {
  get(scope: EvidenceScope): unknown | Promise<unknown>;
  put(entry: EvidenceEntry): void | Promise<void>;
}

function scopeKey(scope: EvidenceScope): string {
  return JSON.stringify([scope.userId, scope.targetId, scope.workflowId]);
}

export class InMemoryEvidenceStore implements EvidenceStore {
  private readonly entries = new Map<string, EvidenceEntry>();

  constructor(private readonly maxEntries = 1_000) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new Error("证据缓存容量必须是正整数");
    }
  }

  get(scope: EvidenceScope): unknown {
    const key = scopeKey(scope);
    const found = this.entries.get(key);
    if (found !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, found);
    }
    return found === undefined ? null : structuredClone(found);
  }

  put(entry: EvidenceEntry): void {
    const key = scopeKey(entry.scope);
    this.entries.delete(key);
    this.entries.set(key, structuredClone(entry));
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

function normalizedQuery(query: string): string {
  return query.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("zh-CN");
}

function queryDigest(query: string): string {
  return createHash("sha256").update(normalizedQuery(query), "utf8").digest("hex");
}

function dropTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("utm_") || TRACKING_PARAMS.has(lower);
}

/** 只用于判重；ResearchPage 仍保留第一次真正抓取的原文链接。 */
export function canonicalEvidenceUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) {
      url.port = "";
    }
    const kept = [...url.searchParams.entries()]
      .filter(([name]) => !dropTrackingParam(name))
      .sort(([leftName, leftValue], [rightName, rightValue]) =>
        leftName.localeCompare(rightName) || leftValue.localeCompare(rightValue),
      );
    url.search = "";
    for (const [name, value] of kept) url.searchParams.append(name, value);
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
      url.pathname = url.pathname.replace(/\/+$/, "");
    }
    return url.toString();
  } catch {
    const withoutHash = raw.split("#", 1)[0] ?? raw;
    return withoutHash.length > 1 ? withoutHash.replace(/\/+$/, "") : withoutHash;
  }
}

function normalizedFragment(text: string): string {
  return text.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("zh-CN");
}

function fragments(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function clip(text: string): string {
  return Array.from(text).slice(0, MAX_PAGE_CHARS).join("");
}

/**
 * 保留来源边界与第一次原文 URL；同 URL 变体整页去重，不同 URL 仅移除完全相同片段。
 * 全文都重复的镜像页不算第二份独立证据。
 */
export function compactEvidencePages(input: readonly ResearchPage[]): ResearchPage[] {
  const seenUrls = new Set<string>();
  const seenFragments = new Set<string>();
  const compacted: ResearchPage[] = [];
  for (const page of input) {
    const urlKey = canonicalEvidenceUrl(page.url);
    if (seenUrls.has(urlKey)) continue;
    const unique: string[] = [];
    for (const fragment of fragments(page.text)) {
      const key = normalizedFragment(fragment);
      if (key.length === 0 || seenFragments.has(key)) continue;
      seenFragments.add(key);
      unique.push(fragment);
    }
    seenUrls.add(urlKey);
    compacted.push({
      id: `s${compacted.length + 1}`,
      title: page.title.trim().slice(0, 500) || page.url,
      url: page.url,
      text: unique.length === 0 ? DUPLICATE_PAGE_TEXT : clip(unique.join("\n\n")),
      ...(page.published === undefined ? {} : { published: page.published }),
      ...(page.date === undefined ? {} : { date: page.date }),
    });
  }
  return compacted;
}

export function substantiveEvidenceCount(pages: readonly ResearchPage[]): number {
  return pages.filter((page) => page.text !== DUPLICATE_PAGE_TEXT).length;
}

function sameScope(left: EvidenceScope, right: EvidenceScope): boolean {
  return (
    left.userId === right.userId &&
    left.targetId === right.targetId &&
    left.workflowId === right.workflowId
  );
}

export async function loadVerifiedEvidence(input: {
  store: EvidenceStore;
  policy: EvidenceReusePolicy;
  query: string;
  now: Date;
}): Promise<ResearchPage[] | null> {
  const parsedPolicy = evidenceReusePolicySchema.safeParse(input.policy);
  if (!parsedPolicy.success || parsedPolicy.data.mode === "refresh") return null;
  const nowMs = input.now.getTime();
  if (!Number.isFinite(nowMs)) return null;
  try {
    const raw = await input.store.get(parsedPolicy.data.scope);
    const parsed = evidenceEntrySchema.safeParse(raw);
    if (!parsed.success) return null;
    const entry = parsed.data;
    if (!sameScope(entry.scope, parsedPolicy.data.scope)) return null;
    if (entry.queryDigest !== queryDigest(input.query)) return null;
    const age = nowMs - entry.capturedAtMs;
    if (age < 0 || age > Math.min(entry.validForMs, parsedPolicy.data.maxAgeMs)) return null;
    const pages = compactEvidencePages(entry.pages);
    return pages.length >= parsedPolicy.data.minimumSources ? pages : null;
  } catch {
    return null;
  }
}

export async function saveVerifiedEvidence(input: {
  store: EvidenceStore;
  policy: EvidenceReusePolicy;
  query: string;
  now: Date;
  pages: readonly ResearchPage[];
  verifiedSourceIds: readonly string[];
}): Promise<boolean> {
  const parsedPolicy = evidenceReusePolicySchema.safeParse(input.policy);
  if (!parsedPolicy.success) return false;
  const capturedAtMs = input.now.getTime();
  if (!Number.isFinite(capturedAtMs) || capturedAtMs < 0) return false;
  const verified = new Set(input.verifiedSourceIds);
  const pages = compactEvidencePages(input.pages.filter((page) => verified.has(page.id))).filter(
    (page) => substantiveEvidenceCount([page]) === 1,
  );
  if (pages.length === 0) return false;
  const entry = evidenceEntrySchema.safeParse({
    scope: parsedPolicy.data.scope,
    queryDigest: queryDigest(input.query),
    capturedAtMs,
    validForMs: parsedPolicy.data.maxAgeMs,
    pages,
  });
  if (!entry.success) return false;
  try {
    await input.store.put(entry.data);
    return true;
  } catch {
    return false;
  }
}
