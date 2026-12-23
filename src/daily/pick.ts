import { localDate } from "../pa/clock.js";
import { validateFetchUrl, type SearchHit } from "../tools/index.js";

/** 从搜索结果里按固定规则挑要读的网页，不问模型。 */

const HOUR = 60 * 60 * 1000;
const FRESH_MS = 48 * HOUR;
const WEEK_MS = 7 * 24 * HOUR;
/** 比这更早的不算新闻，凑不满也不要 */
const STALE_MS = 2 * WEEK_MS;
const MAX_PER_SITE = 2;
const MAX_URL_CHARS = 500;
/** 标题里的词有这么多重合，就当成同一件事 */
const SAME_EVENT = 0.7;
const MIN_EVENT_WORDS = 3;

const OFFICIAL = [
  "openai.com", "anthropic.com", "deepmind.google", "blog.google", "ai.google.dev", "ai.meta.com", "about.fb.com",
  "blogs.microsoft.com", "nvidianews.nvidia.com", "blogs.nvidia.com", "mistral.ai", "x.ai", "moonshot.cn", "moonshot.ai",
  "kimi.com", "deepseek.com", "qwen.ai", "zhipuai.cn", "z.ai", "minimaxi.com", "seed.bytedance.com", "huggingface.co",
  "arxiv.org", "gov.cn", "europa.eu", "gov.uk",
];
const REPORTING = [
  "reuters.com", "apnews.com", "bloomberg.com", "theinformation.com", "ft.com", "wsj.com", "nytimes.com", "washingtonpost.com",
  "cnbc.com", "bbc.com", "theguardian.com", "techcrunch.com", "theverge.com", "wired.com", "arstechnica.com", "technologyreview.com",
  "venturebeat.com", "axios.com", "semafor.com", "404media.co", "scmp.com", "nikkei.com", "caixin.com", "latepost.com",
  "36kr.com", "jiqizhixin.com", "qbitai.com", "yicai.com", "thepaper.cn", "stcn.com", "cls.cn", "xinhuanet.com", "news.cn",
];
const AGGREGATOR = [
  "news.google.com", "msn.com", "yahoo.com", "flipboard.com", "smartnews.com", "reddit.com", "x.com", "twitter.com", "facebook.com",
  "linkedin.com", "medium.com", "substack.com", "youtube.com", "bilibili.com", "zhihu.com", "weibo.com", "toutiao.com", "sohu.com",
  "163.com", "baidu.com", "csdn.net", "juejin.cn", "news.ycombinator.com",
];
const TWO_PART_SUFFIX = /\.(?:com|net|org|gov|edu|co|ac)\.[a-z]{2}$/;
const TRACKING = /^(?:utm_.+|fbclid|gclid|spm|from|ref|source|share_token)$/i;
const FILLER = new Set(["the", "a", "an", "of", "to", "in", "on", "for", "and", "with", "is", "as", "at", "by", "its", "new", "says", "ai"]);

function onSite(host: string, sites: readonly string[]): boolean {
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
}

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/^(?:www|m|mobile|amp)\./, "");
}

/** 粗略的「同一个网站」：最后两段域名，com.cn 这类取三段 */
function siteOf(host: string): string {
  return host.split(".").slice(TWO_PART_SUFFIX.test(host) ? -3 : -2).join(".");
}

function pageKey(url: URL): string {
  const query = [...url.searchParams].filter(([name]) => !TRACKING.test(name)).map(([name, value]) => `${name}=${value}`).sort().join("&");
  return `${hostOf(url)}${url.pathname.replace(/\/+$/, "")}?${query}`;
}

function sourceRank(host: string): number {
  if (onSite(host, OFFICIAL) || host.endsWith(".gov")) return 0;
  if (onSite(host, AGGREGATOR)) return 2;
  return onSite(host, REPORTING) ? 0 : 1;
}

