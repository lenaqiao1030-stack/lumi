import { bodyWithoutSourceMarkers } from "../schemas/citations.js";
import type { Goal, Run, Stop, Todo, Watch } from "../schemas/index.js";
import { COPY, clock, dateLabel } from "../server/copy.js";
import { PAGE_ADDED, PAGE_CHANGED } from "../assistant/recheck/index.js";
import { NOTHING_READ } from "../assistant/check.js";
import { localDate } from "./clock.js";

const BODY_LIMIT = 40;
/** 收在比这还短的地方就说不清事了 */
const SENTENCE_MIN = 6;
const QUERY_LIMIT = 20;
export const RECORD_LIMIT = 30;

export interface WatchGroups {
  added: Watch[];
  auto: Watch[];
  ended: Watch[];
}

/** failures：停下是因为今天对方坏的次数太多，不是额度用完。只在显示时换，存的还是 today */
export type ShownStop = Omit<Stop, "reason"> & { reason: Stop["reason"] | "failures" };

/** 正在做的、因为额度停下的；按追踪、待办或目标的编号找 */
export interface LiveWork {
  /** 正在查或排着队 */
  checking: ReadonlySet<string>;
  stops: readonly ShownStop[];
  /** 还在排队、没开始查的；也在 checking 里 */
  lining?: ReadonlySet<string>;
  /** 上一次备资料没查成的待办和目标 */
  missed?: ReadonlySet<string>;
}

export const NO_LIVE: LiveWork = { checking: new Set(), stops: [] };

/** 额度不够停下的那句话；没停就是 null */
export function stopLine(stops: readonly ShownStop[], targetId: string, now: Date): string | null {
  const stop = stops.find((item) => item.targetId === targetId);
  if (stop === undefined) return null;
  if (stop.reason === "trial") return COPY.quotaTrial;
  if (localDate(new Date(stop.at)) !== localDate(now)) return COPY.quotaAgain;
  return stop.reason === "failures" ? COPY.quotaFailures : COPY.quotaToday;
}

/** 正在查、额度停下时先说这个；都不是就返回 null，照常写上一次的结果 */
export function liveLine(live: LiveWork, targetId: string, now: Date): string | null {
  if (live.lining?.has(targetId) === true) return COPY.stepLining;
  return live.checking.has(targetId) ? COPY.watchChecking : stopLine(live.stops, targetId, now);
}

/** 资料那一栏：还没有资料时，没查成也说一声 */
export function materialLine(live: LiveWork, targetId: string, now: Date): string | null {
  return liveLine(live, targetId, now) ?? (live.missed?.has(targetId) === true ? COPY.watchMissedLine : null);
}

export interface WatchRelation {
  href: string;
  title: string;
}

export interface WatchRecordView {
  runId: string;
  when: string;
  query: string;
  tag: string;
  detail: string | null;
  /** 盯数字的：这一次的数；null 是没查到 */
  figure?: string | null;
  sources: { id: string; title: string; url: string; linked: boolean }[];
}

function takeChars(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

/** 超过字数时退到最后一个标点收句，不留半句；没有合适的标点才用「…」 */
function shorten(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  let end = 0;
  let depth = 0;
  for (const [index, char] of chars.slice(0, max + 1).entries()) {
    if ("「『《（(“".includes(char)) depth += 1;
    else if ("」』》）)”".includes(char)) depth -= 1;
    else if (depth === 0 && index >= SENTENCE_MIN && "。！？；，;!?".includes(char)) end = index;
  }
  return end === 0 ? chars.slice(0, max).join("") + "…" : chars.slice(0, end).join("") + ("！？!?".includes(chars[end] ?? "。") ? (chars[end] ?? "") : "。");
}

function byCreatedDesc(left: { createdAt: string; id: string }, right: { createdAt: string; id: string }): number {
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
  if (left.id !== right.id) return left.id < right.id ? 1 : -1;
  return 0;
}

function newestFirst<T extends { createdAt: string; id: string }>(items: readonly T[]): T[] {
  return [...items].sort(byCreatedDesc);
}

function calendarDay(iso: string, now: Date): string {
  const createdDay = localDate(new Date(iso));
  if (createdDay === localDate(now)) return COPY.watchToday;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0, 0);
  if (createdDay === localDate(yesterday)) return COPY.watchYesterday;
  return dateLabel(new Date(iso));
}

function httpLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function groupWatches(watches: readonly Watch[], userId: string): WatchGroups {
  const own = watches.filter((watch) => watch.userId === userId);
  const active = own.filter((watch) => watch.status === "active");
  const ended = own.filter((watch) => watch.status === "ended").sort((left, right) => {
    const a = left.endedAt ?? "";
    const b = right.endedAt ?? "";
    if (a !== b) return a < b ? 1 : -1;
    return byCreatedDesc(left, right);
  });
  return {
    added: newestFirst(active.filter((watch) => watch.source !== "auto")),
    auto: newestFirst(active.filter((watch) => watch.source === "auto")),
    ended,
  };
}

export function latestLine(runs: readonly Run[], now: Date): string {
  const latest = newestFirst(runs)[0];
  if (latest === undefined) return COPY.watchNoneYet;
  const day = calendarDay(latest.createdAt, now);
  const time = clock(new Date(latest.createdAt));
  if (latest.status === "failed") return COPY.watchMissedAt(day, time);
  if (latest.number !== undefined) return COPY.watchSeenLine(day, time, latest.number.say + "。");
  if (foundNothing(latest)) return COPY.watchEmptyAt(day, time, localDate(new Date(latest.createdAt)) === localDate(now));
  if (latest.outcome === "no_change") return COPY.watchSeenLine(day, time, COPY.watchQuietLine);
  return COPY.watchSeenLine(day, time, shorten(bodyWithoutSourceMarkers(latest.body ?? ""), BODY_LIMIT));
}

/** 没有判断过的变化要自己点开看：给出那一页的网址 */
export function latestPage(runs: readonly Run[]): string | null {
  const latest = newestFirst(runs)[0];
  if (latest === undefined || !unjudged(latest)) return null;
  return latest.sources.find((source) => httpLink(source.url))?.url ?? null;
}

export function endReasonText(endReason: Watch["endReason"]): string {
  switch (endReason) {
    case "todo_done":
      return COPY.watchEndTodoDone;
    case "todo_deleted":
      return COPY.watchEndTodoDeleted;
    case "goal_ended":
      return COPY.watchEndGoal;
    case "expired":
      return COPY.watchEndExpired;
    case "stopped":
      return COPY.watchEndStopped;
    case "removed":
      return COPY.watchEndRemoved;
    case null:
      return "";
  }
}

export function relationLink(
  watch: Pick<Watch, "todoId" | "goalId">,
  todos: readonly Pick<Todo, "id" | "userId" | "title" | "status">[],
  goals: readonly Pick<Goal, "id" | "userId" | "title">[],
  userId: string,
): WatchRelation | null {
  if (watch.todoId !== null) {
    const todo = todos.find((item) => item.id === watch.todoId && item.userId === userId);
    if (todo === undefined || todo.status === "deleted") return null;
    return { href: "/todos/" + todo.id, title: todo.title };
  }
  if (watch.goalId !== null) {
    const goal = goals.find((item) => item.id === watch.goalId && item.userId === userId);
    if (goal === undefined) return null;
    return { href: "/goals/" + goal.id, title: goal.title };
  }
  return null;
}

export function stoppedNotice(query: string): string {
  return COPY.watchStopped(query);
}

export function activeTodoWatches(watches: readonly Watch[], todoId: string, userId: string): Watch[] {
  return newestFirst(
    watches.filter((watch) => watch.userId === userId && watch.todoId === todoId && watch.status === "active"),
  );
}

