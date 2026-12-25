import type { Event, Message, Suggestion, Todo } from "../schemas/index.js";
import { shiftDate } from "./attention.js";
import { ALL_CARDS, WHICH, readAllTodosCard, readDeleteCard } from "./chat.js";
import { localDate } from "./clock.js";
import { readGoalEndCard } from "./goal-end.js";
import { sharedWords } from "./match.js";

/**
 * 上线后看真实行为：从已经存下来的对话、点过的按钮和建议里，数出每天的几个数。
 * 都是纯函数，不用模型；出来的只有次数，没有说过的话。规则见 specs/P-75-online-metrics.md。
 */

/** 一次重算最近几天：卡片 24 小时内才点、建议过几天才处理，前几天的数也会变 */
export const RECOUNT_DAYS = 7;
const DECIDE_MS = 24 * 60 * 60_000;
const RESTATE_MS = 2 * 60_000;

export interface VisitorDay {
  day: string;
  cardsGiven: number;
  cardsAccepted: number;
  turnsClear: number;
  turnsRephrased: number;
  asksTotal: number;
  asksWanted: number;
  asksUnwanted: number;
}

export interface SignalData {
  messages: readonly Message[];
  events: readonly Event[];
  suggestions: readonly Suggestion[];
  todos: readonly Todo[];
}

/** 要你点一下才算数的卡片。「全部加入」只是几张卡的总按钮，已经做完的那几种没有可确认的 */
const ASKING_CARDS = new Set(["goal", "todo", "watch", "edit", "progress", "note", "delete", "goal_end"]);
/** 一上来就说不对。「不是很急」「不是所有」说的是别的事 */
const DENY = /^[\s，,。]*(?:不对|我说的是|我是说|不是(?!很|太|特别|那么|所有|每|不))/;
/** 接着改口：给了卡片以后才看它 */
const FIX = /^[\s，,。]*(?:改成|改到|换成|应该是|说错了|错了|写错了)/;
const QUESTION = /[？?]|吗|呢$|什么|怎么|为什么|多少|几点|哪/;
/** 说同一天的两件事不算同一件：先去掉日子和钟点再比 */
const WHEN = /(?:这|下|上)?(?:周|星期|礼拜)[一二三四五六日天末]|大?后天|今天|明天|今晚|明晚|早上|上午|中午|下午|晚上|[\d一二两三四五六七八九十]+\s*[点:：月日号]\s*[\d一二三四五六七八九十半]*分?/g;

interface Turn {
  at: number;
  day: string;
  said: string;
  /** 模型听成了什么；没答成是 null */
  intent: string | null;
  replies: Message[];
}

const ms = (iso: string): number => new Date(iso).getTime();
const dayOf = (iso: string): string => localDate(new Date(iso));

function intentsOf(events: readonly Event[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const event of events) {
    if (event.type !== "job_done" || event.payload.job !== "chat" || !event.payload.ok) continue;
    const { result, jobId } = event.payload;
    const output = typeof result === "object" && result !== null && "output" in result ? result.output : null;
    if (typeof output === "object" && output !== null && "intent" in output && typeof output.intent === "string") found.set(jobId, output.intent);
  }
  return found;
}

function turnsOf(data: SignalData): Turn[] {
  const intents = intentsOf(data.events);
  const replies = new Map<string, Message[]>();
  for (const message of data.messages) {
    if (message.role !== "lumi" || message.jobId === null) continue;
    const own = replies.get(message.jobId);
    if (own === undefined) replies.set(message.jobId, [message]);
    else own.push(message);
  }
  return data.messages
    .filter((message) => message.role === "user" && message.jobId !== null)
    .map((message) => ({
      at: ms(message.createdAt),
      day: dayOf(message.createdAt),
      said: message.text,
      intent: intents.get(message.jobId ?? "") ?? null,
      replies: replies.get(message.jobId ?? "") ?? [],
    }))
    .sort((left, right) => left.at - right.at);
}

