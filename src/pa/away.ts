import { defaultSettings, type Goal, type Notice, type Suggestion, type Todo } from "../schemas/index.js";
import { trimCandidates } from "./attention.js";
import { localDate } from "./clock.js";
import { overdueDrafts } from "./decide.js";
import { nearLabel } from "./when.js";
import { goalsDue } from "./goal-due.js";
import { repeatToday } from "./repeat.js";
import { DEFAULT_RULES, type Rules } from "./rules.js";
import { remindSource, repeatSource, type DuePoint, type TimerSource } from "./timers.js";
import { timeLabel } from "./todos.js";

/**
 * 真实版:Lumi 一直开着,不在的是人。到点时人不在,回来还要看得到。
 * 只看数据里现在是什么样、问过没有,不看到点那一刻谁开着页面。都是纯函数,不用模型。
 */

/** 过了这么久,就写明是几点提醒过的 */
const LATE_MS = 5 * 60_000;

export interface AwayData {
  todos: readonly Todo[];
  goals: readonly Goal[];
  suggestions: readonly Suggestion[];
}

export interface Owed {
  /** 同一次会话里排过一次就不再排;跨会话靠事件编号和问过的记录 */
  key: string;
  point: DuePoint;
}

function firesIn(source: TimerSource, todo: Todo, fromMs: number, toMs: number): DuePoint[] {
  return source.due({ todos: [todo], goals: [], watches: [], settings: defaultSettings() }, fromMs, toMs, DEFAULT_RULES);
}

/** 事情本身过去了没有。准时提醒的事,到点才刚开始,当天都不算过去;只有日期的,过了那天才算 */
function isPast(todo: Todo, remindedMs: number, now: Date): boolean {
  if (todo.date === null) return true;
  const today = localDate(now);
  if (todo.date !== today) return todo.date < today;
  if (todo.time === null) return false;
  const [hour, minute] = todo.time.split(":").map(Number);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute).getTime();
  return remindedMs < start && start <= now.getTime();
}

function hhmm(at: Date): string {
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/** 该提醒的那一次:最后一次改动之后、到现在为止。刚建或刚改的事,更早的时间不算错过 */
function reminderOwed(todo: Todo, now: Date): DuePoint | undefined {
  const touched = Date.parse(todo.lastTouchedAt);
  if (todo.kind === "once") {
    const point = firesIn(remindSource, todo, touched, now.getTime()).at(-1);
    return point === undefined || isPast(todo, Date.parse(point.scheduledFor), now) ? undefined : point;
  }
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (repeatToday(todo, localDate(now)).state !== "active") return undefined;
  return firesIn(repeatSource, todo, Math.max(touched, midnight - 1), now.getTime()).at(-1);
}

/** 现在还欠着的提醒和要问的事 */
export function owedNow(data: AwayData, userId: string, now: Date, rules: Pick<Rules, "overdue" | "trim">): Owed[] {
  const owed: Owed[] = [];
  const todos = data.todos.filter((todo) => todo.userId === userId && todo.status === "open");
  for (const todo of todos) {
    const point = reminderOwed(todo, now);
    if (point !== undefined) owed.push({ key: `${point.kind}:${todo.id}:${point.scheduledFor}`, point });
  }
  const ask = (kind: "overdue" | "goal_due" | "trim", about: readonly string[]): void => {
    if (about.length > 0) owed.push({ key: `${kind}:${[...about].sort().join()}`, point: { kind, targetId: null, scheduledFor: now.toISOString() } });
  };
  const dates = new Map(todos.map((todo) => [todo.id, `${todo.date ?? ""} ${todo.time ?? ""}`]));
  ask("overdue", overdueDrafts({ todos, suggestions: data.suggestions, userId, now, rules }).map((draft) => `${draft.todoId ?? ""} ${dates.get(draft.todoId ?? "") ?? ""}`));
  ask("goal_due", goalsDue(data.goals, data.suggestions, userId, now).map((goal) => `${goal.id} ${goal.deadline ?? ""}`));
  ask("trim", trimCandidates(todos, userId, now, rules.trim.idleDays).map((todo) => todo.id));
  return owed;
}

/** 提醒条上写什么;不该再出现的返回 null。每次打开现算,隔了一夜「明天」会变成「今天」 */
export function reminderText(notice: Notice, todo: Todo | undefined, now: Date): string | null {
  if (todo === undefined || todo.status !== "open" || notice.dismissedAt !== null) return null;
  const at = new Date(notice.scheduledFor);
  const source = notice.kind === "remind" ? remindSource : repeatSource;
  // 改过日期、提醒或重复规则,原来那次就不算了
  if (firesIn(source, todo, at.getTime() - 1, at.getTime()).length === 0) return null;
  const today = localDate(now);
  const late = now.getTime() - at.getTime() >= LATE_MS;
  if (notice.kind === "repeat") {
    if (localDate(at) !== today || repeatToday(todo, today).state !== "active") return null;
    return late ? `${hhmm(at)} 提醒过：${todo.title}` : `该做「${todo.title}」了`;
  }
  if (isPast(todo, at.getTime(), now)) return null;
  if (!late) {
    const label = timeLabel(todo, today, hhmm(now));
    return label === null ? `「${todo.title}」` : `「${todo.title}」 · ${label.text}`;
  }
  const when = todo.date === today && todo.time !== null ? todo.time : nearLabel(todo.date ?? today, todo.time, now);
  const reminded = localDate(at) === today ? hhmm(at) : nearLabel(localDate(at), hhmm(at), now);
  return `${reminded} 提醒过：${when} ${todo.title}`;
}
