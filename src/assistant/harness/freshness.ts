import { bodyWithoutSourceMarkers, fitMarked, sourceIdsInBody } from "../../schemas/citations.js";
import type { SearchHit } from "../../tools/index.js";

/**
 * 查到的够不够新。看的是用户问的是不是「现在怎么样」，不是题目属于哪一类：
 * daily 是天天会变的数，recent 是「有没有调整、最新是什么」；定了就不变的事两样都不是，照原来的查。
 */

export type FreshKind = "daily" | "recent";

const DAY_MS = 86_400_000;
const DAILY = /金价|银价|油价|股价|币价|汇率|牌价|指数|大盘|股市|比特币|黄金|白银|原油|机票|(?:鸡蛋|猪肉|牛肉|蔬菜|大米|粮油|煤炭|二手房)[^，。]{0,4}价|排名|排行|天气|气温|温度|空气质量|人数|比分|票房|余票|粉丝|(?:今天|今日|现在|当前|实时)[^，。]{0,8}价/;
const NOW = /有没有[^，。]{0,8}(?:调|变|涨|降|改|更新|新)|是否[^，。]{0,8}(?:调|变|涨|降|改|更新)|最新|最近|近况|现在|目前|当前|变动|变化|调整|调价|涨价|降价|动态|进展/;
/** 定了就不变的事 */
const SETTLED = /日期|时间|哪天|几号|什么时候|何时|放假|报名|截止|开幕|闭幕|开票|安排|名单|地点|赛程/;
/** 超过这么多天就算不够新，再查一轮 */
const MAX_AGE = { daily: 3, recent: 30 } as const;

export interface FreshNeed {
  kind: FreshKind;
  /** null 是不因为旧再查一轮：问的是定了的事有没有改，官方原文旧一点也算数 */
  maxAgeDays: number | null;
}

export function freshNeed(query: string): FreshNeed | null {
  const settled = SETTLED.test(query);
  if (!settled && DAILY.test(query)) return { kind: "daily", maxAgeDays: MAX_AGE.daily };
  if (NOW.test(query)) return { kind: "recent", maxAgeDays: settled ? null : MAX_AGE.recent };
  return null;
}

export const DAILY_NEED: FreshNeed = { kind: "daily", maxAgeDays: MAX_AGE.daily };

export function ageDays(date: string, today: string): number {
  return Math.round((Date.parse(today) - Date.parse(date)) / DAY_MS);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATES = /(?<!\d)(\d{4})\s?[-/.年]\s?(\d{1,2})\s?[-/.月]\s?(\d{1,2})(?!\d)|(?<![\d年])(\d{1,2})\s?月\s?(\d{1,2})\s?[日号]|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})/gi;

function isoOf(year: number, month: number, day: number): string | null {
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCMonth() === month - 1 && at.getUTCDate() === day ? at.toISOString().slice(0, 10) : null;
}

/** 文字里写的日期；没写年份的按今年算。还没到的不要：那是预告，不是这条消息的日期 */
export function pastDates(text: string, today: string): string[] {
  const found: string[] = [];
  for (const match of text.normalize("NFKC").matchAll(DATES)) {
    const [, y, m, d, shortMonth, shortDay, name, day, year] = match;
    const date = y !== undefined
      ? isoOf(Number(y), Number(m), Number(d))
      : name !== undefined
        ? isoOf(Number(year), MONTHS.indexOf(name.toLowerCase()) + 1, Number(day))
        : isoOf(Number(today.slice(0, 4)), Number(shortMonth), Number(shortDay));
    if (date !== null && date <= today) found.push(date);
  }
  return found;
}

const newest = (dates: readonly string[]): string | null => dates.reduce<string | null>((best, date) => (best === null || date > best ? date : best), null);

/** 搜索结果标的发布日期；缺了、格式看不懂、写在今天以后，都当没有 */
export function publishedDate(raw: string | undefined, today: string): string | null {
  if (raw === undefined) return null;
  if (/\d\s?(?:分钟|小时)前|刚刚|\d\s?(?:minutes?|hours?) ago/i.test(raw)) return today;
  return newest(pastDates(raw, today));
}

/** 搜索结果是哪天的：先看标的发布日期，没有再看标题和摘要 */
export function hitDate(hit: SearchHit, today: string): string | null {
  return publishedDate(hit.publishedAt, today) ?? newest(pastDates(`${hit.title} ${hit.snippet}`, today));
}

