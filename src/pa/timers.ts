import { defaultSettings, type Goal, type Material, type SettingsFile, type Todo, type Watch } from "../schemas/index.js";
import type { TimerKind } from "../schemas/pa.js";
import { localDate } from "./clock.js";
import { isScheduledBriefTodo, isScheduledListGoal } from "./material.js";
import { repeatSlots } from "./repeat.js";
import type { Rules } from "./rules.js";

export interface DuePoint {
  kind: TimerKind;
  targetId: string | null;
  scheduledFor: string;
}

export interface TimerData {
  todos: Todo[];
  goals: Goal[];
  watches: Watch[];
  settings: SettingsFile;
  materials?: readonly Material[];
}

export interface TimerSource {
  kind: TimerKind;
  due(data: TimerData, fromMs: number, toMs: number, rules: Rules): DuePoint[];
}

export interface ScanCursor {
  ms: number | null;
}

export interface ScannerContext {
  sources: readonly TimerSource[];
  readData: () => TimerData;
  rules: Rules;
  nowMs: () => number;
  enqueue: (point: DuePoint) => void;
  kick: () => void;
  cursor: ScanCursor;
  schedule?: (run: () => void, seconds: number) => { stop(): void };
}

const DAY = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /^(\d{2}):(\d{2})$/;

function shiftDays(date: string, days: number): string | null {
  const match = DATE.exec(date);
  if (match === null) return null;
  const utc = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) + days * DAY);
  const month = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const day = String(utc.getUTCDate()).padStart(2, "0");
  return `${utc.getUTCFullYear()}-${month}-${day}`;
}

function atLocal(date: string, time: string): number | null {
  const day = DATE.exec(date);
  const clock = CLOCK.exec(time);
  if (day === null || clock === null) return null;
  return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), Number(clock[1]), Number(clock[2]), 0, 0).getTime();
}

/** 今天的这个钟点；钟点不合法时为 null */
export function slotToday(now: Date, time: string): number | null {
  return atLocal(localDate(now), time);
}

function remindInstant(todo: Todo): number | null {
  if (todo.status !== "open" || todo.kind !== "once" || todo.date === null || todo.remind === "none") return null;
  if (todo.remind === "same_day_0800") return atLocal(todo.date, "08:00");
  if (todo.remind === "prev_day_2000") {
    const prev = shiftDays(todo.date, -1);
    return prev === null ? null : atLocal(prev, "20:00");
  }
  if (todo.time === null) return atLocal(todo.date, "08:00");
  const at = atLocal(todo.date, todo.time);
  return at === null ? null : at - 60 * 60 * 1000;
}

function datesBetween(fromMs: number, toMs: number): string[] {
  if (toMs < fromMs) return [];
  const dates: string[] = [];
  let cursor: string | null = localDate(new Date(fromMs));
  const end = localDate(new Date(toMs));
  for (let guard = 0; guard < 40 && cursor !== null; guard += 1) {
    dates.push(cursor);
    if (cursor === end) break;
    cursor = shiftDays(cursor, 1);
  }
  return dates;
}

function byTime(left: DuePoint, right: DuePoint): number {
  if (left.scheduledFor < right.scheduledFor) return -1;
  if (left.scheduledFor > right.scheduledFor) return 1;
  if (left.kind < right.kind) return -1;
  if (left.kind > right.kind) return 1;
  return 0;
}

function pointsInWindow(todo: Todo, fromMs: number, toMs: number, at: number | null, kind: "remind" | "repeat"): DuePoint[] {
  if (at === null || at <= fromMs || at > toMs) return [];
  return [{ kind, targetId: todo.id, scheduledFor: new Date(at).toISOString() }];
}

export const remindSource: TimerSource = {
  kind: "remind",
  due(data, fromMs, toMs) {
    return data.todos
      .flatMap((todo) => pointsInWindow(todo, fromMs, toMs, remindInstant(todo), "remind"))
      .sort(byTime);
  },
};

export const repeatSource: TimerSource = {
  kind: "repeat",
  due(data, fromMs, toMs) {
    const points: DuePoint[] = [];
    for (const todo of data.todos) {
      if (todo.status !== "open" || todo.kind !== "repeat" || todo.repeat === null) continue;
      for (const date of datesBetween(fromMs, toMs)) {
        for (const slot of repeatSlots(todo.repeat, date)) {
          points.push(...pointsInWindow(todo, fromMs, toMs, atLocal(date, slot), "repeat"));
        }
      }
    }
    return points.sort(byTime);
  },
};

