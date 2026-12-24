import { validateFetchUrl, type SearchHit } from "../../tools/index.js";
import { hasSignal, isRelated, watchTerms } from "../recheck/compare.js";
import type { PageLine } from "../recheck/page-text.js";
import { canonicalEvidenceUrl } from "./evidence.js";
import { freshScore, hitDate, type FreshKind } from "./freshness.js";

/** 不问模型的两步：从搜索结果里挑网页，从网页里挑段落。全是确定的规则。 */

/** 每页最多留这么多字 */
export const PASSAGE_CHARS = 1_500;
/** 一段都对不上时，留开头这么多字，让模型知道这一页在说什么 */
const HEAD_CHARS = 600;
const RECENT_DAYS = 365;
const DAY_MS = 86_400_000;
const DATED = /\d{4}\s?[-/.年]\s?\d{1,2}|\d{1,2}\s?月\s?\d{1,2}\s?[日号]|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}\b/i;
const OFFICIAL_TEXT = /官网|官方|主办方|组委会|\bofficial\b/i;
const OFFICIAL_HOST = /(?:^|\.)(?:gov|edu|ac|mil)(?:\.[a-z]{2})?$/i;
/** 转载和用户发帖为主的站：排在后面，不是不看 */
const REPOST_HOST = /(?:^|\.)(?:weibo|zhihu|toutiao|sohu|163|csdn|douban|tieba|xiaohongshu|bilibili|douyin|reddit|quora|medium|facebook|pinterest)\.(?:com|cn|net)$/i;

export function siteOf(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^(?:www|m|wap)\./, "");
  } catch {
    return raw;
  }
}

function scoreHit(hit: SearchHit, terms: readonly string[], today: string): number {
  const title = hit.title.normalize("NFKC").toLowerCase();
  const snippet = hit.snippet.normalize("NFKC").toLowerCase();
  const site = siteOf(hit.url);
  const share = (text: string): number => (terms.length === 0 ? 0 : terms.filter((term) => text.includes(term)).length / terms.length);
  let score = share(title) * 4 + share(snippet) * 3;
  if (isRelated(`${title} ${snippet}`, terms)) score += 2;
  if (OFFICIAL_HOST.test(site)) score += 2;
  else if (OFFICIAL_TEXT.test(`${hit.title} ${hit.source ?? ""}`)) score += 1.5;
  // 查询里写了名字、网站就叫这个名字：多半是它自己的站
  if (terms.some((term) => /^[a-z][a-z0-9]{3,}$/.test(term) && site.split(/[.-]/).includes(term))) score += 1.5;
  if (REPOST_HOST.test(site)) score -= 2;
  if (hit.publishedAt !== undefined || DATED.test(`${title} ${snippet}`)) score += 1;
  const age = (Date.parse(today) - Date.parse(hit.publishedAt ?? "")) / DAY_MS;
  if (age <= RECENT_DAYS) score += 0.5;
  return score;
}

/** 按该先读哪个排好：不同网站的在前，同一个网站的第二页往后放 */
export function rankHits(hits: readonly SearchHit[], query: string, today: string, skip: ReadonlySet<string> = new Set()): SearchHit[] {
  const terms = watchTerms(query);
  const known = new Set(skip);
  const scored = hits
    .filter((hit) => {
      const key = canonicalEvidenceUrl(hit.url);
      if (known.has(key) || !validateFetchUrl(hit.url).ok) return false;
      known.add(key);
      return true;
    })
    // 分数差不多时听搜索引擎的
    .map((hit, index) => ({ hit, score: scoreHit(hit, terms, today) - index * 0.15 }))
    .sort((left, right) => right.score - left.score)
    .map((item) => item.hit);
  const sites = new Set<string>();
  const first: SearchHit[] = [];
  const rest: SearchHit[] = [];
  for (const hit of scored) {
    const site = siteOf(hit.url);
    (sites.has(site) ? rest : first).push(hit);
    sites.add(site);
  }
  return [...first, ...rest];
}

/**
 * 问「现在怎么样」时：新的和原来排第一的轮着来。
 * 新消息先看，官方原文也一定在前三个里，不会被转载的新闻挤掉。prefer 是上次那一页，先重读它。
 */
export function rankFresh(hits: readonly SearchHit[], query: string, today: string, kind: FreshKind, skip: ReadonlySet<string> = new Set(), prefer: SearchHit | null = null): SearchHit[] {
  const usual = rankHits(hits, query, today, skip);
  const home = prefer === null ? null : siteOf(prefer.url);
  const byDate = usual
    .map((hit, index) => ({ hit, score: freshScore(hitDate(hit, today), today, kind) - index * 0.6 + (siteOf(hit.url) === home ? 3 : 0) }))
    .sort((left, right) => right.score - left.score)
    .map((item) => item.hit);
  const [newest, ...others] = byDate;
  const order = [...(prefer === null || skip.has(canonicalEvidenceUrl(prefer.url)) ? [] : [prefer]), newest, usual[0], ...others];
  const known = new Set<string>();
  return order.filter((hit): hit is SearchHit => {
    if (hit === undefined || known.has(canonicalEvidenceUrl(hit.url))) return false;
    known.add(canonicalEvidenceUrl(hit.url));
    return true;
  });
}

/** 和查询、日期、改期有关的段落，前后各带一段，按原文顺序 */
export function passagesOf(lines: readonly PageLine[], query: string, maxChars = PASSAGE_CHARS): string {
  const terms = watchTerms(query);
  const matched = lines.map((line) => {
    const text = line.text.normalize("NFKC").toLowerCase();
    return terms.filter((term) => text.includes(term));
  });
  const seen = new Map<string, number>();
  for (const term of matched.flat()) seen.set(term, (seen.get(term) ?? 0) + 1);
  const ranked = lines
    .map((line, index) => {
      const hit = matched[index] ?? [];
      const related = hit.length >= Math.min(2, Math.max(1, terms.length));
      const signal = hasSignal(line.text);
      // 整页都在说的词不稀奇，只出现一两次的才说明是这一段：长长的赛程表里靠它找到「决赛」那一行
      const rare = Math.min(3, 2 * hit.reduce((total, term) => total + 1 / (seen.get(term) ?? 1), 0));
      // 推荐、广告、评论这类地方，明确说到这件事又带日期状态的才留
      const score = line.noise ? (related && signal ? 1 : 0) : (related ? 1 : 0) + (signal ? 1 : 0) + rare;
      return { index, score };
    })
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index);

  const kept = new Set<number>();
  let left = maxChars;
  const take = (index: number): void => {
    const line = lines[index];
    if (line === undefined || kept.has(index) || line.text.length + 1 > left) return;
    kept.add(index);
    left -= line.text.length + 1;
  };
  for (const { index } of ranked) {
    take(index);
    if (!kept.has(index)) continue;
    for (const near of [index - 1, index + 1]) if (lines[near]?.noise === lines[index]?.noise) take(near);
  }
  if (kept.size === 0) {
    left = Math.min(HEAD_CHARS, maxChars);
    for (let index = 0; index < lines.length && left > 0; index += 1) if (lines[index]?.noise === false) take(index);
  }
  return [...kept].sort((a, b) => a - b).map((index) => lines[index]?.text ?? "").join("\n");
}
