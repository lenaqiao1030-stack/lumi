import type { Goal, Run, Suggestion, Todo } from "../schemas/index.js";
import { localDate } from "./clock.js";
import { DEFAULT_RULES, type Rules } from "./rules.js";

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

export interface DecisionDraft {
  kind: Suggestion["kind"];
  proposedDate: string | null;
  proposedTime: string | null;
}

export interface Placement {
  status: "shown" | "queued";
  shownAt: string | null;
  queuedFor: string | null;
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

export function buildTimeChangeDraft(todo: Todo, run: Run, now: Date): TimeChangeDraft | null {
  if (run.status !== "ok" || run.timeChange === null || run.userId !== todo.userId) return null;
  if (todo.status !== "open" || todo.kind !== "once") return null;
  if (todo.date === run.timeChange.date && todo.time === run.timeChange.time) return null;
  if (isPastProposal(run.timeChange, now)) return null;
  const headline = headlineFromBody(run.body);
  if (headline === null) return null;
  return {
    kind: "time_change",
    todoId: todo.id,
    goalId: null,
    materialId: null,
    runId: run.id,
    headline,
    proposedDate: run.timeChange.date,
    proposedTime: run.timeChange.time,
  };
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

function scheduleInstant(date: string | null, time: string | null): number | null {
  if (date === null) return null;
  return atLocal(date, time ?? "00:00");
}

function earlierInstant(todo: Pick<Todo, "date" | "time">, draft: DecisionDraft): number | null {
  const current = scheduleInstant(todo.date, todo.time);
  const proposed = scheduleInstant(draft.proposedDate, draft.proposedTime);
  if (current === null) return proposed;
  if (proposed === null) return current;
  return Math.min(current, proposed);
}

function shownToday(item: Suggestion, userId: string, today: string): boolean {
  if (item.userId !== userId || !DECISION_KINDS.has(item.kind)) return false;
  if (item.status === "shown" && item.shownAt !== null) {
    const at = new Date(item.shownAt);
    return !Number.isNaN(at.getTime()) && localDate(at) === today;
  }
  return item.status === "queued" && item.queuedFor === today;
}

function shownNow(now: Date): Placement {
  return { status: "shown", shownAt: now.toISOString(), queuedFor: null };
}

export function placeDecision(
  draft: DecisionDraft,
  suggestions: readonly Suggestion[],
  todo: Pick<Todo, "userId" | "date" | "time">,
  now: Date,
  rules: Pick<Rules, "decide">,
): Placement {
  if (!DECISION_KINDS.has(draft.kind)) return shownNow(now);
  const earlier = earlierInstant(todo, draft);
  const limit = rules.decide.urgentHours * 3_600_000;
  if (earlier !== null && Math.abs(earlier - now.getTime()) <= limit) return shownNow(now);
  const today = localDate(now);
  const used = suggestions.filter((item) => shownToday(item, todo.userId, today)).length;
  if (used < rules.decide.dailyMax) return shownNow(now);
  return { status: "queued", shownAt: null, queuedFor: shiftDate(today, 1) };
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

function onBoard(item: Suggestion, today: string): boolean {
  if (item.status === "shown") return true;
  return item.status === "queued" && item.queuedFor !== null && item.queuedFor <= today;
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
  return suggestions
    .filter((item) => {
      if (item.userId !== userId) return false;
      if (item.kind === "ready" && item.todoId === null && item.goalId !== null) {
        if (!activeGoals.has(item.goalId)) return false;
        return readyVisible(item, today, now);
      }
      if (item.todoId === null || !open.has(item.todoId)) return false;
      if (item.kind === "ready") return readyVisible(item, today, now);
      if (item.kind === "time_change" && item.proposedDate !== null && (now === undefined ? item.proposedDate < today : isPastProposal({ date: item.proposedDate, time: item.proposedTime }, now))) return false;
      if (item.kind === "overdue" && !past.has(item.todoId)) return false;
      return onBoard(item, today);
    })
    .sort((left, right) => {
      const rank = kindRank(left.kind) - kindRank(right.kind);
      if (rank !== 0) return rank;
      if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
      if (left.id === right.id) return 0;
      return left.id < right.id ? 1 : -1;
    });
}