export const watchSource: TimerSource = {
  kind: "watch",
  due(data, fromMs, toMs) {
    const points: DuePoint[] = [];
    for (const watch of data.watches) {
      if (watch.status !== "active" || watch.nextCheckAt === null) continue;
      const at = new Date(watch.nextCheckAt).getTime();
      if (Number.isNaN(at) || at <= fromMs || at > toMs) continue;
      points.push({ kind: "watch", targetId: watch.id, scheduledFor: watch.nextCheckAt });
    }
    return points.sort(byTime);
  },
};

export const briefSource: TimerSource = {
  kind: "brief",
  due(data, fromMs, toMs, rules) {
    const materials = data.materials ?? [];
    const points: DuePoint[] = [];
    for (const todo of data.todos) {
      if (!isScheduledBriefTodo(todo, data.watches, materials) || todo.date === null) continue;
      const start = shiftDays(todo.date, -rules.brief.daysBefore);
      if (start === null) continue;
      for (const date of datesBetween(fromMs, toMs)) {
        if (date < start || date > todo.date) continue;
        const at = atLocal(date, rules.watch.checkAt);
        if (at === null || at <= fromMs || at > toMs) continue;
        points.push({ kind: "brief", targetId: todo.id, scheduledFor: new Date(at).toISOString() });
      }
    }
    return points.sort(byTime);
  },
};

export const listSource: TimerSource = {
  kind: "list",
  due(data, fromMs, toMs, rules) {
    const materials = data.materials ?? [];
    const points: DuePoint[] = [];
    for (const goal of data.goals) {
      for (const date of datesBetween(fromMs, toMs)) {
        const at = atLocal(date, rules.list.at);
        if (at === null || at <= fromMs || at > toMs) continue;
        if (!isScheduledListGoal(goal, data.watches, materials, at)) continue;
        points.push({ kind: "list", targetId: goal.id, scheduledFor: new Date(at).toISOString() });
      }
    }
    return points.sort(byTime);
  },
};

function daily(kind: "trim" | "overdue", at: (rules: Rules) => string): TimerSource {
  return {
    kind,
    due(_data, fromMs, toMs, rules) {
      return datesBetween(fromMs, toMs).flatMap((date) => {
        const ms = atLocal(date, at(rules));
        return ms === null || ms <= fromMs || ms > toMs ? [] : [{ kind, targetId: null, scheduledFor: new Date(ms).toISOString() }];
      });
    },
  };
}

export const trimSource: TimerSource = daily("trim", (rules) => rules.watch.checkAt);
export const overdueSource: TimerSource = daily("overdue", (rules) => rules.overdue.at);

function briefingTime(data: TimerData): string {
  const time = data.settings?.briefing?.time;
  if (time === undefined || time.length === 0) return defaultSettings().briefing.time;
  return time;
}

export const briefingSource: TimerSource = {
  kind: "briefing",
  due(data, fromMs, toMs) {
    const time = briefingTime(data);
    const points: DuePoint[] = [];
    for (const date of datesBetween(fromMs, toMs)) {
      const at = atLocal(date, time);
      if (at === null || at <= fromMs || at > toMs) continue;
      points.push({ kind: "briefing", targetId: null, scheduledFor: new Date(at).toISOString() });
    }
    return points.sort(byTime);
  },
};

export const reminderSources: readonly TimerSource[] = [remindSource, repeatSource];

export function duePoints(
  sources: readonly TimerSource[],
  data: TimerData,
  fromMs: number,
  toMs: number,
  rules: Rules,
): DuePoint[] {
  return sources.flatMap((source) => source.due(data, fromMs, toMs, rules)).sort(byTime);
}

function defaultSchedule(run: () => void, seconds: number): { stop(): void } {
  const timer = setInterval(run, seconds * 1000);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}

export function createScanner(ctx: ScannerContext): { start(): void; stop(): void; scanOnce(): void } {
  let started = false;
  let timer: { stop(): void } | null = null;

  function scanOnce(): void {
    const now = ctx.nowMs();
    const from = ctx.cursor.ms ?? now;
    const staleBefore = now - ctx.rules.timers.scanSeconds * 2 * 1000;
    const points = duePoints(ctx.sources, ctx.readData(), from, now, ctx.rules);
    for (const point of points) {
      if (new Date(point.scheduledFor).getTime() < staleBefore) continue;
      ctx.enqueue(point);
    }
    ctx.cursor.ms = now;
    ctx.kick();
  }

  function start(): void {
    if (started) return;
    started = true;
    // 游标放在现在。若回看两个扫描间隔,启动当刻就会把 AC-3 的 10:00 到点补进窗口。
    if (ctx.cursor.ms === null) ctx.cursor.ms = ctx.nowMs();
    timer = (ctx.schedule ?? defaultSchedule)(() => {
      scanOnce();
    }, ctx.rules.timers.scanSeconds);
  }

  function stop(): void {
    started = false;
    timer?.stop();
    timer = null;
  }

  return { start, stop, scanOnce };
}
