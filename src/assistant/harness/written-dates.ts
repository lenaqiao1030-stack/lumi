/**
 * 模型说改到哪天，那一天要在给它看的原文里写着。只认日期，不管几点。
 * 宁可多认几种写法：误删一处改期，用户就不知道；「下周一」「明天」这类没写日期的认不出，当没找到。
 */

interface Written { at: number; year: number | null; month: number; /** null 是只说了哪个月 */ day: number | null }

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NAME = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const TH = "(?:st|nd|rd|th)?";
/** 写在后面的又一天：「28-30」「28、30」。后面跟着钟点、月份的不是 */
const NOT_DAY = "(?!\\d|:\\d|\\s?(?:[月点时年]|[ap]\\.?m)|\\s?[-/.]\\s?\\d)";
const MORE_DAYS = `(?:\\s?[日号])?(?:\\s?\\([^()]{1,8}\\))?((?:\\s?[-–—~、&至到]\\s?\\d{1,2}${NOT_DAY})*)`;
const MORE_ENGLISH = `((?:\\s?(?:[-–—~、&,]|,?\\s?and|to)\\s?\\d{1,2}${TH}${NOT_DAY})*)`;
/** 12.28 元、3.5 万 不是日期 */
const NOT_AMOUNT = "(?!\\s?(?:元|万|亿|%|美元|倍|折|度|分|公里|公斤|km|kg))";

const COMPACT = /(?<!\d)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/g;
const YEAR_FIRST = new RegExp(`(?<!\\d)(?:(\\d{4})\\s?[-/.年]|(\\d{2})\\s?年)\\s?(\\d{1,2})\\s?[-/.月]\\s?(\\d{1,2})(?!\\d)${MORE_DAYS}`, "g");
const MONTH_DAY = new RegExp(`(?<!\\d)(?<!\\d\\s?年\\s?)(?:([去今明])年\\s?)?(\\d{1,2})\\s?月份?\\s?(\\d{1,2})(?!\\d|\\s?(?:[个场人元家万%]|多|余))${MORE_DAYS}`, "g");
/** 冒号前面是数字的是钟点、比分；「时间：12.28」照样认 */
const THREE_NUMBERS = /(?<!\d)(?<!\d\s?:\s?)(?<!\d\s?[-/.])(\d{1,2})\s?([-/.])\s?(\d{1,2})\s?\2\s?(\d{4}|\d{1,2})(?!\d|\s?[-/.]\s?\d)/g;
const TWO_NUMBERS = new RegExp(`(?<!\\d)(?<!\\d\\s?:\\s?)(?<!\\d\\s?[-/.年])(\\d{1,2})\\s?([-/.])\\s?(\\d{1,2})(?!\\d|:\\d|\\s?\\2\\s?\\d|\\s?月)${NOT_AMOUNT}${MORE_DAYS}`, "g");
/** 12.28-12.30 里后面那天 */
const RANGE_END = /(?<!\d)\d{1,2}\s?([./])\s?\d{1,2}\s?[-–—~至到]\s?(\d{1,2})\s?\1\s?(\d{1,2})(?!\d)/g;
const NAME_FIRST = new RegExp(`\\b${NAME}\\.?[\\s-]?(\\d{1,2})${TH}(?!\\d|:\\d)${MORE_ENGLISH}(?:,?\\s?(\\d{4}))?`, "g");
const DAY_FIRST = new RegExp(`(?<!\\d)(?<!\\d\\s?:\\s?)((?:\\d{1,2}${TH}\\s?(?:[-–—~、&,]|,?\\s?and|to)\\s?)*\\d{1,2})${TH}[\\s-]?(?:of\\s)?${NAME}\\b\\.?(?:[\\s,-]{0,2}(\\d{4}))?`, "g");
const MONTH_ONLY = /(?<!\d)(?:(\d{4})\s?年\s?)?(\d{1,2})\s?月|([本当下次上])个?月/g;
/** 前面说过月份，后面只写「30日」 */
const DAY_ONLY = /(?<!\d)(?<!\d\s?月份?\s?)(\d{1,2}(?:\s?(?:\([^()]{1,8}\)\s?)?[-–—~、,/&至到和与及或]\s?\d{1,2})*)\s?(?:日(?!游|票|内)|号(?!线|楼|厅|馆|门|院|台|店|窗|桌|柜|场|房|仓|展(?!出|开|演|映|示)))/g;

const CHINESE = "〇一二三四五六七八九";
function chineseNumber(text: string): string {
  const plain = text.replace(/零/g, "〇").replace(/廿/g, "二十").replace(/卅/g, "三十");
  const digit = (char: string): number => CHINESE.indexOf(char);
  if (!plain.includes("十")) return [...plain].map(digit).join("");
  const [tens = "", ones = ""] = plain.split("十");
  return String((tens === "" ? 1 : digit(tens)) * 10 + (ones === "" ? 0 : digit(ones)));
}

