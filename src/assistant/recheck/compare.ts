import { createHash } from "node:crypto";
import type { PageLine } from "./page-text.js";

/** 前后两次网页的比对。全是确定的规则，不问模型。漏报比误报严重：拿不准就算变了。 */

const HASH_CHARS = 6;
const MAX_UNITS = 1_500;
const MAX_EXCERPT_CHARS = 1_500;
const MAX_EXCERPT_LINES = 40;
/** 和拆行时一段的长度一样，整段都交得出去 */
const LINE_CHARS = 300;
/** 整页最多逐句比这么多字；再往后只比一个总的指纹，不一样就算变了 */
const MAX_PAGE_CHARS = 300_000;
const REST = "（网页太长，后面有变化，没有逐句比）";
/** 比这短的行带上前一行一起认，免得「1月5日」在别处出现过就当没变 */
const SHORT = 12;
const CONTEXT = 20;
const DAY_MS = 86_400_000;

export interface PageMark {
  /** 整页的指纹 */
  digest: string;
  /** 每一行的指纹连在一起，每 6 个字一行 */
  lines: string;
  /** 和追踪内容有关、或带日期地点价格名额状态的原文 */
  excerpt: string[];
}

export interface PageChange {
  before: string[];
  after: string[];
}

interface Unit {
  raw: string;
  key: string;
  hash: string;
  size: number;
  signal: boolean;
  related: boolean;
  noise: boolean;
  /** 太长没有逐句比的那一截 */
  rest?: true;
}

const MONTHS = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const WEEKDAYS = "(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?";
const CLOCK = "\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\.\\d+)?(?:\\s?[ap]m|z)?";
const DATE = `(?:\\d{4}\\s?[-/.年]\\s?\\d{1,2}\\s?[-/.月]\\s?\\d{1,2}\\s?日?|\\d{1,2}月\\d{1,2}日|${MONTHS}\\.? \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?|\\d{1,2} ${MONTHS}\\.?(?: \\d{4})?)`;
const WHEN = `(?:${DATE}(?:[ t,]*(?:at )?${CLOCK})?|${CLOCK})`;
const COUNTED = "阅读|浏览|点击|播放|点赞|评论|转发|分享|收藏|在看|喜欢|粉丝|围观|人气";
// 数字都限定长度、只从开头试一次：碰到很长的数字串也不会反复回头
const DIGITS = "\\d(?:[\\d,.]{0,18}\\d)?";
const COUNT = "(?<!\\d)\\d{1,9}";
const NUMBER = `${DIGITS}\\s?(?:万|亿|k|w)?\\+?`;

/** 每次打开都会变、又和内容无关的字 */
const VOLATILE: readonly RegExp[] = [
  new RegExp(`(?:最后更新|最近更新|页面更新|数据更新|更新|当前|现在|生成|刷新)(?:时间|日期|于)\\s*:?\\s*${WHEN}`, "g"),
  new RegExp(`(?:last (?:updated|modified|refreshed)|(?:page )?(?:updated|generated)|current time)(?: on| at)?\\s*:?\\s*(?:${WEEKDAYS},? )?${WHEN}`, "g"),
  new RegExp(`(?:今天是|today is)\\s*:?\\s*(?:${WEEKDAYS},? )?${DATE}(?:\\s*星期[一二三四五六日天])?`, "g"),
  new RegExp(`${COUNT}\\s*(?:秒钟?|分钟|个?小时|天|周|个月|年)(?:以|之)?前`, "g"),
  /刚刚(?:更新|发布)?/g,
  /(?:(?<!\d)\d{1,9}|an?)\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+ago/g,
  /just now/g,
  new RegExp(`(?:${COUNTED})(?:量|数|次数)?\\s*[:(]?\\s*${NUMBER}(?![\\d,.]|\\s*(?:月|日|年|元|点|号|%|[:/-]))\\s*(?:次|人|条)?\\)?`, "g"),
  new RegExp(`(?<![\\d年月日:./¥$-]|\\d,)${NUMBER}\\s*(?:次|人|条)?\\s*(?:${COUNTED})(?:量|过)?(?!会|课|营|日|班|者|活动)`, "g"),
  /(?:当前)?在线(?:人数\s*:?\s*\d{1,9}|\s*\d{1,9}\s*人)/g,
  /(?<![\d:./$-]|\d,)\d(?:[\d,.]{0,18}\d)?\s?[km]?\+?\s*(?:views?|reads?|likes?|comments?|shares?|followers?|reactions?|claps?|reposts?|upvotes?|people online)\b/g,
  /\b(?:views?|reads?|likes?|comments?|shares?)\s*[:(]\s*\d(?:[\d,.]{0,18}\d)?\s?[km]?\)?/g,
  /(?<!\d)\d{1,9}\s*min(?:ute)?s?\s+read\b/g,
  /(?:©|\(c\)|copyright)[\s\d–-]*/g,
  /\b[0-9a-f]{8}-[0-9a-f-]{27}\b|\b(?=[a-z]*\d)[0-9a-f]{16,}\b/g,
];