/** 每张卡是什么时候点的确认。「全部加入」点一次，里面每张都算 */
function confirmTimes(data: SignalData): { confirmed: Map<string, number>; changed: Set<string> } {
  const parts = new Map(data.messages.flatMap((message) => (ALL_CARDS.has(message.card?.kind ?? "") ? [[message.id, readAllTodosCard(message.card?.data)] as const] : [])));
  const confirmed = new Map<string, number>();
  // 点「跌 1% 才说」开始的：条件是点的时候改的，不是没改就确认，也不是听错了。开始以后再点是另一件事
  const changed = new Set<string>();
  for (const event of data.events) {
    if (event.type !== "card_confirm" || event.status !== "done") continue;
    for (const id of [event.payload.messageId, ...(parts.get(event.payload.messageId) ?? [])]) {
      const before = confirmed.get(id) ?? Infinity;
      if (ms(event.createdAt) >= before) continue;
      confirmed.set(id, ms(event.createdAt));
      if (event.payload.edits === null) changed.delete(id);
      else changed.add(id);
    }
  }
  return { confirmed, changed };
}

const cardsOf = (turn: Turn): Message[] => turn.replies.filter((message) => message.card !== null && ASKING_CARDS.has(message.card.kind));

/** 上一轮办成了没有。只是回答了一句的看不出来，算「说不准」 */
function finished(turn: Turn, at: number, confirmed: ReadonlyMap<string, number>): "yes" | "no" | "unsure" {
  if (turn.intent === null) return "no";
  const cards = cardsOf(turn);
  if (cards.length > 0) return cards.some((card) => (confirmed.get(card.id) ?? Infinity) <= at) ? "yes" : "no";
  // 直说做不到，也没递待办卡
  if (turn.intent === "refuse") return "no";
  // 问你是哪一件的那张不算：还什么都没办
  if (turn.replies.some((message) => message.card !== null && message.card.kind !== WHICH)) return "yes";
  // 要做完、要停、要删、要忘掉，却没有留下做过的记录
  return turn.intent === "answer" ? "unsure" : "no";
}

const squash = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** 两句话说的是同一件事：去掉日子和钟点，至少两个词相同，而且占了短的那句一半以上 */
export function sameThing(before: string, after: string): boolean {
  const [a, b] = [before.replace(WHEN, " "), after.replace(WHEN, " ")];
  const shared = sharedWords(a, b);
  return shared >= 2 && shared * 2 >= Math.min(sharedWords(a, a), sharedWords(b, b));
}

/** 这一轮是不是在换个说法重说上一轮 */
function restates(turn: Turn, before: Turn | undefined, confirmed: ReadonlyMap<string, number>): boolean {
  if (before === undefined) return false;
  const last = before.replies.at(-1);
  if (turn.at - (last === undefined ? before.at : ms(last.createdAt)) >= RESTATE_MS) return false;
  // 一字不差地再发一遍，多半是没连上，不是换个说法
  if (squash(turn.said) === squash(before.said)) return false;
  // Lumi 问你是哪一件，「不是」「第二个」都是在回答，不是换个说法
  if (before.replies.some((message) => message.card?.kind === WHICH)) return false;
  const done = finished(before, turn.at, confirmed);
  if (done === "yes") return false;
  if (DENY.test(turn.said)) return true;
  // Lumi 问了一句，你在回答它
  if (done === "unsure" || before.replies.some((message) => message.card === null && /[？?]\s*$/.test(message.text))) return false;
  return sameThing(before.said, turn.said);
}

/** 卡片说的是哪件事；看不出来是空的 */
function titleOf(message: Message): string {
  const data = message.card?.data;
  if (typeof data !== "object" || data === null) return "";
  if (message.card?.kind === "delete") return (readDeleteCard(data)?.items ?? []).map((item) => item.title).join(" ");
  if (message.card?.kind === "goal_end") return (readGoalEndCard(data)?.items ?? []).map((item) => item.title).join(" ");
  const name = "title" in data ? data.title : "query" in data ? data.query : "";
  return typeof name === "string" ? name : "";
}

