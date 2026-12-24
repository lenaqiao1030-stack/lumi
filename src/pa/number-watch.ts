import type { NumberReading, Run, WatchNumber } from "../schemas/index.js";
import { ageDays, dayText } from "../assistant/harness/freshness.js";
import { limitText, ruleText, type NumberRule } from "./number-rule.js";

/** 起点、比大小、到没到，全由代码算；模型只把网页上的数抄下来。纯函数。 */

/** 网页上找到、核对过的一个数 */
export interface FoundReading extends Omit<NumberReading, "at"> {
  /** 本轮材料的编号 */
  sourceId: string;
}

export interface NumberOutcome {
  /** null 是这次没查到能用的数，原来的起点不动 */
  state: WatchNumber | null;
  outcome: "no_change" | "weak" | "relevant";
  body: string | null;
  number: NonNullable<Run["number"]>;
  sourceId: string | null;
}

/** 每个来源各记各的起点，最多记这么多个 */
const SOURCES = 6;
const OLD_DAYS = 3;
const SAY_CHARS = 160;
const BODY_CHARS = 80;

const key = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
const unitKey = (unit: string): string => key(unit).replace(/^每|人民币|rmb|cny/g, "").replace(/块钱?/, "元");
const clip = (text: string, max: number): string => Array.from(text).slice(0, max).join("");

/** 同一个网站、同一个口径、同一个单位，才能比大小 */
export function sameMeasure(left: Pick<NumberReading, "site" | "basis" | "unit">, right: Pick<NumberReading, "site" | "basis" | "unit">): boolean {
  return left.site === right.site && key(left.basis) === key(right.basis) && unitKey(left.unit) === unitKey(right.unit);
}

const CURRENCY: readonly (readonly [string, RegExp])[] = [
  ["usd", /美元|美金|\$|usd/i], ["jpy", /日元|jpy|円/i], ["eur", /欧元|€|eur/i], ["hkd", /港[币元]|hkd/i], ["gbp", /英镑|£|gbp/i], ["cny", /元|¥|cny|rmb|人民币|块/i],
];
const currencyOf = (unit: string): string | null => CURRENCY.find(([, pattern]) => pattern.test(unit))?.[0] ?? null;

/** 用户说了「800 元」，查到的是美元，不能拿来比 */
function fitsLimit(rule: NumberRule, reading: Pick<NumberReading, "unit">): boolean {
  const wanted = currencyOf(rule.limit?.unit ?? rule.step?.text ?? "");
  const got = currencyOf(reading.unit);
  if (wanted !== null && got !== null && wanted !== got) return false;
  const per = /\/(.+)$/.exec(rule.limit?.unit ?? "")?.[1];
  return per === undefined || key(reading.unit).includes(key(per));
}

function amount(reading: Pick<NumberReading, "shown" | "unit">, rank: boolean): string {
  if (rank) return `第 ${reading.shown} 名`;
  return /^[%℃°]/.test(reading.unit) ? `${reading.shown}${reading.unit}` : `${reading.shown} ${reading.unit}`.trim();
}

/** 往用户说的方向动了多少；名次数字越大越靠后 */
function moved(from: number, to: number, rule: NumberRule): number {
  const up = rule.rank ? from - to : to - from;
  return rule.dir === "down" ? -up : rule.dir === "up" ? up : Math.abs(up);
}

function reachedLimit(value: number, rule: NumberRule, before: number | null): boolean {
  if (rule.limit === null) return false;
  const line = rule.limit.value;
  if (rule.limit.touch && value === line) return true;
  if (rule.dir === "any") return before !== null && (before - line) * (value - line) < 0;
  const low = (rule.dir === "down") !== rule.rank;
  return low ? value < line : value > line;
}

function reachedStep(from: number, to: number, rule: NumberRule): boolean {
  const by = Number(moved(from, to, rule).toPrecision(12));
  if (rule.step === null) return by > 0;
  // 名次、温度说百分比没有意思，但用户真这么说了就照算
  const need = rule.step.percent ? (Math.abs(from) * rule.step.value) / 100 : rule.step.value;
  return by > 0 && by >= Number(need.toPrecision(12));
}

const trim = (value: number): string => String(Number(value.toPrecision(6)));

function changeText(from: NumberReading, to: FoundReading, rule: NumberRule): string {
  const rose = (rule.rank ? from.value - to.value : to.value - from.value) > 0;
  if (rule.rank) return `从第 ${from.shown} 名${rose ? "升" : "跌"}到第 ${to.shown} 名`;
  const verb = !rule.percent ? (rose ? "升" : "降") : rose ? "涨" : "跌";
  const gap = Math.abs(to.value - from.value);
  const share = from.value > 0 ? (gap / from.value) * 100 : null;
  const by = !rule.percent || share === null ? `${trim(gap)} ${to.unit}`.trim() : share < 0.1 ? "不到 0.1%" : `${share.toFixed(1)}%`;
  return `从 ${from.shown} ${verb}到 ${amount(to, false)}，${verb}了 ${by}`;
}

function whereText(reading: FoundReading, today: string): string {
  return `${reading.basis}，${reading.date === null ? "网页没写日期" : dayText(reading.date, today)}`;
}

function isOld(reading: FoundReading, today: string): boolean {
  return reading.date !== null && ageDays(reading.date, today) > OLD_DAYS;
}