/** 整行只有日期星期的、「今天是…」的，是页头上的钟，不是内容的日期 */
const PAGE_CLOCK = /今天是|当前时间|现在时间|^[\s\d年月日号:/.\-星期周一二三四五六天]*$/;

/** 这一页的内容是哪天的：以正文里写的为准，正文没写才用发布日期 */
export function pageDate(hit: SearchHit, text: string, today: string): string | null {
  const lines = text.split("\n").filter((line) => !PAGE_CLOCK.test(line));
  return newest(pastDates(lines.join("\n"), today)) ?? publishedDate(hit.publishedAt, today);
}

/** 天天变的，差一天都要紧；问有没有变化的，差几个月才要紧 */
export function freshScore(date: string | null, today: string, kind: FreshKind): number {
  if (date === null) return 0;
  const age = ageDays(date, today);
  const steps = kind === "daily" ? [1, 3, 7, 30] : [14, 60, 180, 365];
  const at = steps.findIndex((limit) => age <= limit);
  return [7, 5, 2.5, 1][at] ?? -2;
}

export function dayText(date: string, today: string): string {
  const [year = "", month = "", day = ""] = date.split("-");
  return `${year === today.slice(0, 4) ? "" : `${year}年`}${String(Number(month))}月${String(Number(day))}日`;
}

function fullDate(today: string): string {
  const [year = "", month = "", day = ""] = today.split("-");
  return `${year}年${String(Number(month))}月${String(Number(day))}日`;
}

export function firstSearch(query: string, today: string, need: FreshNeed | null): string {
  if (need === null) return query;
  return `${query} ${need.kind === "daily" ? fullDate(today) : `最新 ${fullDate(today).replace(/\d+日$/, "")}`}`;
}

/** 第二轮：带上今天的日期。proposed 是检查过、可以发出去的说法 */
export function secondSearch(query: string, proposed: string | null, today: string): string {
  const date = fullDate(today);
  const text = proposed ?? `${query} 今日最新`;
  return text.includes(date) ? text : `${text} ${date}`;
}

export function freshRule(need: FreshNeed): string {
  return [
    "用户问的是现在怎么样。每份材料是哪天的，先看正文里写的日期，没写再看发布日期。",
    "几条材料日期不同，用日期最新的那条，并写出它是哪天的；早先的说法只当背景，不能当成最近一次。",
    need.maxAgeDays === null
      ? "官方原文已经说清、后来没有新说法的，照官方原文。"
      : `最新的一条离今天超过 ${String(need.maxAgeDays)} 天，写明「最近能查到的是 X月X日的」，不写成现在的。`,
  ].join("\n");
}

/** 还是旧的：没写日期就由代码补上，不当成现在的 */
export function saidAsOf(body: string, date: string, today: string, max: number): string {
  const day = dayText(date, today);
  const plain = `${String(Number(date.slice(5, 7)))}月${String(Number(date.slice(8)))}日`;
  if (body.replace(/\s/g, "").includes(plain) || body.includes(date)) return body;
  const head = `最近能查到的是${day}的：`;
  return fitMarked(head + body, max);
}

export interface DatedSource { id: string; date: string }

/** 写了哪天：月日连着写的都算，「12月18-20日」也算，还没到的也算 */
const ANY_DAY = /\d\s?月\s?\d{1,2}|\d{4}\s?[-/.]\s?\d{1,2}\s?[-/.]\s?\d{1,2}/;

/** 结论一个日期都没写：在引用最新那条材料的地方补上它是哪天的。太长就截前面的话，日期和编号都留着 */
export function withDay(body: string, source: DatedSource, today: string, max: number): string {
  if (ANY_DAY.test(body.normalize("NFKC"))) return body;
  const day = `（截至${dayText(source.date, today)}）`;
  // 几个编号连着写的，放在这一串的前面；句号写在编号前面的，放在句号前面
  const said = body.replace(new RegExp(`([。！；，]?)((?:\\[s\\d+\\])*\\[${source.id}\\])(?![\\s\\S]*\\[${source.id}\\])`), (_all, stop: string, marks: string) => `${day}${stop}${marks}`);
  if (said === body || said.length <= max) return said;
  const tail = `…${day}${sourceIdsInBody(body).map((id) => `[${id}]`).join("")}`;
  return Array.from(bodyWithoutSourceMarkers(body)).slice(0, max - tail.length).join("") + tail;
}
