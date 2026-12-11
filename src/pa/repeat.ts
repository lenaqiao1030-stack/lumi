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
  return week === 0 || week === 6;
}

export function repeatSlots(repeat: Repeat, date: string): string[] {
  if (!DATE.test(date) || !onDay(repeat.days, date)) return [];
  const start = minutes(repeat.from);
  const end = minutes(repeat.to);
  if (start === null || end === null) return [];
  const slots: string[] = [];
  for (let cursor = start; cursor < end; cursor += repeat.everyMinutes) {
    slots.push(formatMinutes(cursor));
  }
  return slots;
}

export function repeatToday(todo: Todo, today: string): RepeatToday {
  const planned = todo.repeat === null ? 0 : repeatSlots(todo.repeat, today).length;
  const logged = todo.repeatLog !== null && todo.repeatLog.date === today ? todo.repeatLog.count : 0;
  if (planned === 0) return { done: 0, planned: 0, state: "off" };
  if (logged >= planned) return { done: logged, planned, state: "achieved" };
  return { done: logged, planned, state: "active" };
}

export function nextRepeatStart(repeat: Repeat, today: string): { date: string; time: string } {
  for (let offset = 1; offset <= 14; offset += 1) {
    const date = addDays(today, offset);
    const time = repeatSlots(repeat, date)[0];
    if (time !== undefined) return { date, time };
  }
  return { date: addDays(today, 1), time: repeat.from };
}

export function repeatSummary(repeat: Repeat): string {
  const interval = repeat.everyMinutes === 30 ? "每 30 分钟" : repeat.everyMinutes === 60 ? "每 1 小时" : "每 2 小时";
  const days = repeat.days === "weekdays" ? "工作日" : repeat.days === "everyday" ? "每天" : "周末";
  return `${interval} · ${repeat.from}\u2013${repeat.to} · ${days}`;
}
