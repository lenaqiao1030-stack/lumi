import type { Goal, Run, Suggestion, Todo } from "../schemas/index.js";
import { dateWritten } from "../assistant/harness/written-dates.js";
import { localDate } from "./clock.js";
import { DEFAULT_RULES } from "./rules.js";

const DAY_MS = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /^(\d{2}):(\d{2})$/;
const CITATION = /\[s\d+\]/g;

const DECISION_KINDS = new Set<Suggestion["kind"]>(["time_change", "overdue", "goal_due"]);

export interface TimeChangeDraft {
  kind: "time_change";
  todoId: string;
  goalId: null;
  materialId: null;
  runId: string;
  headline: string;
  proposedDate: string;
  proposedTime: string | null;
}

export interface Placement {
  status: "shown";
  shownAt: string;
  queuedFor: null;
}

export function clipChars(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

export function shiftDate(isoDate: string, days: number): string | null {
  const match = DATE.exec(isoDate);
  if (match === null) return null;
  const utc = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) + days * DAY_MS);
  const month = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const day = String(utc.getUTCDate()).padStart(2, "0");
  return `${String(utc.getUTCFullYear())}-${month}-${day}`;
}

function weekday(isoDate: string): number | null {
  const match = DATE.exec(isoDate);
  if (match === null) return null;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
}

/** 今天之后的第一个周一。今天是周一则取 7 天后。 */
export function nextMonday(today: string): string | null {
  const day = weekday(today);
  if (day === null) return null;
  const delta = day === 1 ? 7 : (8 - day) % 7;
  return shiftDate(today, delta);
}

export function idleDayCount(lastTouchedAt: string, now: Date): number {
  const touched = new Date(lastTouchedAt);
  if (Number.isNaN(touched.getTime())) return 0;
  const from = localDate(touched);
  const to = localDate(now);
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.round((end - start) / DAY_MS);
}

function headlineFromBody(body: string | null): string | null {
  if (body === null) return null;
  const headline = clipChars(body.replace(CITATION, ""), 40);
  if (Array.from(headline).length === 0) return null;
  return headline;
}

export function alreadyAskedTimeChange(
  suggestions: readonly Suggestion[],
  userId: string,
  todoId: string,
  proposedDate: string | null,
  proposedTime: string | null,
): boolean {
  return suggestions.some(
    (item) =>
      item.userId === userId &&
      item.kind === "time_change" &&
      item.todoId === todoId &&
      item.proposedDate === proposedDate &&
      item.proposedTime === proposedTime &&
      item.status !== "expired",
  );
}

/** 建议改到的时间已经过去了：不再问「要不要改到那天」 */
export function isPastProposal(proposed: { date: string | null; time: string | null }, now: Date): boolean {
  if (proposed.date === null) return false;
  if (proposed.date !== localDate(now)) return proposed.date < localDate(now);
  const at = proposed.time === null ? null : atLocal(proposed.date, proposed.time);
  return at !== null && at < now.getTime();
}

const OTHER_MOVED = "这件事的时间改了";

export function buildTimeChangeDraft(todo: Todo, run: Run, now: Date, change = run.timeChange, linked = true): TimeChangeDraft | null {
  if (run.status !== "ok" || change === null || run.userId !== todo.userId) return null;
  if (todo.status !== "open" || todo.kind !== "once") return null;
  if (todo.date === change.date && todo.time === change.time) return null;
  if (isPastProposal(change, now)) return null;
  const found = headlineFromBody(run.body);
  if (found === null) return null;
  // 别的待办：看得到的那半句里没有它的新日期，说的就是另一件事
  const headline = linked || dateWritten(found, change.date, localDate(now)) ? found : OTHER_MOVED;
  return {
    kind: "time_change",
    todoId: todo.id,
    goalId: null,
    materialId: null,
    runId: run.id,
    headline,
    proposedDate: change.date,
    proposedTime: change.time,
  };
}

/** 同一件待办查到几个新时间，合成一张卡：早的在前 */
export function sameTodoTimes(card: Suggestion, cards: readonly Suggestion[]): Suggestion[] {
  if (card.kind !== "time_change") return [card];
  const at = (item: Suggestion): string => `${item.proposedDate ?? ""} ${item.proposedTime ?? ""}`;
  return cards.filter((item) => item.kind === "time_change" && item.todoId === card.todoId).sort((left, right) => (at(left) < at(right) ? -1 : 1));
}

/** 要你定的有几件；合成一张卡的算一件 */
export function countDecisions(cards: readonly Suggestion[]): number {
  return cards.filter((card) => DECISION_KINDS.has(card.kind) && sameTodoTimes(card, cards)[0] === card).length;
}

function atLocal(date: string, time: string): number | null {
  const day = DATE.exec(date);
  const clock = CLOCK.exec(time);
  if (day === null || clock === null) return null;
  return new Date(
    Number(day[1]),
    Number(day[2]) - 1,
    Number(day[3]),
    Number(clock[1]),
    Number(clock[2]),
    0,
    0,
  ).getTime();
}

/** 该问的当场问。一天有几件都不拦,事情多时靠排先后 */
export function askNow(now: Date): Placement {
  return { status: "shown", shownAt: now.toISOString(), queuedFor: null };
}

interface Span {
  start: number;
  end: number;
}

