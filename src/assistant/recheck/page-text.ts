/** 把网页拆成一行一行的字，供前后比对。网页内容只当数据，不执行其中任何东西。 */

export interface PageLine {
  text: string;
  /** 推荐、广告、评论、导航、页脚这类地方。比对时放宽，但不直接丢掉 */
  noise: boolean;
}

const MAX_LINES = 4_000;
const TAG_SCAN = 2_000;
const LONG_LINE = 80;
/** 一段最多这么长：正则不会对着没有尽头的一行跑；交给模型的每句也只有这么长，改动不会落在看不到的后半截 */
const PIECE_CHARS = 300;
const PIECE_MIN = 200;
const SKIPPED = new Set(["script", "style", "noscript", "template", "svg", "iframe", "head"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const INLINE = new Set([
  "a", "abbr", "b", "bdi", "bdo", "big", "cite", "code", "data", "del", "dfn", "em", "font", "i", "img", "ins", "kbd", "label", "mark",
  "q", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "time", "tt", "u", "var", "wbr",
]);
const STRUCK = new Set(["del", "s", "strike"]);
const NOISE_TAGS = new Set(["nav", "footer"]);
const NOISE_NAMES = new Set([
  "related", "recommend", "recommended", "recommendation", "recommendations", "recommends", "ad", "ads", "advert", "adverts", "advertisement",
  "adsense", "sponsor", "sponsored", "comment", "comments", "trending", "popular", "hot", "ranking", "breadcrumb", "breadcrumbs", "nav",
  "navbar", "menu", "footer", "share", "social",
]);
const NOISE_HEADING =
  /^(?:相关(?:推荐|阅读|文章|新闻|内容|活动)|推荐阅读|为你推荐|猜你喜欢|热门(?:文章|推荐|新闻|活动)|大家都在看|精彩评论|最新评论|广告|related(?: (?:articles?|posts?|stories|events?|content|news))?|you (?:may|might) also like|recommended(?: for you)?|trending(?: now)?|more (?:stories|like this)|sponsored|advertisements?|comments?)\s*[:：]?$/i;
const ENTITIES: Record<string, string> = {
  nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", yen: "¥", euro: "€", pound: "£", copy: "©",
  ndash: "–", mdash: "—", middot: "·", bull: "•", hellip: "…", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", times: "×", rarr: "→",
};

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** 标签在哪里结束；引号里的 > 不算 */
function tagEnd(html: string, from: number): number {
  let quote = "";
  const stop = Math.min(html.length, from + TAG_SCAN);
  for (let at = from; at < stop; at += 1) {
    const char = html[at] ?? "";
    if (quote !== "") {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ">") return at;
  }
  return html.indexOf(">", from);
}

function noisyName(attributes: string): boolean {
  for (const match of attributes.matchAll(/(?:^|\s)(?:class|id)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    const names = (match[1] ?? match[2] ?? match[3] ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    if (names.split(/[\s_-]+/).some((name) => NOISE_NAMES.has(name))) return true;
  }
  return false;
}

/** 一句还是太长就切成小段。尽量切在空格和逗号后面；同样的字每次切法一样，一个字也不丢 */
function pieces(text: string): string[] {
  const out: string[] = [];
  let at = 0;
  while (text.length - at > PIECE_CHARS) {
    let cut = at + PIECE_CHARS;
    while (cut > at + PIECE_MIN && !" ,，、;；|".includes(text[cut - 1] ?? "")) cut -= 1;
    if (cut === at + PIECE_MIN) cut = at + PIECE_CHARS;
    if (/[\ud800-\udbff]/.test(text[cut - 1] ?? "")) cut -= 1;
    out.push(text.slice(at, cut));
    at = cut;
  }
  out.push(text.slice(at));
  return out;
}

/** 长段落按句拆开，改一句只算一句 */
function sentences(line: string): string[] {
  if (line.length <= LONG_LINE) return [line];
  return line.split(/(?<=[。！？；])|(?<=[.!?])\s+(?=[A-Z"“])/).flatMap(pieces).map((part) => part.trim()).filter((part) => part.length > 0);
}

export function plainLines(text: string): PageLine[] {
  return text
    .split(/\r?\n/)
    .flatMap((line) => sentences(line.replace(/\s+/g, " ").trim()))
    .filter((line) => line.length > 0)
    .slice(0, MAX_LINES)
    .map((line) => ({ text: line, noise: false }));
}

export function htmlLines(html: string): PageLine[] {
  const lower = html.toLowerCase();
  const lines: PageLine[] = [];
  let buffer = "";
  /** 推荐、广告这类区块：记住是哪种标签开的头，数到它自己关上为止 */
  let zone: { tag: string; depth: number; from: number } | null = null;
  let underHeading = false;
  let heading = false;

  const flush = (): void => {
    const line = decode(buffer).replace(/\s+/g, " ").trim();
    buffer = "";
    if (line.length === 0 || lines.length >= MAX_LINES) return;
    if (NOISE_HEADING.test(line)) underHeading = true;
    else if (heading) underHeading = false;
    for (const text of sentences(line)) lines.push({ text, noise: zone !== null || underHeading });
  };

  const title = /<title[^>]{0,200}>([^<]{1,500})/i.exec(html)?.[1];
  if (title !== undefined) {
    buffer = title;
    flush();
  }

  let at = 0;
  while (at < html.length && lines.length < MAX_LINES) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      buffer += html.slice(at);
      break;
    }
    buffer += html.slice(at, open);
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      at = end === -1 ? html.length : end + 3;
      continue;
    }
    const name = /^<(\/?)([a-z][a-z0-9:-]{0,40})/i.exec(html.slice(open, open + 44));
    if (name === null) {
      const known = html[open + 1] === "!" || html[open + 1] === "?";
      const end = known ? html.indexOf(">", open) : open;
      if (!known) buffer += "<";
      at = end === -1 ? html.length : end + 1;
      continue;
    }
    const closing = name[1] === "/";
    const tag = (name[2] ?? "").toLowerCase();
    const end = tagEnd(html, open + name[0].length);
    if (end === -1) break;
    at = end + 1;
    if (SKIPPED.has(tag) && !closing && html[end - 1] !== "/") {
      const close = lower.indexOf(`</${tag}`, at);
      if (close === -1) {
        if (tag === "head") continue;
        break;
      }
      const after = html.indexOf(">", close);
      at = after === -1 ? html.length : after + 1;
      continue;
    }
    if (INLINE.has(tag)) {
      if (STRUCK.has(tag) && !closing) buffer += " [划掉]";
      if (tag === "a" || tag === "span" || tag === "label") buffer += " ";
      continue;
    }
    const isHeading = /^h[1-6]$/.test(tag);
    if (isHeading && !closing) {
      flush();
      heading = true;
    } else {
      flush();
      if (isHeading) heading = false;
    }
    if (VOID.has(tag) || html[end - 1] === "/") continue;
    if (zone !== null) {
      if (tag === zone.tag) zone.depth += closing ? -1 : 1;
      if (zone.depth === 0) zone = null;
    } else if (!closing && (NOISE_TAGS.has(tag) || noisyName(html.slice(open + name[0].length, end)))) {
      if (tag !== "body" && tag !== "html" && tag !== "main" && tag !== "article") zone = { tag, depth: 1, from: lines.length };
    }
  }
  flush();
  // 区块一直没关上：分不清哪里是正文，宁可都当正文
  const unclosed = zone as { from: number } | null;
  if (unclosed !== null) for (let index = unclosed.from; index < lines.length; index += 1) lines[index] = { text: lines[index]?.text ?? "", noise: false };
  return lines;
}

const read = new WeakMap<object, PageLine[]>();

/** 同一份正文只拆一次：挑段落和记下来供下次比对，用的是同一份 */
export function bodyLines(body: { text: string; html: boolean }): PageLine[] {
  const known = read.get(body);
  if (known !== undefined) return known;
  const lines = body.html ? htmlLines(body.text) : plainLines(body.text);
  read.set(body, lines);
  return lines;
}