export function runsForWatches(watches: readonly Watch[], runs: readonly Run[], userId: string): Run[] {
  const ids = new Set(watches.map((watch) => watch.id));
  return runs.filter((run) => run.userId === userId && ids.has(run.watchId));
}

/** 额度用完时只比对、没有判断过，不能写「相关」或「可能有关」 */
function unjudged(run: Run): boolean {
  return run.status === "ok" && [PAGE_CHANGED, PAGE_ADDED].some((text) => run.body?.startsWith(text) === true);
}

/** 搜到了，但没有一页能看的：不算失败，也不是没有新消息 */
function foundNothing(run: Run): boolean {
  return run.status === "ok" && run.outcome === "no_change" && run.body === NOTHING_READ;
}

/** 到了的那条在看板上挂多久没点掉就收起 */
const HIT_DAYS = 7;

export function hitNoticeId(run: Pick<Run, "id">): string {
  return `n_${run.id.slice(2)}`;
}

export interface NumberHit {
  noticeId: string;
  text: string;
}

/** 到了用户说的数、还没点掉的；同一条追踪只留最近一次 */
export function numberHits(watches: readonly Watch[], runs: readonly Run[], userId: string, now: Date): NumberHit[] {
  const since = new Date(now.getTime() - HIT_DAYS * 86_400_000).toISOString();
  const active = new Map(watches.filter((watch) => watch.userId === userId && watch.status === "active").map((watch) => [watch.id, watch]));
  const shown = new Set<string>();
  return newestFirst(runs.filter((run) => run.number?.state === "hit" && run.createdAt >= since)).flatMap((run) => {
    const watch = active.get(run.watchId);
    if (watch === undefined || run.number === undefined || shown.has(watch.id)) return [];
    shown.add(watch.id);
    return run.number.seen === true ? [] : [{ noticeId: hitNoticeId(run), text: `${watch.number?.subject ?? watch.query}：${run.number.say}` }];
  });
}

function recordTag(run: Run): string {
  if (run.status === "failed") return COPY.watchMissed;
  if (run.number !== undefined) return COPY.numberTag[run.number.state];
  if (unjudged(run)) return COPY.watchUnjudged;
  if (run.outcome === "relevant") return COPY.watchRelevant;
  if (run.outcome === "weak") return COPY.watchWeak;
  if (foundNothing(run)) return COPY.watchEmptyTag;
  if (run.outcome === "no_change") return COPY.watchNoUpdate;
  return "";
}

function recordDetail(run: Run): string | null {
  if (run.status === "failed") return COPY.watchMissedLine;
  if (run.number !== undefined) return run.number.say;
  if (foundNothing(run)) return `${NOTHING_READ}。`;
  if (run.outcome === "no_change") return null;
  if (run.body === null || run.body.length === 0) return null;
  return run.body;
}

function recordWhen(iso: string): string {
  const date = new Date(iso);
  return dateLabel(date) + " " + clock(date);
}

export function listWatchRecords(
  watches: readonly Watch[],
  runs: readonly Run[],
  limit = RECORD_LIMIT,
): WatchRecordView[] {
  const byId = new Map(watches.map((watch) => [watch.id, watch]));
  const matched = runs.filter((run) => byId.has(run.watchId));
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 0;
  return newestFirst(matched).slice(0, cap).map((run) => {
    const watch = byId.get(run.watchId);
    return {
      runId: run.id,
      when: recordWhen(run.createdAt),
      query: takeChars(watch?.query ?? "", QUERY_LIMIT),
      tag: recordTag(run),
      detail: recordDetail(run),
      ...(run.number === undefined ? {} : { figure: run.number.shown }),
      sources: run.sources.map((source) => ({
        id: source.id,
        title: source.title,
        url: source.url,
        linked: httpLink(source.url),
      })),
    };
  });
}
