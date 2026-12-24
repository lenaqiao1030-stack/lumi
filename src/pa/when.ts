import { localDate } from "./clock.js";

const WEEK = ["日", "一", "二", "三", "四", "五", "六"] as const;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 全站同一个日期写法：今天、明天照说；其他写「12月30日 周三」，不是今年的带上年份；有钟点接在后面 */
export function whenText(date: string, time: string | null, today: string): string {
  const match = DATE.exec(date);
  if (match === null) return date;
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const days = Math.round((at - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const year = date.slice(0, 4) === today.slice(0, 4) ? "" : `${String(Number(match[1]))}年`;
  const far = `${year}${String(Number(match[2]))}月${String(Number(match[3]))}日 周${WEEK[new Date(at).getUTCDay()] ?? "日"}`;
  const text = days === 0 ? "今天" : days === 1 ? "明天" : far;
  return time === null || time === "" ? text : `${text} ${time}`;
}

export function nearLabel(date: string, time: string | null, now: Date): string {
  return whenText(date, time, localDate(now));
}
