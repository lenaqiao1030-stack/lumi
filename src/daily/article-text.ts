/**
 * 从网页里取正文开头的一段：跳过导航、页眉页脚和脚本，只留像段落的行。
 * 逐个标签往前走，不回头，恶意网页也不会拖慢。
 */

const RAW = new Set(["script", "style", "noscript", "template", "svg", "iframe", "textarea"]);
const SKIP = new Set(["nav", "header", "footer", "aside", "button", "select", "dialog"]);
const INLINE = new Set(["a", "b", "i", "em", "strong", "code", "sup", "sub", "mark", "u", "s", "small", "span", "font", "time", "abbr"]);
const TAG = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)/;
const ENTITY = /&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi;
const NAMED: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·", yen: "¥", euro: "€", pound: "£",
};
const CJK = /[\u3400-\u9fff]/g;
/** 短于这个长度的行多半是菜单、按钮和标签；一个汉字按 3 个字母算 */
const PARAGRAPH_WEIGHT = 45;
const MIN_ARTICLE = 120;

function decode(text: string): string {
  return text.replace(ENTITY, (whole, name: string) => {
    if (!name.startsWith("#")) return NAMED[name.toLowerCase()] ?? whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : " ";
  });
}

function weight(line: string): number {
  return line.length + 2 * (line.match(CJK)?.length ?? 0);
}

function visibleText(html: string): string {
  const out: string[] = [];
  let at = 0;
  let skipping: { name: string; depth: number } | null = null;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    const end = open === -1 ? html.length : open;
    if (skipping === null && end > at) out.push(html.slice(at, end));
    if (open === -1) break;
    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open + 4);
      if (close === -1) break;
      at = close + 3;
      continue;
    }
    const tag = TAG.exec(html.slice(open, open + 40));
    const close = html.indexOf(">", open);
    if (tag === null || close === -1) {
      if (skipping === null) out.push("<");
      at = open + 1;
      if (close === -1) break;
      continue;
    }
    at = close + 1;
    const closing = tag[1] === "/";
    const name = (tag[2] ?? "").toLowerCase();
    if (name === "svg" && html[close - 1] === "/") continue;
    if (!closing && RAW.has(name)) {
      const finish = new RegExp(`</${name}`, "gi");
      finish.lastIndex = at;
      const found = finish.exec(html);
      if (found === null) break;
      at = found.index;
      continue;
    }
    if (skipping !== null) {
      if (name === skipping.name) skipping.depth += closing ? -1 : 1;
      if (skipping.depth === 0) skipping = null;
      continue;
    }
    if (!closing && SKIP.has(name)) {
      skipping = { name, depth: 1 };
      out.push("\n");
      continue;
    }
    if (!INLINE.has(name)) out.push("\n");
  }
  return out.join("");
}

function paragraphs(text: string): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of decode(text).split("\n")) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (weight(line) < PARAGRAPH_WEIGHT || seen.has(line)) continue;
    seen.add(line);
    kept.push(line);
  }
  return kept;
}

/** 取不出像样的正文时返回空，由调用方改用搜索摘要 */
export function articleText(html: string, maxChars: number): string {
  // 源码里的换行只是排版；块级标签才分段
  const text = paragraphs(visibleText(html.replace(/[\r\n\t]+/g, " "))).join("\n");
  if (weight(text) < MIN_ARTICLE) return "";
  return Array.from(text).slice(0, maxChars).join("");
}