/** 只写了日期的按当天最后一刻算，避免把前天下午的误当成过期 */
export function publishedMs(text: string | undefined): number | null {
  if (text === undefined) return null;
  const day = /^\s*(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?\s*$/.exec(text);
  if (day !== null) {
    const time = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), 23, 59, 59).getTime();
    return Number.isNaN(time) ? null : time;
  }
  const time = Date.parse(text);
  if (Number.isNaN(time)) return null;
  return /\d:\d\d/.test(text) ? time : time + 24 * HOUR - 1;
}

/** 0 是 48 小时内，1 是一周内，2 是没有日期，3 是两周内；更早的返回 null */
function freshness(hit: SearchHit, now: Date): number | null {
  const at = publishedMs(hit.publishedAt);
  if (at === null || at - now.getTime() > 2 * 24 * HOUR) return 2;
  const age = now.getTime() - at;
  if (age <= FRESH_MS) return 0;
  if (age <= WEEK_MS) return 1;
  return age <= STALE_MS ? 3 : null;
}

function eventWords(title: string): Set<string> {
  // 去掉标题末尾的「 - 网站名」
  const text = title.replace(/\s+[-|–—_]\s*[^-|–—_]{1,30}$/, "").toLowerCase();
  const words = new Set((text.match(/[a-z0-9][a-z0-9.]*/g) ?? []).filter((word) => !FILLER.has(word)));
  for (const run of text.match(/[\u3400-\u9fff]+/g) ?? []) {
    for (let index = 0; index + 1 < run.length; index += 1) words.add(run.slice(index, index + 2));
  }
  return words;
}

function sameEvent(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  const smaller = Math.min(left.size, right.size);
  // 词完全一样就是同一件，再短也算；一个词都没有的不算
  if (smaller > 0 && left.size === right.size && [...left].every((word) => right.has(word))) return true;
  if (smaller < MIN_EVENT_WORDS) return false;
  // 只差编号的不是同一件事：GLM-5 和 GLM-6
  const numbers = [left, right].map((words) => [...words].filter((word) => /\d/.test(word)));
  if (numbers.every((list) => list.length > 0) && !numbers[0]?.some((word) => right.has(word))) return false;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / smaller >= SAME_EVENT;
}

/** 每次搜索一组结果；同等条件下按各自的名次轮着来，不让某一次搜索占满 */
export function pickHits(groups: readonly (readonly SearchHit[])[], now: Date, max: number): SearchHit[] {
  const candidates = groups.flatMap((hits) => hits.map((hit, order) => ({ hit, order }))).flatMap(({ hit, order }) => {
    const checked = validateFetchUrl(hit.url);
    const fresh = freshness(hit, now);
    if (!checked.ok || hit.url.length > MAX_URL_CHARS || fresh === null) return [];
    const host = hostOf(checked.url);
    checked.url.hash = "";
    return [{
      hit: { ...hit, url: checked.url.toString() },
      key: pageKey(checked.url), site: siteOf(host), words: eventWords(hit.title), fresh, rank: sourceRank(host), order,
    }];
  });
  candidates.sort((left, right) => left.fresh - right.fresh || left.rank - right.rank || left.order - right.order);

  const picked: typeof candidates = [];
  for (const item of candidates) {
    if (picked.length >= max) break;
    if (picked.some((other) => other.key === item.key || sameEvent(other.words, item.words))) continue;
    if (picked.filter((other) => other.site === item.site).length >= MAX_PER_SITE) continue;
    picked.push(item);
  }
  return picked.map((item) => item.hit);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** 固定 3 次搜索。早上生成时美国还是前一天，英文的把前一天也带上 */
export function newsQueries(now: Date): string[] {
  const english = (date: Date): string => `${MONTHS[date.getMonth()] ?? ""} ${String(date.getDate())}`;
  const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const today = `${english(before)} and ${english(now)}, ${String(now.getFullYear())}`;
  const [year, month, day] = localDate(now).split("-").map(Number);
  return [
    `今日 AI 人工智能 重要新闻 大模型 发布 ${String(year)}年${String(month)}月${String(day)}日`,
    `AI news ${today}: new model and product releases`,
    `artificial intelligence companies funding policy research news ${today}`,
  ];
}