/** 全角变半角，中文数字变数字，连着的空白算一个 */
function plain(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").replace(/號/g, "号")
    // 「12元月票」里的不是一月
    .replace(/(?<![\d百千万]\s?)元月/g, "1月")
    .replace(/[〇零一二三四五六七八九十廿卅]{1,4}(?=\s?[年月日号])|(?<=月\s?)[一二三四五六七八九十廿卅]{1,3}/g, chineseNumber);
}

const daysIn = (text: string | undefined): number[] => (text?.match(/\d{1,2}/g) ?? []).map(Number);
const monthOf = (name: string | undefined): number => MONTHS.indexOf((name ?? "").slice(0, 3)) + 1;

function datesIn(body: string, today: string): Written[] {
  const [thisYear = 0, thisMonth = 1] = today.split("-").map(Number);
  const found: Written[] = [];
  const add = (at: number, year: number | null, month: number, days: readonly (number | null)[]): void => {
    if (month >= 1 && month <= 12) for (const day of days) found.push({ at, year, month, day });
  };
  const full = (year: string | undefined): number | null => (year === undefined ? null : year.length === 2 ? 2000 + Number(year) : Number(year));
  for (const match of body.matchAll(COMPACT)) add(match.index, Number(match[1]), Number(match[2]), [Number(match[3])]);
  for (const match of body.matchAll(YEAR_FIRST)) add(match.index, full(match[1] ?? match[2]), Number(match[3]), [Number(match[4]), ...daysIn(match[5])]);
  for (const match of body.matchAll(MONTH_DAY)) {
    const year = match[1] === undefined ? null : thisYear + "去今明".indexOf(match[1]) - 1;
    add(match.index, year, Number(match[2]), [Number(match[3]), ...daysIn(match[4])]);
  }
  for (const match of body.matchAll(THREE_NUMBERS)) {
    const [first, second] = [Number(match[1]), Number(match[3])];
    const last = match[4] ?? "";
    // 12/28/2026、28/12/2026、26-12-28、27.1.5；也可能是 12-28-30 这样的一段
    if (last.length > 1) {
      add(match.index, full(last), first, [second]);
      add(match.index, full(last), second, [first]);
    }
    if (last.length < 4) {
      add(match.index, 2000 + first, second, [Number(last)]);
      if (match[2] === "-") add(match.index, null, first, [second, Number(last)]);
    }
  }
  for (const match of body.matchAll(TWO_NUMBERS)) {
    const [first, second] = [Number(match[1]), Number(match[3])];
    if (first > 12) add(match.index, null, second, [first]);
    else add(match.index, null, first, [second, ...daysIn(match[4])]);
  }
  for (const match of body.matchAll(RANGE_END)) add(match.index, null, Number(match[2]), [Number(match[3])]);
  for (const match of body.matchAll(NAME_FIRST)) add(match.index, full(match[4]), monthOf(match[1]), [Number(match[2]), ...daysIn(match[3])]);
  for (const match of body.matchAll(DAY_FIRST)) add(match.index, full(match[3]), monthOf(match[2]), daysIn(match[1]));
  for (const match of body.matchAll(MONTH_ONLY)) {
    const step = match[3] === undefined ? null : match[3] === "上" ? -1 : match[3] === "下" || match[3] === "次" ? 1 : 0;
    add(match.index, step === null ? full(match[1]) : null, step === null ? Number(match[2]) : ((thisMonth + step + 11) % 12) + 1, [null]);
  }
  // 说过日期的排在只说月份的后面：同一处两个都认得时，用写得全的那个的年份
  const said = [...found].sort((left, right) => left.at - right.at || Number(left.day !== null) - Number(right.day !== null));
  for (const match of body.matchAll(DAY_ONLY)) {
    const before = said.filter((item) => item.at < match.index).at(-1);
    add(match.index, before?.year ?? null, before?.month ?? thisMonth, daysIn(match[1]));
  }
  return found;
}

/** 原文里写着这一天。没写年份的，要么一年以内，要么那一年在原文里提到过 */
export function dateWritten(text: string, date: string, today: string): boolean {
  const body = plain(text);
  const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
  const near = Date.parse(date) - Date.parse(today) <= 366 * 86_400_000 || new RegExp(`(?<!\\d)${String(year)}(?!\\d)`).test(body);
  return datesIn(body, today).some((item) => item.month === month && item.day === day && (item.year === null ? near : item.year === year));
}