/** 改过口的卡片：原来那张，和改口以后重新给的那张 */
function correctedCards(turns: readonly Turn[], restated: ReadonlySet<Turn>, confirmed: ReadonlyMap<string, number>): Set<string> {
  const out = new Set<string>();
  turns.forEach((turn, index) => {
    const before = turns[index - 1];
    if (before === undefined || !(DENY.test(turn.said) || FIX.test(turn.said) || restated.has(turn))) return;
    // 已经确认过的，之后再改是另一件事
    const open = cardsOf(before).filter((card) => (confirmed.get(card.id) ?? Infinity) > turn.at);
    if (open.length === 0) return;
    const named = open.filter((card) => sharedWords(turn.said, titleOf(card)) > 0);
    for (const card of [...(named.length > 0 ? named : open), ...cardsOf(turn)]) out.add(card.id);
  });
  return out;
}

const WANTED = new Set(["changed", "done", "deleted", "achieved", "ended", "viewed"]);

/** Lumi 自己找上来问的一件事，你觉得该问、不该问，还是一直没理 */
function verdictOf(ask: Suggestion, data: SignalData): "wanted" | "unwanted" | "none" {
  if (ask.resolution !== null) return WANTED.has(ask.resolution) ? "wanted" : "unwanted";
  if (ask.status !== "expired" || (ask.kind !== "overdue" && ask.kind !== "trim")) return "none";
  // 「过期了」「好久没动」问完以后，你把那件标了完成或删掉：建议跟着收起，没有单独记下
  const todo = data.todos.find((item) => item.id === ask.todoId);
  const at = todo?.status === "done" ? todo.doneAt : todo?.status === "deleted" ? todo.deletedAt : null;
  if (at == null || ask.shownAt === null || at < ask.shownAt) return "none";
  const later = data.suggestions.some((item) => item.id !== ask.id && item.kind === ask.kind && item.todoId === ask.todoId && item.shownAt !== null && ask.shownAt !== null && item.shownAt > ask.shownAt && item.shownAt <= at);
  return later ? "none" : "wanted";
}

export function countDays(data: SignalData, now: Date): VisitorDay[] {
  const first = shiftDate(localDate(now), 1 - RECOUNT_DAYS) ?? localDate(now);
  const days = new Map<string, VisitorDay>();
  const on = (day: string): VisitorDay => {
    const found = days.get(day) ?? { day, cardsGiven: 0, cardsAccepted: 0, turnsClear: 0, turnsRephrased: 0, asksTotal: 0, asksWanted: 0, asksUnwanted: 0 };
    days.set(day, found);
    return found;
  };
  const turns = turnsOf(data);
  const { confirmed, changed } = confirmTimes(data);
  const restated = new Set(turns.filter((turn, index) => restates(turn, turns[index - 1], confirmed)));
  const corrected = correctedCards(turns, restated, confirmed);

  turns.forEach((turn, index) => {
    const next = turns[index + 1];
    const clear = restated.has(turn) || (next !== undefined && restated.has(next))
      || (turn.intent !== null && (turn.intent !== "answer" || QUESTION.test(turn.said)));
    if (clear) on(turn.day).turnsClear += 1;
    if (restated.has(turn)) on(turn.day).turnsRephrased += 1;
    for (const card of cardsOf(turn)) {
      const day = on(dayOf(card.createdAt));
      day.cardsGiven += 1;
      const waited = (confirmed.get(card.id) ?? Infinity) - ms(card.createdAt);
      if (card.card?.status === "confirmed" && waited <= DECIDE_MS && !corrected.has(card.id) && !changed.has(card.id)) day.cardsAccepted += 1;
    }
  });
  for (const ask of data.suggestions) {
    if (ask.shownAt === null) continue;
    // 一次查到同一件待办的几个新时间，是一张卡，只问了一次
    if (ask.kind === "time_change" && ask.runId !== null && data.suggestions.find((item) => item.kind === ask.kind && item.runId === ask.runId && item.todoId === ask.todoId) !== ask) continue;
    const day = on(dayOf(ask.shownAt));
    const verdict = verdictOf(ask, data);
    day.asksTotal += 1;
    if (verdict === "wanted") day.asksWanted += 1;
    if (verdict === "unwanted") day.asksUnwanted += 1;
  }
  return [...days.values()].filter((item) => item.day >= first).sort((left, right) => (left.day < right.day ? -1 : 1));
}