const SIGNAL = new RegExp(
  [
    "\\d{1,2}\\s?月|\\d{1,2}\\s?[日号]|\\d{4}\\s?[-/.年]|\\d{1,2}:\\d{2}|\\d{1,2}[/-]\\d{1,2}|\\d\\s?点|[周][一二三四五六日天末]|星期|礼拜|今天|明天|后天|上午|下午|晚上|时间|日期",
    `\\b${MONTHS}\\b|\\b${WEEKDAYS}\\b|\\btoday\\b|\\btomorrow\\b|\\btonight\\b|\\d\\s?[ap]m\\b|\\bdates?\\b|\\btime\\b`,
    "[¥$€£]|\\d\\s?(?:元|块|rmb|cny|usd|eur)|免费|价|费用|收费|\\bfree\\b|\\bpric|\\bfees?\\b|\\bcosts?\\b|\\btickets?\\b",
    "地点|地址|场地|会场|会议室|教室|[\\d一二三四五六七八九十a-z]\\s?[楼层厅馆室]|线上|线下|改址|\\bvenue|\\blocation|\\baddress|\\broom\\b|\\bhall\\b|\\bfloor\\b|\\bonline\\b|\\bin[- ]person\\b",
    "名额|席位|座位|余票|库存|满员|已满|报满|满了|售罄|售完|候补|剩余|还剩|仅剩|\\bsold out|\\bseats?\\b|\\bspots?\\b|\\bcapacity|\\bfull\\b|\\bfull[- ]?y booked|\\bwait(?:ing )?list|\\bavailab|\\bremaining|\\bleft\\b",
    "截止|截至|报名|预约|开放|关闭|开始|结束|取消|延期|推迟|顺延|提前|改期|改为|改到|改在|调整|变更|暂停|恢复|中止|终止|停止|停用|上线|下线|发布|开售|预售|进行中|通过|待定|通知|公告|状态|划掉",
    "\\bdeadline|\\bdue\\b|\\bclos(?:e|ed|es|ing)\\b|\\bopen|\\bregist|\\bappl(?:y|ication)|\\bcancel|\\bpostpone|\\breschedul|\\bdelay|\\bextend|\\bmoved?\\b|\\bchang|\\bsuspend|\\bresum|\\bbegin|\\bstart|\\bends?\\b|\\buntil\\b|\\bstatus|\\bnotice|\\bannounc|\\breleas|\\blaunch|\\btb[ad]\\b|\\d\\.\\d",
    "\\ufffd",
  ].join("|"),
);

/** 这一句带不带日期、地点、价格、名额、状态这类字 */
export function hasSignal(text: string): boolean {
  return SIGNAL.test(text.normalize("NFKC").toLowerCase());
}

const STOP_PAIRS = new Set(["活动", "报名", "时间", "地点", "最新", "消息", "更新", "通知", "是否", "变化", "有没", "没有", "信息", "情况", "什么", "时候", "今年", "关于", "公告", "追踪", "日期", "截止", "名额", "进展"]);
const STOP_WORDS = new Set(["the", "and", "for", "with", "from", "that", "this", "are", "was", "will", "any", "new", "news", "update", "updates", "latest", "date", "time", "when", "what", "about", "has", "have", "its"]);

/** 从追踪内容和关联标题里取出用来认「有关」的词 */
export function watchTerms(...texts: readonly string[]): string[] {
  const terms = new Set<string>();
  for (const text of texts) {
    const clean = text.normalize("NFKC").toLowerCase();
    for (const word of clean.match(/[a-z0-9]{3,}/g) ?? []) if (!STOP_WORDS.has(word)) terms.add(word);
    for (const run of clean.match(/\p{Script=Han}{2,}/gu) ?? []) {
      const chars = Array.from(run);
      for (let index = 0; index + 1 < chars.length; index += 1) {
        const pair = `${chars[index] ?? ""}${chars[index + 1] ?? ""}`;
        if (!STOP_PAIRS.has(pair)) terms.add(pair);
      }
    }
  }
  return [...terms];
}