/** 有具体时间的是一个时刻,只有日期的是一整天 */
function spanOf(date: string | null, time: string | null): Span | null {
  if (date === null) return null;
  const start = atLocal(date, time ?? "00:00");
  if (start === null) return null;
  if (time !== null) return { start, end: start };
  const next = shiftDate(date, 1);
  return { start, end: next === null ? start : (startOfLocalDay(next) ?? start) };
}

/**
 * 受影响的时间离现在多远,越近越急。
 * 取现在的时间和建议的新时间里较早的那个;改期的事,原来的时间已经过去就只看新时间。
 */
function distance(card: Suggestion, todo: Pick<Todo, "date" | "time"> | undefined, nowMs: number): number {
  const proposed = spanOf(card.proposedDate, card.proposedTime);
  let current = todo === undefined ? null : spanOf(todo.date, todo.time);
  if (card.kind === "time_change" && proposed !== null && current !== null && current.end < nowMs) current = null;
  const span = current !== null && (proposed === null || current.start <= proposed.start) ? current : proposed;
  if (span === null) return Number.POSITIVE_INFINITY;
  return Math.max(0, span.start - nowMs, nowMs - span.end);
}

export function trimCandidates(todos: readonly Todo[], userId: string, now: Date, idleDays: number): Todo[] {
  const cutoff = now.getTime() - idleDays * DAY_MS;
  return todos.filter((todo) => {
    if (todo.userId !== userId || todo.status !== "open" || todo.kind !== "once") return false;
    if (todo.date !== null || todo.trimAsked) return false;
    const touched = new Date(todo.lastTouchedAt).getTime();
    return !Number.isNaN(touched) && touched < cutoff;
  });
}

function kindRank(kind: Suggestion["kind"]): number {
  if (kind === "time_change") return 0;
  if (kind === "overdue") return 1;
  if (kind === "goal_due") return 2;
  if (kind === "ready") return 3;
  return 4;
}

/** queued 是旧版本留下的「排到第二天」:现在不排了,打开就显示 */
function onBoard(item: Suggestion): boolean {
  return item.status === "shown" || item.status === "queued";
}

function startOfLocalDay(isoDate: string): number | null {
  const match = DATE.exec(isoDate);
  if (match === null) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0, 0).getTime();
}

function readyVisible(item: Suggestion, today: string, now: Date | undefined): boolean {
  if (item.status !== "shown" || item.shownAt === null) return false;
  const shown = new Date(item.shownAt).getTime();
  if (Number.isNaN(shown)) return false;
  const limit = DEFAULT_RULES.ready.autoHideHours * 3_600_000;
  if (now !== undefined) return now.getTime() - shown <= limit;
  const start = startOfLocalDay(today);
  return start !== null && shown >= start;
}

export function visibleSuggestions(
  suggestions: readonly Suggestion[],
  todos: readonly Todo[],
  userId: string,
  today: string,
  now?: Date,
  goals?: readonly Goal[],
): Suggestion[] {
  const open = new Set(
    todos.filter((todo) => todo.userId === userId && todo.status === "open").map((todo) => todo.id),
  );
  const past = new Set(todos.filter((todo) => todo.date !== null && todo.date < today).map((todo) => todo.id));
  const activeGoals = new Set(
    (goals ?? []).filter((goal) => goal.userId === userId && goal.status === "active").map((goal) => goal.id),
  );
  const dueGoals = new Map(
    (goals ?? []).filter((goal) => activeGoals.has(goal.id) && goal.deadline !== null && goal.deadline <= today).map((goal) => [goal.id, { date: goal.deadline, time: null }]),
  );
  const nowMs = now?.getTime() ?? startOfLocalDay(today) ?? 0;
  const own = new Map(todos.filter((todo) => todo.userId === userId).map((todo) => [todo.id, todo]));
  const far = (item: Suggestion): number => (DECISION_KINDS.has(item.kind) ? distance(item, dueGoals.get(item.goalId ?? "") ?? own.get(item.todoId ?? ""), nowMs) : 0);
  return suggestions
    .filter((item) => {
      if (item.userId !== userId) return false;
      if (item.kind === "ready" && item.todoId === null && item.goalId !== null) {
        if (!activeGoals.has(item.goalId)) return false;
        return readyVisible(item, today, now);
      }
      if (item.kind === "goal_due") return item.goalId !== null && dueGoals.has(item.goalId) && onBoard(item);
      if (item.todoId === null || !open.has(item.todoId)) return false;
      if (item.kind === "ready") return readyVisible(item, today, now);
      if (item.kind === "time_change" && item.proposedDate !== null && (now === undefined ? item.proposedDate < today : isPastProposal({ date: item.proposedDate, time: item.proposedTime }, now))) return false;
      if (item.kind === "overdue" && !past.has(item.todoId)) return false;
      return onBoard(item);
    })
    .sort((left, right) => {
      // 要你定的在前,越急越前;一样急时时间变更在过期前面,再看谁新
      const decision = Number(DECISION_KINDS.has(right.kind)) - Number(DECISION_KINDS.has(left.kind));
      if (decision !== 0) return decision;
      const [a, b] = [far(left), far(right)];
      if (a !== b) return a < b ? -1 : 1;
      const rank = kindRank(left.kind) - kindRank(right.kind);
      if (rank !== 0) return rank;
      if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
      if (left.id === right.id) return 0;
      return left.id < right.id ? 1 : -1;
    });
}
