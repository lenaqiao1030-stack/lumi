import type { DraftRepeat } from "../schemas/chat.js";
import type { Todo } from "../schemas/index.js";

type Repeat = NonNullable<Todo["repeat"]>;

export interface RepeatToday {
  done: number;
  planned: number;
  state: "active" | "achieved" | "off";
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function utcMidnight(isoDate: string): number {
  const match = DATE.exec(isoDate);
  const year = Number(match?.[1]);
  const month = Number(match?.[2]);
  const day = Number(match?.[3]);
  return Date.UTC(year, month - 1, day);
}

function weekIndex(isoDate: string): number {
  return new Date(utcMidnight(isoDate)).getUTCDay();
}

function addDays(isoDate: string, days: number): string {
  const next = new Date(utcMidnight(isoDate) + days * 86_400_000);
  const month = String(next.getUTCMonth() + 1).padStart(2, "0");
  const day = String(next.getUTCDate()).padStart(2, "0");
  return `${next.getUTCFullYear()}-${month}-${day}`;
}

function minutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (match === null) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function formatMinutes(total: number): string {
  const hour = Math.floor(total / 60);
  const minute = total % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function onDay(days: Repeat["days"], isoDate: string): boolean {
  const week = weekIndex(isoDate);
  if (days === "everyday") return true;
  if (days === "weekdays") return week >= 1 && week <= 5;
  if (days === "weekends") return week === 0 || week === 6;
  return days.includes(week === 0 ? 7 : week);
}

/**
 * 一天一次用原来的字段表示：每 120 分钟、从 22:00 到 22:01，一天只有一个时点。
 * 不定钟点写成每 30 分钟、从 00:00 到 00:01：算一天一次，但不到点提醒。
 */
const NO_CLOCK: Omit<Repeat, "days"> = { everyMinutes: 30, from: "00:00", to: "00:01" };
/** 一天的最后一分钟没有「下一分钟」，每天一次最晚到 23:58 */
const LAST_DAILY = 23 * 60 + 58;

/** 一天一次、没说几点 */
export function isAnytime(repeat: Repeat): boolean {
  return repeat.everyMinutes === NO_CLOCK.everyMinutes && repeat.from === NO_CLOCK.from && repeat.to === NO_CLOCK.to;
}

export function isOnceADay(repeat: Repeat): boolean {
  return isAnytime(repeat) || (repeat.everyMinutes === 120 && minutes(repeat.to) === (minutes(repeat.from) ?? 0) + 1);
}

function daysOf(days: readonly number[]): Repeat["days"] {
  const sorted = [...new Set(days)].sort((left, right) => left - right);
  const key = sorted.join("");
  return key === "1234567" ? "everyday" : key === "12345" ? "weekdays" : key === "67" ? "weekends" : sorted;
}

export function dayNumbers(days: Repeat["days"]): number[] {
  if (days === "everyday") return [1, 2, 3, 4, 5, 6, 7];
  if (days === "weekdays") return [1, 2, 3, 4, 5];
  return days === "weekends" ? [6, 7] : [...days];
}

export function onceADay(days: readonly number[], time: string | null): Repeat {
  if (time === null) return { ...NO_CLOCK, days: daysOf(days) };
  const from = Math.min(minutes(time) ?? 0, LAST_DAILY);
  return { everyMinutes: 120, from: formatMinutes(from), to: formatMinutes(from + 1), days: daysOf(days) };
}

/** 复述卡上的重复 → 存的规则。一天几次却没说从几点到几点，先按 09:00 到 18:00，由调用方说明 */
export function repeatOf(draft: DraftRepeat, time: string | null): { repeat: Repeat; guessed: boolean } {
  if (draft.everyMinutes === null) return { repeat: onceADay(draft.days, time), guessed: false };
  const from = time ?? "09:00";
  const to = draft.to !== null && draft.to > from ? draft.to : from < "18:00" ? "18:00" : "23:59";
  const late = from >= "23:59";
  return {
    repeat: { everyMinutes: draft.everyMinutes, from: late ? "23:58" : from, to, days: daysOf(draft.days) },
    guessed: time === null || draft.to === null || draft.to <= from,
  };
}

/** 存的规则 → 复述卡上的写法 */
export function draftOf(repeat: Repeat): { draft: DraftRepeat; time: string | null } {
  const once = isOnceADay(repeat);
  return {
    draft: { days: dayNumbers(repeat.days), everyMinutes: once ? null : repeat.everyMinutes, to: once ? null : repeat.to },
    time: isAnytime(repeat) ? null : repeat.from,
  };
}

/** 到点提醒的时刻；不定钟点的没有 */
export function repeatSlots(repeat: Repeat, date: string): string[] {
  if (isAnytime(repeat) || !DATE.test(date) || !onDay(repeat.days, date)) return [];
  const start = minutes(repeat.from);
  const end = minutes(repeat.to);
  if (start === null || end === null) return [];
  const slots: string[] = [];
  for (let cursor = start; cursor < end; cursor += repeat.everyMinutes) {
    slots.push(formatMinutes(cursor));
  }
  return slots;
}

/** 这一天要做几次 */
export function repeatTimes(repeat: Repeat, date: string): number {
  return isAnytime(repeat) ? Number(DATE.test(date) && onDay(repeat.days, date)) : repeatSlots(repeat, date).length;
}

export function repeatToday(todo: Todo, today: string): RepeatToday {
  const planned = todo.repeat === null ? 0 : repeatTimes(todo.repeat, today);
  const logged = todo.repeatLog !== null && todo.repeatLog.date === today ? todo.repeatLog.count : 0;
  if (planned === 0) return { done: 0, planned: 0, state: "off" };
  if (logged >= planned) return { done: logged, planned, state: "achieved" };
  return { done: logged, planned, state: "active" };
}

/** 今天以后，下一次从哪天几点开始；不定钟点时 time 是空的 */
export function nextRepeatStart(repeat: Repeat, today: string): { date: string; time: string } {
  for (let offset = 1; offset <= 14; offset += 1) {
    const date = addDays(today, offset);
    if (repeatTimes(repeat, date) > 0) return { date, time: repeatSlots(repeat, date)[0] ?? "" };
  }
  return { date: addDays(today, 1), time: isAnytime(repeat) ? "" : repeat.from };
}

/** 下一次提醒：今天还没到的先算今天。不定钟点的不提醒 */
export function nextRepeatRemind(repeat: Repeat, today: string, clock: string): { date: string; time: string } | null {
  if (isAnytime(repeat)) return null;
  const time = repeatSlots(repeat, today).find((slot) => slot > clock);
  return time === undefined ? nextRepeatStart(repeat, today) : { date: today, time };
}

const WEEK = ["一", "二", "三", "四", "五", "六", "日"] as const;

function daysText(days: Repeat["days"]): string {
  if (days === "weekdays") return "工作日";
  if (days === "everyday") return "每天";
  if (days === "weekends") return "周末";
  return "每周" + days.map((day) => WEEK[day - 1] ?? "").join("、");
}

export function repeatSummary(repeat: Repeat): string {
  const days = daysText(repeat.days);
  if (isAnytime(repeat)) return days;
  if (isOnceADay(repeat)) return `${days} ${repeat.from}`;
  const interval = repeat.everyMinutes === 30 ? "每 30 分钟" : repeat.everyMinutes === 60 ? "每 1 小时" : "每 2 小时";
  return `${interval} · ${repeat.from}\u2013${repeat.to} · ${days}`;
}