export function isRelated(text: string, terms: readonly string[]): boolean {
  if (terms.length === 0) return false;
  const clean = text.normalize("NFKC").toLowerCase();
  return terms.filter((term) => clean.includes(term)).length >= Math.min(2, terms.length);
}

function dayIndex(at: Date): number {
  return Math.floor((at.getTime() - at.getTimezoneOffset() * 60_000) / DAY_MS);
}

/** 「还剩 3 天」每天都会变小：换成它指的那一天，日子没动就不算变 */
function pinCountdown(text: string, at: Date): string {
  const pin = (_whole: string, head: string, days: string, hours: string | undefined, tail = ""): string => {
    const base = hours === undefined ? dayIndex(at) : Math.round((at.getTime() - at.getTimezoneOffset() * 60_000 + Number(hours) * 3_600_000) / DAY_MS);
    return `${head}d${String(base + Number(days))}${tail}`;
  };
  return text
    .replace(/(还剩|还有|剩余|仅剩|倒计时|剩)\s*:?\s*(\d{1,4})\s*天(?:\s*(\d{1,2})\s*(?:个?小时|时)(?:\s*\d{1,2}\s*分钟?)?(?:\s*\d{1,2}\s*秒)?)?/g, (whole, head: string, days: string, hours?: string) => pin(whole, head, days, hours))
    .replace(/()\b(\d{1,4})\s*days?(?:,?\s*(\d{1,2})\s*hours?)?(\s+(?:left|to go|remaining|until))/g, (whole, head: string, days: string, hours: string | undefined, tail: string) => pin(whole, head, days, hours, tail));
}

const ONLY_DATE = new RegExp(`^(?:${WEEKDAYS},? )?${DATE}(?:[ ,]*(?:${WEEKDAYS}|星期[一二三四五六日天]|周[一二三四五六日天]))?(?: ${CLOCK})?$`);

function isTodayStamp(text: string, at: Date): boolean {
  if (!ONLY_DATE.test(text)) return false;
  const numbers = (text.replace(new RegExp(CLOCK, "g"), "").match(/\d+/g) ?? []).map(Number);
  const month = new RegExp(MONTHS).exec(text)?.[0].slice(0, 3);
  const monthOk = month === undefined ? numbers.includes(at.getMonth() + 1) : "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(month) / 3 === at.getMonth();
  return monthOk && numbers.includes(at.getDate());
}

function normalize(text: string, at: Date): string {
  let clean = text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  if (isTodayStamp(clean, at)) return "";
  for (const pattern of VOLATILE) clean = clean.replace(pattern, " ");
  return pinCountdown(clean, at);
}

/** 只留字和数字，换排版、换标点不算变 */
function compact(text: string): string {
  return text.replace(/(?<=\d)[:./-](?=\d)/g, "~").replace(/[^\p{L}\p{N}\p{S}%\ufffd]/gu, "");
}

/** 逐句比的那一截，和后面只记总指纹的那一截 */
function within(lines: readonly PageLine[]): { near: readonly PageLine[]; rest: Unit | null } {
  let chars = 0;
  const end = lines.findIndex((line) => (chars += line.text.length) > MAX_PAGE_CHARS);
  if (end === -1) return { near: lines, rest: null };
  const digest = createHash("sha1").update(lines.slice(end).map((line) => line.text).join("\n")).digest("base64url");
  return {
    near: lines.slice(0, end),
    rest: { raw: REST, key: `rest~${digest}`, hash: digest.slice(0, HASH_CHARS), size: REST.length, signal: true, related: true, noise: false, rest: true },
  };
}