/** 「现在是 1,012 元/克（上金所收盘价，12月24日）」；旧的不说成现在 */
function nowText(reading: FoundReading, rule: NumberRule, today: string): string {
  if (isOld(reading, today) && reading.date !== null) return `最近能查到的是${dayText(reading.date, today)}的：${amount(reading, rule.rank)}（${reading.basis}）`;
  return `现在是 ${amount(reading, rule.rank)}（${whereText(reading, today)}）`;
}

function whenText(rule: NumberRule): string {
  if (rule.limit !== null || rule.step !== null || rule.dir === "any") return ruleText(rule);
  if (!rule.percent) return ruleText(rule);
  return rule.dir === "down" ? "跌破这个价就告诉你" : "涨过这个价就告诉你";
}

export function settleNumber(rule: NumberRule, before: WatchNumber | undefined, readings: readonly FoundReading[], now: Date, today: string): NumberOutcome {
  const old = before !== undefined && key(before.subject) === key(rule.subject) ? before : null;
  const known = old?.from ?? [];
  const baseOf = (reading: FoundReading): NumberReading | undefined => known.find((item) => sameMeasure(item, reading));
  // 比上次还早的旧网页不算今天的数，免得把旧价当成跌了
  const usable = readings.filter((reading) => {
    if (!fitsLimit(rule, reading)) return false;
    // 用户只说了个数、没说单位：单位以起点的为准，换成别的货币就不能比
    if (rule.limit !== null && known[0] !== undefined && unitKey(known[0].unit) !== unitKey(reading.unit)) return false;
    const base = baseOf(reading);
    return base === undefined || base.date === null || reading.date === null || reading.date >= base.date;
  });
  const reading = usable.find((item) => baseOf(item) !== undefined) ?? usable[0];
  if (reading === undefined) {
    const say = old === null ? "还没查到能用的数，下次接着查。查到以后从那个数算起。" : "这次没查到能用的数，下次接着查。";
    return { state: null, outcome: "no_change", body: null, number: { state: "none", shown: null, say }, sourceId: null };
  }
  const { sourceId, ...plain } = reading;
  const found: NumberReading = { ...plain, at: now.toISOString() };
  const base = baseOf(reading);
  const mark = `[${sourceId}]`;
  const shown = amount(reading, rule.rank);
  const others = (): NumberReading[] => known.filter((item) => item !== base).slice(0, SOURCES - 1);
  const done = (state: WatchNumber, kind: "base" | "hit" | "quiet" | "moved", say: string, body: string | null): NumberOutcome => ({
    state,
    outcome: kind === "hit" ? "relevant" : body === null ? "no_change" : "weak",
    body: body === null ? null : clip(body, BODY_CHARS - mark.length) + mark,
    number: { state: kind, shown, say: clip(say, SAY_CHARS) },
    sourceId,
  });
  const head = nowText(reading, rule, today);
  const as = isOld(reading, today) && reading.date !== null ? `最近能查到的是${dayText(reading.date, today)}的：` : "";
  const brief = `${as === "" ? "现在是 " : as}${shown}${as === "" && reading.date !== null ? `（${dayText(reading.date, today)}）` : ""}`;

  if (rule.limit !== null) {
    const last = base ?? known[0];
    const there = reachedLimit(reading.value, rule, last?.value ?? null);
    const told = old?.told === true;
    const from = [found, ...others()];
    const state = { subject: rule.subject, from, told: there };
    const line = limitText(rule);
    if (there && !told) {
      const text = base === undefined || base.value === reading.value ? `${head}，已经${line}` : `${changeText(base, reading, rule)}，已经${line}`;
      const other = base === undefined && old !== null ? "。这次看的来源和上次不一样" : "";
      return done(state, "hit", `${text}${other}`, `${brief}，已经${line}`);
    }
    if (old === null) return done(state, "base", `${head}，${ruleText(rule)}`, `${brief}，${ruleText(rule)}`);
    if (base === undefined) return done(state, "moved", `换了来源：${head}，${there ? `还是${line}` : "还没到你说的数"}`, null);
    return done(state, "quiet", `${head}，${there ? `还是${line}，告诉过你了` : "还没到你说的数"}`, null);
  }

  if (old === null) return done({ subject: rule.subject, from: [found], told: false }, "base", `${head}，${whenText(rule)}`, `${brief}，${whenText(rule)}`);
  if (base === undefined) {
    const first = known[0];
    const why = first === undefined ? "" : `，和原来的 ${amount(first, rule.rank)}（${first.basis}）不能直接比，从这个数另算`;
    // 原来的来源还留着：它再出现，照样和自己的起点比
    return done({ ...old, from: [...known.slice(0, SOURCES - 1), found] }, "moved", `换了来源：${head}${why}`, `换了来源：${brief}，从这个数另算`);
  }
  if (reachedStep(base.value, reading.value, rule)) {
    const text = changeText(base, reading, rule);
    // 告诉过以后，从新的数算起；别的来源也跟着重来，免得同一次涨跌说两遍
    return done({ ...old, from: [found], told: false }, "hit", `${as}${text}（${whereText(reading, today)}）`, `${as}${text}`);
  }
  return done(old, "quiet", `${head}，起点是 ${base.shown}，${reading.value === base.value ? "没有变" : "还没到"}`, null);
}
