import type { Run, Suggestion, Todo } from "../schemas/index.js";
import { clipChars, isPastProposal, placeDecision, shiftDate } from "./attention.js";
import { localDate } from "./clock.js";
import type { Rules } from "./rules.js";

/** 要你定的事怎么算出来:过期、撞期、回放。都是纯函数,不用模型,也不存算得出来的字。 */

const FOLLOW_DAYS = 7;
const CLASH_MINUTES = 60;
const TITLE_MAX = 60;
const REPLAY_MARK = "（回放）";
const NO_REPLAY = /(没有|不提供|不支持|暂无|无)[^，。；、]{0,4}(回放|录像)/;

function localMs(date: string, time: string | null): number {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = (time ?? "00:00").split(":").map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1, hour ?? 0, minute ?? 0).getTime();
}

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];

/** 今天前后说「昨天/今天/明天」,往后 6 天内说周几,再远说几月几日 */
export function nearLabel(date: string, time: string | null, now: Date): string {
  const [year, month, day] = date.split("-").map(Number);
  const at = new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((at.getTime() - from.getTime()) / 86_400_000);
  const names: Record<number, string> = { [-1]: "昨天", 0: "今天", 1: "明天" };
  const text = names[days] ?? (days > 1 && days < 7 ? "周" + (WEEK[at.getDay()] ?? "") : `${String(month)}月${String(day)}日`);
  return time === null || time.length === 0 ? text : `${text} ${time}`;
}

/** 从什么时候起算「过期满 N 天」。只有日期的,从那天之后第 N 天的零点算起 */
export function overdueFrom(todo: Pick<Todo, "date" | "time">, askAfterDays: number): number | null {
  if (todo.date === null) return null;
  const date = shiftDate(todo.date, askAfterDays);
  return date === null ? null : localMs(date, todo.time);
}

export function isOverdue(todo: Todo, now: Date, askAfterDays: number): boolean {
  if (todo.status !== "open" || todo.kind !== "once") return false;
  const from = overdueFrom(todo, askAfterDays);
  return from !== null && from <= now.getTime();
}

export interface OverduePlan {
  /** 建议改到哪天 */
  date: string;
  /** 同一个目标下,7 天内最近的另一件 */
  next: Todo | null;
}

export function overduePlan(todo: Todo, todos: readonly Todo[], now: Date): OverduePlan {
  const today = localDate(now);
  const last = shiftDate(today, FOLLOW_DAYS) ?? today;
  const next =
    todo.goalId === null
      ? undefined
      : todos
          .filter(
            (item) =>
              item.userId === todo.userId &&
              item.id !== todo.id &&
              item.goalId === todo.goalId &&
              item.status === "open" &&
              item.kind === "once" &&
              item.date !== null &&
              item.date > today &&
              item.date <= last,
          )
          .sort((left, right) => localMs(left.date ?? "", left.time) - localMs(right.date ?? "", right.time) || (left.id < right.id ? -1 : 1))[0];
  if (next !== undefined) return { date: today, next };
  return { date: shiftDate(today, 1) ?? today, next: null };
}

/** 新时间和你另一条有具体时间的待办撞在一起;有几条时取最近的 */
export function clashOf(card: Suggestion, todos: readonly Todo[]): Todo | null {
  if (card.kind !== "time_change" || card.proposedDate === null || card.proposedTime === null) return null;
  const at = localMs(card.proposedDate, card.proposedTime);
  const gap = (todo: Todo): number => Math.abs(localMs(card.proposedDate ?? "", todo.time) - at);
  const found = todos
    .filter(
      (todo) =>
        todo.userId === card.userId &&
        todo.id !== card.todoId &&
        todo.status === "open" &&
        todo.kind === "once" &&
        todo.date === card.proposedDate &&
        todo.time !== null &&
        gap(todo) < CLASH_MINUTES * 60_000,
    )
    .sort((left, right) => gap(left) - gap(right) || (left.id < right.id ? -1 : 1));
  return found[0] ?? null;
}

/** 来源里明确写了有回放才算 */
export function hasReplay(run: Run | undefined): boolean {
  if (run === undefined) return false;
  const text = [run.body ?? "", ...run.sources.map((source) => source.title)].join("。");
  return /回放|录像/.test(text) && !NO_REPLAY.test(text);
}

export function replayTitle(title: string): string {
  if (title.endsWith(REPLAY_MARK)) return title;
  return clipChars(title, TITLE_MAX - Array.from(REPLAY_MARK).length) + REPLAY_MARK;
}

export type OverdueDraft = Omit<Suggestion, "id">;

/** 这一轮要问的过期待办;同一个到期时间问过就不再问 */
export function overdueDrafts(input: {
  todos: readonly Todo[];
  suggestions: readonly Suggestion[];
  userId: string;
  now: Date;
  rules: Pick<Rules, "decide" | "overdue">;
}): OverdueDraft[] {
  const { todos, userId, now, rules } = input;
  const placedSoFar = [...input.suggestions];
  const drafts: OverdueDraft[] = [];
  const own = todos.filter((todo) => todo.userId === userId && isOverdue(todo, now, rules.overdue.askAfterDays));
  own.sort((left, right) => localMs(left.date ?? "", left.time) - localMs(right.date ?? "", right.time) || left.order - right.order);
  for (const todo of own) {
    const from = overdueFrom(todo, rules.overdue.askAfterDays) ?? 0;
    const mine = input.suggestions.filter((item) => item.userId === userId && item.todoId === todo.id);
    // 时间变更还没回答:它带着新日期,比「过期了」更有用。新日期也过去了就不算
    if (mine.some((item) => item.kind === "time_change" && (item.status === "shown" || item.status === "queued") && !isPastProposal({ date: item.proposedDate, time: item.proposedTime }, now))) continue;
    if (mine.some((item) => item.kind === "overdue" && Date.parse(item.createdAt) >= from)) continue;
    const plan = overduePlan(todo, todos, now);
    const placed = placeDecision({ kind: "overdue", proposedDate: plan.date, proposedTime: null }, placedSoFar, todo, now, rules);
    const draft: OverdueDraft = {
      userId,
      kind: "overdue",
      todoId: todo.id,
      goalId: null,
      materialId: null,
      runId: null,
      headline: clipChars(todo.title, 40),
      proposedDate: plan.date,
      proposedTime: null,
      ...placed,
      resolution: null,
      createdAt: now.toISOString(),
      resolvedAt: null,
    };
    drafts.push(draft);
    placedSoFar.push({ ...draft, id: `s_${String(drafts.length).padStart(12, "0")}` });
  }
  return drafts;
}

