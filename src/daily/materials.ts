export interface Material {
  url: string;
  title: string;
  snippet?: string;
  text?: string;
  publishedAt?: string;
}

/** 整理后的材料。snippet 与 text 始终存在,没有则为空字符串。 */
export interface PreparedMaterial {
  url: string;
  title: string;
  snippet: string;
  text: string;
  publishedAt?: string;
}

const MAX_ITEMS = 20;
const TITLE_CHARS = 200;
const SNIPPET_CHARS = 500;
const TEXT_CHARS = 3000;
const TRUNCATION_MARK = "…(已截断)";

/** 与 M1-01 allowedUrls 相同:去掉 # 片段与末尾 /。 */
function normalizeUrl(url: string): string {
  const hash = url.indexOf("#");
  const withoutHash = hash === -1 ? url : url.slice(0, hash);
  return withoutHash.endsWith("/") ? withoutHash.slice(0, -1) : withoutHash;
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value.length > 0;
}

function truncate(value: string, maxChars: number): string {
  const chars = [...value];
  if (chars.length <= maxChars) return value;
  return `${chars.slice(0, maxChars).join("")}${TRUNCATION_MARK}`;
}

function preferTitle(current: string, incoming: string, url: string): string {
  if (current.length > 0 && current !== url) return current;
  if (incoming.length > 0) return incoming;
  return current.length > 0 ? current : url;
}

function preferText(current: string, incoming: string | undefined): string {
  if (current.length > 0) return current;
  if (nonEmpty(incoming)) return incoming;
  return "";
}

function preferOptional(current: string | undefined, incoming: string | undefined): string | undefined {
  if (nonEmpty(current)) return current;
  if (nonEmpty(incoming)) return incoming;
  return undefined;
}

function materialFrom(
  url: string,
  title: string,
  snippet: string,
  text: string,
  publishedAt: string | undefined,
): PreparedMaterial {
  const next: PreparedMaterial = { url, title, snippet, text };
  if (nonEmpty(publishedAt)) next.publishedAt = publishedAt;
  return next;
}

function truncateMaterial(material: PreparedMaterial): PreparedMaterial {
  return materialFrom(
    material.url,
    truncate(material.title, TITLE_CHARS),
    truncate(material.snippet, SNIPPET_CHARS),
    truncate(material.text, TEXT_CHARS),
    material.publishedAt,
  );
}

export function prepareMaterials(materials: readonly Material[]): PreparedMaterial[] {
  const order: string[] = [];
  const byUrl = new Map<string, PreparedMaterial>();

  for (const material of materials) {
    const url = normalizeUrl(material.url);
    const existing = byUrl.get(url);
    if (existing === undefined) {
      order.push(url);
      byUrl.set(
        url,
        materialFrom(
          url,
          nonEmpty(material.title) ? material.title : url,
          nonEmpty(material.snippet) ? material.snippet : "",
          nonEmpty(material.text) ? material.text : "",
          material.publishedAt,
        ),
      );
      continue;
    }
    byUrl.set(
      url,
      materialFrom(
        url,
        preferTitle(existing.title, material.title, url),
        preferText(existing.snippet, material.snippet),
        preferText(existing.text, material.text),
        preferOptional(existing.publishedAt, material.publishedAt),
      ),
    );
  }

  const merged: PreparedMaterial[] = [];
  for (const url of order) {
    const item = byUrl.get(url);
    if (item !== undefined) merged.push(item);
  }

  const withText: PreparedMaterial[] = [];
  const withoutText: PreparedMaterial[] = [];
  for (const item of merged) {
    if (nonEmpty(item.text)) withText.push(item);
    else withoutText.push(item);
  }

  return [...withText, ...withoutText].slice(0, MAX_ITEMS).map(truncateMaterial);
}