function units(all: readonly PageLine[], terms: readonly string[], at: Date): Unit[] {
  const { near: lines, rest } = within(all);
  const tail = rest === null ? [] : [rest];
  const out: Unit[] = [];
  // 正文和推荐区各记各的上一行：推荐换了一批，不该连累后面的正文
  const last = { main: { key: "", text: "" }, noise: { key: "", text: "" } };
  for (const line of lines) {
    const clean = normalize(line.text, at);
    const key = compact(clean);
    if (key.length === 0) continue;
    const zone = line.noise ? "noise" : "main";
    const before = last[zone];
    const short = key.length < SHORT;
    const joined = short ? `${before.key.slice(-CONTEXT)}${key}` : key;
    const text = short ? `${before.text} ${clean}` : clean;
    out.push({
      raw: Array.from(short && before.text.length > 0 && before.text.length <= 40 ? `${before.text} ${line.text}` : line.text).slice(0, LINE_CHARS).join(""),
      key: joined,
      hash: createHash("sha1").update(joined).digest("base64url").slice(0, HASH_CHARS),
      size: key.length,
      signal: SIGNAL.test(text),
      related: isRelated(text, terms),
      noise: line.noise,
    });
    last[zone] = { key, text: line.text.length <= 40 ? line.text : "" };
  }
  if (out.length <= MAX_UNITS) return [...out, ...tail];
  const kept = new Set([...out.filter((unit) => unit.signal || unit.related), ...out.filter((unit) => !unit.signal && !unit.related)].slice(0, MAX_UNITS));
  return [...out.filter((unit) => kept.has(unit)), ...tail];
}

/** 推荐、广告、评论这类地方，只有明确说到这件事又带日期状态的才看 */
function matters(unit: Unit): boolean {
  return unit.noise ? unit.related && unit.signal : unit.related || unit.signal;
}

function pick(from: readonly Unit[], maxChars: number, maxLines: number): Unit[] {
  const score = (unit: Unit): number => (unit.related ? 2 : 0) + (unit.signal ? 1 : 0) - (unit.noise ? 2 : 0);
  const ranked = from.map((unit, index) => ({ unit, index })).sort((left, right) => score(right.unit) - score(left.unit) || left.index - right.index);
  const kept: typeof ranked = [];
  let chars = 0;
  for (const item of ranked) {
    if (kept.length >= maxLines || chars + item.unit.raw.length > maxChars) continue;
    kept.push(item);
    chars += item.unit.raw.length;
  }
  return kept.sort((left, right) => left.index - right.index).map((item) => item.unit);
}

export function markPage(lines: readonly PageLine[], terms: readonly string[], at: Date): PageMark {
  const all = units(lines, terms, at);
  const hashes = [...new Set(all.map((unit) => unit.hash))];
  return {
    digest: createHash("sha256").update(all.map((unit) => unit.hash).join("")).digest("hex").slice(0, 16),
    lines: hashes.join(""),
    excerpt: pick(all.filter((unit) => matters(unit) && unit.rest === undefined), MAX_EXCERPT_CHARS, MAX_EXCERPT_LINES).map((unit) => unit.raw),
  };
}

export function comparePage(old: PageMark, seenAt: Date, lines: readonly PageLine[], terms: readonly string[], at: Date): PageChange | null {
  const now = units(lines, terms, at);
  const known = new Set(old.lines.match(new RegExp(`.{${String(HASH_CHARS)}}`, "g")) ?? []);
  const fresh = now.filter((unit) => !known.has(unit.hash));
  const present = new Set(now.map((unit) => unit.hash));
  const kept = [...known].filter((hash) => present.has(hash)).length;
  /** 大半还是老样子才谈得上「新增一条」；整页换了排版时，普通的句子不算 */
  const steady = kept >= known.size * 0.6;
  const { near } = within(lines);
  const oldText = compact(old.excerpt.map((line) => normalize(line, seenAt)).join(""));
  const textOf = (noise: boolean): string => compact(near.filter((line) => line.noise === noise).map((line) => normalize(line.text, at)).join(""));
  const newText = `${textOf(false)}|${textOf(true)}`;

  const added = fresh.filter((unit) => !oldText.includes(unit.key) && (matters(unit) || (steady && !unit.noise && unit.size >= 6)));
  const removed = old.excerpt.filter((line) => {
    const key = compact(normalize(line, seenAt));
    return key.length > 0 && !newText.includes(key);
  });
  if (added.length === 0 && removed.length === 0) return null;
  return { before: removed, after: pick(added, 4_000, 60).map((unit) => unit.raw) };
}

const BLOCKED =
  /captcha|验证码|人机验证|安全验证|访问(?:过于)?频繁|访问被拒绝|just a moment|are you (?:a )?(?:human|robot)|verify(?:ing)? (?:that )?you are (?:a )?human|enable javascript|access denied|403 forbidden|开启\s*javascript|登录后(?:查看|继续)/i;

/** 几乎没字，或者是验证、拦截页：算没读到，不拿它当新内容 */
export function isUnreadable(lines: readonly PageLine[]): boolean {
  const text = lines.map((line) => line.text).join(" ");
  const size = compact(text.normalize("NFKC")).length;
  return size < 20 || (size < 800 && BLOCKED.test(text));
}
