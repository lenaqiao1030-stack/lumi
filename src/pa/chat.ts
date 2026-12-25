import { z } from "zod";
import { bodyWithoutSourceMarkers, sourceIdsInBody } from "../schemas/citations.js";
import {
  draftGoalSchema,
  draftTodoSchema,
  draftWatchSchema,
  editConfirmSchema,
  progressConfirmSchema,
  type AutoWatch,
  type DraftGoal,
  type DraftTodo,
  type DraftWatch,
  type EditConfirm,
  type ProgressConfirm,
  type Remind,
} from "../schemas/chat.js";
import {
  goalSchema,
  watchSchema,
  type Card,
  type Goal,
  type GoalsFile,
  type Message,
  type Report,
  type Todo,
  type TodosFile,
  type Watch,
  type WatchesFile,
} from "../schemas/index.js";
import { localDate } from "./clock.js";
import { readGoalEndCard } from "./goal-end.js";
import { GoalTransitionError, createGoal, editGoal } from "./goals.js";
import { newId } from "./ids.js";
import { pickListed } from "./match.js";
import { knownRemind, pickRemind, remindMs, settleRemind, type RemindPick } from "./remind.js";
import { draftOf, isAnytime, repeatOf, repeatSummary } from "./repeat.js";
import { nearLabel } from "./when.js";
import type { Rules } from "./rules.js";
import { TodoTransitionError, createTodo, editTodo, type TodoEditFields } from "./todos.js";

const WEEK = ["日", "一", "二", "三", "四", "五", "六"] as const;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** 给模型看的待办、追踪各最多几条；多的由代码挑 */
const LISTED = 50;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface ChatEntry {
  label: string;
  text: string;
  untrusted: boolean;
}

export interface ChatBuildData {
  userId: string;
  aboutYou: string;
  memory: { text: string; updatedAt?: string; line?: number }[];
  messages: Message[];
  goals: Goal[];
  todos: Todo[];
  watches?: Watch[];
  readReport?: (reportId: string) => Report | null;
}

export interface ChatJobInput {
  jobId: string;
  auditTaskId?: string;
  today: string;
  weekday: string;
  /** 只在 00:00 到 04:59 有：现在几点 */
  clock?: string;
  text: string;
  aboutYou: string;
  memory: { line: number; text: string }[];
  history: { role: "user" | "lumi"; text: string }[];
  goals: { id: string; title: string; deadline: string | null; context: { id: string; label: string; text: string }[] }[];
  todos: { id: string; title: string; date: string | null; time: string | null; goalId: string | null; repeat?: string; remind?: string }[];
  /** 进行中的待办一共几条，清单里不一定都有 */
  todoTotal?: number;
  watches?: { id: string; query: string; todoId: string | null; goalId: string | null }[];
  watchTotal?: number;
  entry: ChatEntry | null;
}

function weekdayName(now: Date): string {
  return `周${WEEK[now.getDay()] ?? "日"}`;
}

function cardTitle(data: unknown): string | null {
  if (typeof data !== "object" || data === null || !("title" in data)) return null;
  const title = data.title;
  return typeof title === "string" && title.length > 0 ? title : null;
}

function cardKindLabel(kind: string): string {
  if (kind === "goal") return "目标";
  if (kind === "todo") return "待办";
  return kind;
}

function cardStatusLabel(status: "pending" | "confirmed" | "declined"): string {
  if (status === "confirmed") return "已确认";
  if (status === "declined") return "已暂不";
  return "待确认";
}

const actedSchema = z.object({
  undoId: z.string().optional(),
  items: z.array(z.object({ do: z.enum(["done", "tick", "stop"]), id: z.string(), title: z.string(), goalId: z.string().nullable() })),
});
export type ActedData = z.infer<typeof actedSchema>;

export function readActedCard(data: unknown): ActedData | null {
  const parsed = actedSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

const deleteCardSchema = z.object({
  undoId: z.string().optional(),
  items: z.array(z.object({ id: z.string(), title: z.string(), watches: z.number(), materials: z.array(z.string()) })).min(1),
});
export type DeleteData = z.infer<typeof deleteCardSchema>;

export function readDeleteCard(data: unknown): DeleteData | null {
  const parsed = deleteCardSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/** 问了是哪一条：列出来的编号，按先后。页面上只显示那句话 */
export const WHICH = "which";
const whichSchema = z.object({ do: z.enum(["done", "stop", "delete", "goal"]), ids: z.array(z.string()).min(1) });

export function readWhichCard(data: unknown): z.infer<typeof whichSchema> | null {
  const parsed = whichSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/** 几件一起问时最下面那条：todo_all 都是新记的，edit_all 里有要改的。旧版本不认识后一种，只显示那句话，每张卡照样能点 */
export const ALL_CARDS: ReadonlySet<string> = new Set(["todo_all", "edit_all"]);
const allTodosSchema = z.object({ messageIds: z.array(z.string()).min(1) });

export function readAllTodosCard(data: unknown): string[] {
  const parsed = allTodosSchema.safeParse(data);
  return parsed.success ? parsed.data.messageIds : [];
}

const ACT_LABEL = { done: "已标完成", tick: "已完成这次", stop: "已停止追踪" } as const;

/** 做完的那件已经不在待办列表里，带上所属目标，用户接着说结果时才对得上 */
function actedNote(card: NonNullable<Message["card"]>): string | null {
  if (card.kind === "acted") {
    const items = readActedCard(card.data)?.items ?? [];
    const names = items.map((item) => `${ACT_LABEL[item.do]}「${item.title}」${item.goalId === null ? "" : `目标 ${item.goalId}`}`);
    return `(${names.join("；")}${card.status === "declined" ? "，后来撤销了" : ""})`;
  }
  if (card.kind === "goal_end") {
    const data = readGoalEndCard(card.data);
    const names = (data?.items ?? []).map((item) => `「${item.title}」`).join("");
    const state = card.status === "pending" ? "待确认" : card.status === "confirmed" ? "已确认" : "没有动";
    return `(卡片:${data?.how === "achieved" ? "目标达成" : "结束目标"}${names}${state})`;
  }
  if (card.kind !== "delete") return null;
  const names = (readDeleteCard(card.data)?.items ?? []).map((item) => `「${item.title}」`).join("");
  return `(卡片:删除${names}${card.status === "pending" ? "待确认" : card.status === "confirmed" ? "已删除" : "没有删"})`;
}

function historyText(message: Message): string {
  const card = message.card;
  if (card === null) return message.text;
  const acted = actedNote(card);
  if (acted !== null) return message.text + acted;
  const title = cardTitle(card.data);
  if (title === null) return message.text;
  const note = `(卡片:${cardKindLabel(card.kind)}「${title}」${cardStatusLabel(card.status)})`;
  return `${message.text}${note}`;
}

function compareMessage(left: Message, right: Message): number {
  if (left.createdAt < right.createdAt) return -1;
  if (left.createdAt > right.createdAt) return 1;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function compareTodo(left: Todo, right: Todo): number {
  if (left.order !== right.order) return left.order - right.order;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

/** 离今天越近越靠前；没写日期的（包括重复的）按你排的顺序放在后面 */
function byNearest(today: string): (left: Todo, right: Todo) => number {
  const day = (iso: string): number => {
    const match = DAY.exec(iso);
    return Date.UTC(Number(match?.[1]), Number(match?.[2]) - 1, Number(match?.[3]));
  };
  const from = day(today);
  const far = (todo: Todo): number => (todo.date === null ? Number.POSITIVE_INFINITY : Math.abs(day(todo.date) - from));
  return (left, right) => {
    const gap = far(left) === far(right) ? 0 : far(left) - far(right);
    return gap !== 0 ? gap : compareTodo(left, right);
  };
}

export function remindLabel(when: { date: string | null; time: string | null }, remind: string, now: Date): string {
  const ms = remindMs(when, remind);
  if (ms === null) return "不提醒";
  const at = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return nearLabel(localDate(at), `${pad(at.getHours())}:${pad(at.getMinutes())}`, now);
}

export function buildChatInput(
  data: ChatBuildData,
  newMessage: Message,
  jobId: string,
  rules: Rules,
  now: Date,
): ChatJobInput {
  const limit = rules.assistant.historyMessages;
  const prior = data.messages
    .filter((message) => {
      if (message.userId !== data.userId || message.id === newMessage.id) return false;
      if (message.createdAt < newMessage.createdAt) return true;
      if (message.createdAt > newMessage.createdAt) return false;
      return message.id < newMessage.id;
    })
    .sort(compareMessage);
  const history = (limit > 0 ? prior.slice(-limit) : []).map((message) => ({
    role: message.role,
    text: historyText(message),
  }));
  const goals = data.goals
    .filter((goal) => goal.userId === data.userId && goal.status === "active")
    .map((goal) => ({
      id: goal.id,
      title: goal.title,
      deadline: goal.deadline,
      context: goal.context.map((item) => ({ id: item.id, label: item.label, text: item.text })),
    }));
  const today = localDate(now);
  const said = newMessage.text;
  const open = data.todos.filter((todo) => todo.userId === data.userId && todo.status === "open");
  const listed = open.length <= LISTED
    ? open.sort(compareTodo)
    : pickListed(open.sort(byNearest(today)), (todo) => todo.title, said, LISTED);
  const todos = listed.map((todo) => ({
    id: todo.id,
    title: todo.title,
    date: todo.date,
    time: todo.time,
    goalId: todo.goalId,
    ...(todo.repeat === null ? {} : { repeat: repeatSummary(todo.repeat) }),
    ...(todo.date === null ? {} : { remind: remindLabel(todo, todo.remind, now) }),
  }));
  const active = (data.watches ?? []).filter((watch) => watch.userId === data.userId && watch.status === "active");
  const watches = pickListed(active, (watch) => watch.query, said, LISTED).map((watch) => ({
    id: watch.id,
    query: watch.query,
    todoId: watch.todoId,
    goalId: watch.goalId,
  }));
  return {
    jobId,
    today,
    weekday: weekdayName(now),
    ...(now.getHours() < 5 ? { clock: `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}` } : {}),
    text: newMessage.text,
    aboutYou: data.aboutYou,
    memory: data.memory.flatMap((item) => {
      if (typeof item.line !== "number" || !Number.isInteger(item.line)) return [];
      return [{ line: item.line, text: item.text }];
    }),
    history,
    goals,
    todos,
    todoTotal: open.length,
    watches,
    watchTotal: active.length,
    entry: buildEntry(data, newMessage.context),
  };
}

function owned<T extends { id: string; userId: string }>(items: readonly T[], userId: string, id: string): T | null {
  return items.find((item) => item.id === id && item.userId === userId) ?? null;
}

function buildEntry(data: ChatBuildData, context: Message["context"]): ChatEntry | null {
  if (context === null) return null;
  if (context.kind === "todo") {
    const todo = owned(data.todos, data.userId, context.id);
    if (todo === null) return null;
    const when = [todo.date, todo.time].filter((part) => part !== null).join(" ");
    const goal = todo.goalId === null ? null : owned(data.goals, data.userId, todo.goalId);
    const goalTitle = goal === null ? "无" : goal.title;
    const whenText = when.length === 0 ? "" : `${when}，`;
    return { label: "待办", text: `编号 ${todo.id}「${todo.title}」${whenText}所属目标「${goalTitle}」`, untrusted: false };
  }
  if (context.kind === "goal") {
    const goal = owned(data.goals, data.userId, context.id);
    if (goal === null) return null;
    const due = goal.deadline === null ? "不设期限" : goal.deadline;
    return { label: "目标", text: `编号 ${goal.id}「${goal.title}」期限 ${due}`, untrusted: false };
  }
  if (context.kind === "watch") {
    const watch = owned(data.watches ?? [], data.userId, context.id);
    if (watch === null) return null;
    const todo = watch.todoId === null ? null : owned(data.todos, data.userId, watch.todoId);
    const goal = watch.goalId === null ? null : owned(data.goals, data.userId, watch.goalId);
    const related = todo?.title ?? goal?.title ?? "无";
    return { label: "追踪", text: `编号 ${watch.id}「${watch.query}」${related}`, untrusted: false };
  }
  if (context.kind === "news") return newsEntry(data, context.id);
  return null;
}

const NEWS_REPORT_ID = /^\d{4}-\d{2}-\d{2}-ai$/;
const NEWS_CARD_ID = /^[A-Za-z0-9_-]{1,20}$/;

export function splitNewsId(id: string): { reportId: string; cardId: string } | null {
  const index = id.indexOf(":");
  if (index <= 0) return null;
  const reportId = id.slice(0, index);
  const cardId = id.slice(index + 1);
  if (!NEWS_REPORT_ID.test(reportId) || !NEWS_CARD_ID.test(cardId)) return null;
  return { reportId, cardId };
}

export function readNewsCard(
  id: string,
  readReport: ((reportId: string) => Report | null) | undefined,
): { report: Report; card: Card } | null {
  if (readReport === undefined) return null;
  const parts = splitNewsId(id);
  if (parts === null) return null;
  const report = readReport(parts.reportId);
  if (report === null) return null;
  const card = report.cards.find((item) => item.id === parts.cardId);
  if (card === undefined) return null;
  return { report, card };
}

function sourceNumber(id: string): number {
  const match = /^s(\d+)$/.exec(id);
  if (match === null) return 0;
  const value = Number(match[1]);
  return Number.isInteger(value) && value > 0 ? value : 0;
}

export function citedCardSources(report: Report, body: string): Report["sources"] {
  const byId = new Map(report.sources.map((source) => [source.id, source]));
  const found: Report["sources"] = [];
  for (const id of sourceIdsInBody(body)) {
    const source = byId.get(id);
    if (source !== undefined) found.push(source);
  }
  return found.sort((left, right) => sourceNumber(left.id) - sourceNumber(right.id) || left.id.localeCompare(right.id));
}

function newsEntry(data: ChatBuildData, id: string): ChatEntry | null {
  const news = readNewsCard(id, data.readReport);
  if (news === null) return null;
  const body = Array.from(bodyWithoutSourceMarkers(news.card.body)).slice(0, 400).join("");
  return { label: "新闻", text: `${news.card.title}：${body}`, untrusted: true };
}

const storedNoteSchema = z.strictObject({
  todoId: z.string().min(1),
  text: z.string().min(1).max(60),
  newsId: z.string().min(1),
});

export function readStoredNote(data: unknown): { todoId: string; text: string; newsId: string } | null {
  const parsed = storedNoteSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export function acceptNoteCard(
  card: { todoId: string; text: string },
  context: Message["context"],
  todo: Todo | null,
  readReport: ((reportId: string) => Report | null) | undefined,
): { todoId: string; text: string; newsId: string } | null {
  if (context === null || context.kind !== "news") return null;
  if (todo === null || todo.status !== "open" || todo.kind !== "once" || todo.id !== card.todoId) return null;
  if (readNewsCard(context.id, readReport) === null) return null;
  return { todoId: todo.id, text: card.text, newsId: context.id };
}

export function correctSchedule(
  date: string | null,
  time: string | null,
  remind: Remind,
): { date: string | null; time: string | null; remind: Remind } {
  let nextTime = time;
  let nextRemind = remind;
  if (date === null) {
    nextTime = null;
    nextRemind = "none";
  } else if (nextTime === null && nextRemind !== "prev_day_2000" && nextRemind !== "none") {
    nextRemind = "same_day_0800";
  }
  return { date, time: nextTime, remind: nextRemind };
}

/** 确认前看到的提醒，就是真正会存的那一档 */
function schedule(
  item: { date: string | null; time: string | null; remind: Remind | null; remindBefore?: number | null },
  now: Date,
): { date: string | null; time: string | null; remind: Remind; note: string | null } {
  const time = item.date === null ? null : item.time;
  const pick: RemindPick = pickRemind({ date: item.date, time }, item, now);
  const note = pick.note === null ? null : pick.note(remindLabel({ date: item.date, time }, pick.remind, now));
  return { date: item.date, time, remind: pick.remind, note };
}

/** 重复的事只在到点时提醒：和用户要的不一样时说清楚 */
function repeatNote(card: DraftTodo, guessed: boolean, anytime: boolean): string | null {
  if (guessed) return `没说全几点到几点，先按 ${card.time ?? ""} 到 ${card.repeat?.to ?? ""}，要改跟我说。`;
  if (anytime) return card.remindBefore != null || (card.remind !== null && card.remind !== "none") ? "没说几点，先不提醒。告诉我几点，我再改。" : null;
  if (card.remind === "none") return "重复的事到点都会提醒，现在还不能单独关掉。";
  return (card.remindBefore ?? 0) > 0 || (card.remind !== null && card.remind !== "at_time") ? "重复的事只能准时提醒，不能提前。" : null;
}

/** 模型给的复述卡 → 真正会存的那张，加上要跟用户说明的话 */
export function planTodoCard(card: DraftTodo, goals: readonly Goal[], userId: string, now: Date): { card: DraftTodo; note: string | null } {
  const base = correctTodoCard(card, goals, userId);
  const { repeat, ...plain } = base;
  delete plain.remindBefore;
  if (repeat != null) {
    const planned = repeatOf(repeat, card.time);
    const shown = draftOf(planned.repeat);
    const late = card.time !== null && card.time > "23:58" && repeat.everyMinutes === null;
    const next: DraftTodo = { ...plain, date: null, time: shown.time, remind: "none", repeat: shown.draft };
    return {
      card: next,
      note: late ? "每天一次最晚只能设到 23:58。" : repeatNote({ ...card, time: shown.time, repeat: shown.draft }, planned.guessed, isAnytime(planned.repeat)),
    };
  }
  const { note, ...when } = schedule(card, now);
  return { card: { ...plain, ...when }, note };
}

export function correctTodoCard(card: DraftTodo, goals: readonly Goal[], userId: string): DraftTodo {
  const active = new Set(
    goals.filter((goal) => goal.userId === userId && goal.status === "active").map((goal) => goal.id),
  );
  let goalId = card.goalId;
  if (goalId !== null && !active.has(goalId)) goalId = null;
  if (card.repeat != null) return { ...card, goalId };
  const fixed = correctSchedule(card.date, card.time, card.remind ?? "none");
  return { ...card, goalId, time: fixed.time, remind: card.remind === null ? null : fixed.remind };
}

export function parseGoalCard(data: unknown): DraftGoal | null {
  const parsed = draftGoalSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export function parseTodoCard(data: unknown): DraftTodo | null {
  const parsed = draftTodoSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export function nextWatchCheck(now: Date, checkAt: string): string {
  const match = CLOCK.exec(checkAt);
  const hours = Number(match?.[1] ?? "9");
  const minutes = Number(match?.[2] ?? "0");
  const todayAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
  if (now.getTime() < todayAt.getTime()) return todayAt.toISOString();
  const next = new Date(todayAt);
  next.setDate(next.getDate() + 1);
  return next.toISOString();
}

function plusDays(day: string, days: number): string {
  const match = DAY.exec(day);
  const year = Number(match?.[1]);
  const month = Number(match?.[2]);
  const date = Number(match?.[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(date)) return day;
  const value = new Date(year, month - 1, date);
  value.setDate(value.getDate() + days);
  return localDate(value);
}

function shifted(random: () => number, attempt: number): () => number {
  return () => {
    const raw = random();
    const base = Number.isFinite(raw) ? raw : 0;
    const value = base + attempt / 36;
    return value - Math.floor(value);
  };
}

function buildWatch(input: {
  userId: string;
  query: string;
  source: Watch["source"];
  todoId: string | null;
  goalId: string | null;
  reason: string | null;
  until: string | null;
  nextCheckAt: string;
  now: Date;
  random: () => number;
  taken: readonly string[];
}): Watch {
  const used = new Set(input.taken);
  let id = "";
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = newId("w", shifted(input.random, attempt));
    if (used.has(candidate)) continue;
    id = candidate;
    break;
  }
  if (id.length === 0) throw new Error("无法分配追踪编号");
  const parsed = watchSchema.safeParse({
    id,
    userId: input.userId,
    query: input.query,
    source: input.source,
    todoId: input.todoId,
    goalId: input.goalId,
    reason: input.reason,
    until: input.until,
    nextCheckAt: input.nextCheckAt,
    status: "active",
    endReason: null,
    endedAt: null,
    createdAt: input.now.toISOString(),
  });
  if (!parsed.success) throw new Error("追踪未通过校验");
  return parsed.data;
}

export function confirmGoalCard(
  goals: GoalsFile,
  watches: WatchesFile,
  card: DraftGoal,
  messageId: string,
  userId: string,
  now: Date,
  random: () => number,
  checkAt: string,
): { goals: GoalsFile; watches: WatchesFile; resultIds: string[] } {
  const created = createGoal(
    goals,
    {
      userId,
      title: card.title,
      deadline: card.deadline,
      context: card.context.map((item) => ({
        label: item.label,
        text: item.text,
        sourceMessageId: messageId,
      })),
      sourceMessageId: messageId,
    },
    now,
    random,
  );
  const resultIds = [created.goal.id];
  if (card.withGoalWatch === null) return { goals: created.file, watches, resultIds };
  const watch = buildWatch({
    userId,
    query: card.withGoalWatch,
    source: "with_goal",
    todoId: null,
    goalId: created.goal.id,
    reason: null,
    until: null,
    nextCheckAt: nextWatchCheck(now, checkAt),
    now,
    random,
    taken: watches.items.map((item) => item.id),
  });
  resultIds.push(watch.id);
  return {
    goals: created.file,
    watches: { version: watches.version, items: [...watches.items, watch] },
    resultIds,
  };
}

export function confirmTodoCard(
  todos: TodosFile,
  watches: WatchesFile,
  goals: readonly Goal[],
  card: DraftTodo,
  messageId: string,
  userId: string,
  now: Date,
  random: () => number,
  watchRules: { checkAt: string; defaultDays: number },
): { todos: TodosFile; watches: WatchesFile; resultIds: string[]; card: DraftTodo } {
  const corrected = planTodoCard(card, goals, userId, now).card;
  const repeat = corrected.repeat ?? null;
  const created = createTodo(
    todos,
    {
      userId,
      title: corrected.title,
      kind: repeat === null ? "once" : "repeat",
      date: corrected.date,
      time: repeat === null ? corrected.time : null,
      remind: corrected.remind ?? "none",
      repeat: repeat === null ? null : repeatOf(repeat, corrected.time).repeat,
      goalId: corrected.goalId,
      sourceMessageId: messageId,
    },
    now,
    random,
  );
  const resultIds = [created.todo.id];
  if (corrected.watchQuery === null) {
    return { todos: created.file, watches, resultIds, card: corrected };
  }
  const watch = buildWatch({
    userId,
    query: corrected.watchQuery,
    source: "with_todo",
    todoId: created.todo.id,
    goalId: null,
    reason: null,
    until: corrected.date ?? plusDays(localDate(now), watchRules.defaultDays),
    nextCheckAt: nextWatchCheck(now, watchRules.checkAt),
    now,
    random,
    taken: watches.items.map((item) => item.id),
  });
  resultIds.push(watch.id);
  return {
    todos: created.file,
    watches: { version: watches.version, items: [...watches.items, watch] },
    resultIds,
    card: corrected,
  };
}

const ONCE_EDIT = new Set(["title", "date", "time", "remind", "goalId"]);
const REPEAT_EVENT_EDIT = new Set(["title", "repeat", "goalId"]);
const REPEAT_CARD_EDIT = new Set(["title", "goalId", "time", "repeat"]);
const GOAL_EDIT = new Set(["title", "deadline"]);
const WATCH_EDIT = new Set(["query", "until"]);

export function commitTodoEdit(
  file: TodosFile,
  todo: Todo,
  fields: TodoEditFields,
  goals: readonly Goal[],
  userId: string,
  now: Date,
  allow?: ReadonlySet<string>,
): TodosFile {
  const list = allow ?? (todo.kind === "once" ? ONCE_EDIT : REPEAT_EVENT_EDIT);
  if (!Object.keys(fields).every((key) => list.has(key))) {
    throw new TodoTransitionError("不能修改这些字段");
  }
  if (fields.goalId !== undefined && fields.goalId !== null) {
    const active = goals.some((goal) => goal.id === fields.goalId && goal.userId === userId && goal.status === "active");
    if (!active) throw new TodoTransitionError("只能关联进行中的目标");
  }
  return settleTodo(editTodo(file, todo.id, fields, now), todo, now);
}

/** 改了日期、时间或提醒以后，提醒的时间已经过了就换成还没到的一档 */
export function settleTodo(file: TodosFile, before: Todo, now: Date): TodosFile {
  const todo = file.items.find((item) => item.id === before.id);
  if (todo === undefined || todo.kind !== "once" || todo.status !== "open") return file;
  if (todo.date === before.date && todo.time === before.time && todo.remind === before.remind) return file;
  const remind = settleRemind(todo, todo.remind, now);
  return remind === todo.remind ? file : editTodo(file, todo.id, { remind }, now);
}

function codePoints(text: string): number {
  return Array.from(text).length;
}

function fieldValue(record: object, key: string): string | null {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return null;
  const value = (record as Record<string, unknown>)[key];
  if (typeof value === "string") return value;
  return null;
}

function withFrom(
  card: EditConfirm,
  target: object,
): EditConfirm & { from: Record<string, string | null> } {
  const from: Record<string, string | null> = {};
  for (const key of Object.keys(card.changes)) from[key] = fieldValue(target, key);
  return { ...card, from };
}

/** 修改卡上除了改前改后，还写出改完以后几点提醒 */
export interface EditSchedule {
  date: string | null;
  time: string | null;
  remind: string;
}
type PreparedEdit = EditConfirm & {
  from: Record<string, string | null>;
  before?: EditSchedule;
  after?: EditSchedule;
  /** 重复的改前改后 */
  repeats?: { before: string; after: string };
};

export type EditPlan = { ok: true; card: PreparedEdit; note: string | null } | { ok: false; text: string };

const EDIT_MISSING = "没找到要改的那一条，所以没有改。告诉我是哪一条就行。";
const EDIT_ONCE_ONLY = "这条是一次性的，现在还不能直接改成重复。跟我说「每天…」重新记一条，再把原来的删掉就行。";
const EDIT_REPEAT_DATE = "这条是重复的，不能改到某一天；几点做、星期几做都可以改。";

function planTodoEdit(card: EditConfirm, todo: Todo, now: Date): EditPlan {
  const { remindBefore, repeat, ...changes } = card.changes;
  if (todo.kind === "repeat" && todo.repeat !== null) {
    const { date, remind, ...rest } = changes;
    const asksRemind = remind !== undefined || remindBefore !== undefined;
    if (date !== undefined && date !== null) return { ok: false, text: EDIT_REPEAT_DATE };
    const old = draftOf(todo.repeat);
    const moved = rest.time !== undefined || repeat !== undefined;
    if (!moved && Object.keys(rest).length === 0) return { ok: false, text: asksRemind ? "重复的事只在到点时提醒，提醒没有改。" : EDIT_MISSING };
    if (!moved) return { ok: true, card: { ...withFrom({ ...card, changes: rest }, todo) }, note: null };
    const next = repeatOf(repeat ?? old.draft, rest.time === undefined ? old.time : rest.time).repeat;
    const shown = draftOf(next);
    const full: EditConfirm = { ...card, changes: { ...rest, time: shown.time, repeat: shown.draft } };
    return {
      ok: true,
      card: { ...withFrom(full, todo), repeats: { before: repeatSummary(todo.repeat), after: repeatSummary(next) } },
      note: asksRemind ? "重复的事只在到点时提醒。" : null,
    };
  }
  if (repeat !== undefined) return { ok: false, text: EDIT_ONCE_ONLY };
  const asked = changes.remind !== undefined || remindBefore !== undefined;
  if (!asked && changes.date === undefined && changes.time === undefined) return { ok: true, card: withFrom({ ...card, changes }, todo), note: null };
  const planned = schedule({
    date: changes.date === undefined ? todo.date : changes.date,
    time: changes.time === undefined ? todo.time : changes.time,
    remind: changes.remind ?? (remindBefore === undefined ? knownRemind(todo.remind) : null),
    ...(remindBefore === undefined ? {} : { remindBefore }),
  }, now);
  const after: EditSchedule = { date: planned.date, time: planned.time, remind: planned.remind };
  const next = { ...changes };
  if (asked || planned.remind !== todo.remind) next.remind = planned.remind;
  // 去掉日期时，钟点也一起去掉
  if (planned.date === null && todo.time !== null) next.time = null;
  return {
    ok: true,
    card: { ...withFrom({ ...card, changes: next }, todo), before: { date: todo.date, time: todo.time, remind: todo.remind }, after },
    note: asked ? planned.note : null,
  };
}

export function prepareEditCard(
  card: EditConfirm,
  data: { userId: string; todos: readonly Todo[]; goals: readonly Goal[]; watches: readonly Watch[] },
  now: Date,
): EditPlan {
  if (card.target === "todo") {
    const todo = owned(data.todos, data.userId, card.id);
    if (todo === null || todo.status !== "open") return { ok: false, text: EDIT_MISSING };
    return planTodoEdit(card, todo, now);
  }
  if (card.target === "goal") {
    const goal = owned(data.goals, data.userId, card.id);
    if (goal === null || goal.status !== "active") return { ok: false, text: EDIT_MISSING };
    return { ok: true, card: withFrom(card, goal), note: null };
  }
  const watch = owned(data.watches, data.userId, card.id);
  if (watch === null || watch.status !== "active") return { ok: false, text: EDIT_MISSING };
  return { ok: true, card: withFrom(card, watch), note: null };
}

export function prepareProgressCard(
  card: ProgressConfirm,
  goals: readonly Goal[],
  userId: string,
  now: Date,
): { card: ProgressConfirm; notes: string[] } | null {
  const goal = owned(goals, userId, card.goalId);
  if (goal === null || goal.status !== "active") return null;
  const notes: string[] = [];
  const youDo = card.youDo.map(({ remindBefore, ...item }) => {
    const { note, ...when } = schedule({ ...item, ...(remindBefore === undefined ? {} : { remindBefore }) }, now);
    if (note !== null) notes.push(note);
    return { ...item, ...when };
  });
  return { card: { ...card, youDo }, notes };
}

export type AutoWatchBlock = "auto_max" | "blocked_category" | "duplicate_query";

export function gateAutoWatch(
  auto: AutoWatch,
  watches: readonly Watch[],
  rules: { autoMax: number; blockedCategories: readonly string[] },
): { ok: true } | { ok: false; reason: AutoWatchBlock } {
  const active = watches.filter((watch) => watch.status === "active");
  const autoCount = active.filter((watch) => watch.source === "auto").length;
  if (rules.blockedCategories.includes(auto.category)) return { ok: false, reason: "blocked_category" };
  const query = auto.query.trim().toLowerCase();
  const duplicate = active.some((watch) => watch.query.trim().toLowerCase() === query);
  if (duplicate) return { ok: false, reason: "duplicate_query" };
  // 放最后：本来就不该盯的、已经在盯的，不用说「满了」
  if (autoCount >= rules.autoMax) return { ok: false, reason: "auto_max" };
  return { ok: true };
}

export function linkAutoWatch(
  auto: Pick<AutoWatch, "todoId" | "goalId">,
  todos: readonly Todo[],
  goals: readonly Goal[],
  userId: string,
): { todoId: string | null; goalId: string | null } {
  const todo = auto.todoId === null ? null : owned(todos, userId, auto.todoId);
  const goal = auto.goalId === null ? null : owned(goals, userId, auto.goalId);
  const todoId = todo !== null && todo.status === "open" ? todo.id : null;
  const goalId = goal !== null && goal.status === "active" ? goal.id : null;
  if (todoId !== null && goalId !== null) return { todoId, goalId: null };
  return { todoId, goalId };
}

export function defaultUntil(now: Date, defaultDays: number): string {
  return plusDays(localDate(now), defaultDays);
}

function freshId(prefix: "w" | "k", taken: ReadonlySet<string>, random: () => number): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = newId(prefix, shifted(random, attempt));
    if (!taken.has(id)) return id;
  }
  throw new Error(prefix === "w" ? "无法分配追踪编号" : "无法分配情况编号");
}

export function confirmWatchCard(
  watches: WatchesFile,
  card: DraftWatch,
  userId: string,
  now: Date,
  random: () => number,
  watchRules: { checkAt: string; defaultDays: number },
  todo?: Todo | null,
  goalId: string | null = null,
): { watches: WatchesFile; resultIds: string[] } {
  const linked =
    todo !== undefined &&
    todo !== null &&
    todo.userId === userId &&
    todo.status === "open" &&
    todo.kind === "once"
      ? todo
      : null;
  const until =
    card.until ??
    (linked === null ? null : linked.date) ??
    defaultUntil(now, watchRules.defaultDays);
  const watch = buildWatch({
    userId,
    query: card.query,
    source: linked === null ? "explicit" : "with_todo",
    todoId: linked === null ? null : linked.id,
    goalId: linked === null ? goalId : null,
    reason: null,
    until,
    nextCheckAt: nextWatchCheck(now, watchRules.checkAt),
    now,
    random,
    taken: watches.items.map((item) => item.id),
  });
  return { watches: { version: watches.version, items: [...watches.items, watch] }, resultIds: [watch.id] };
}

export function createAutoWatch(
  watches: WatchesFile,
  auto: AutoWatch,
  link: { todoId: string | null; goalId: string | null },
  userId: string,
  now: Date,
  random: () => number,
  watchRules: { checkAt: string; defaultDays: number },
): { watches: WatchesFile; watch: Watch } {
  const watch = buildWatch({
    userId,
    query: auto.query,
    source: "auto",
    todoId: link.todoId,
    goalId: link.goalId,
    reason: auto.reason,
    until: defaultUntil(now, watchRules.defaultDays),
    nextCheckAt: nextWatchCheck(now, watchRules.checkAt),
    now,
    random,
    taken: watches.items.map((item) => item.id),
  });
  return { watches: { version: watches.version, items: [...watches.items, watch] }, watch };
}

function allowedChanges(changes: EditConfirm["changes"], allow: ReadonlySet<string>): boolean {
  const keys = Object.keys(changes);
  return keys.length > 0 && keys.every((key) => allow.has(key));
}

export function confirmEditCard(
  todos: TodosFile,
  goals: GoalsFile,
  watches: WatchesFile,
  card: EditConfirm,
  userId: string,
  now: Date,
  random: () => number,
): { ok: true; todos: TodosFile; goals: GoalsFile; watches: WatchesFile; resultIds: string[] } | { ok: false } {
  if (card.target === "todo") {
    const todo = owned(todos.items, userId, card.id);
    if (todo === null || todo.status !== "open") return { ok: false };
    const allow = todo.kind === "once" ? ONCE_EDIT : REPEAT_CARD_EDIT;
    if (!allowedChanges(card.changes, allow)) return { ok: false };
    const fields: TodoEditFields = {};
    if (card.changes.title !== undefined) fields.title = card.changes.title;
    if (card.changes.date !== undefined) fields.date = card.changes.date;
    if (todo.kind === "repeat" && todo.repeat !== null) {
      const old = draftOf(todo.repeat);
      const { time, repeat } = card.changes;
      if (time !== undefined || repeat !== undefined) fields.repeat = repeatOf(repeat ?? old.draft, time === undefined ? old.time : time).repeat;
    } else if (card.changes.time !== undefined) fields.time = card.changes.time;
    if (card.changes.remind !== undefined) fields.remind = card.changes.remind;
    if (card.changes.goalId !== undefined) fields.goalId = card.changes.goalId;
    try {
      return {
        ok: true,
        todos: commitTodoEdit(todos, todo, fields, goals.items, userId, now),
        goals,
        watches,
        resultIds: [todo.id],
      };
    } catch (error) {
      if (error instanceof TodoTransitionError) return { ok: false };
      throw error;
    }
  }
  if (card.target === "goal") {
    const goal = owned(goals.items, userId, card.id);
    if (goal === null || goal.status !== "active") return { ok: false };
    if (!allowedChanges(card.changes, GOAL_EDIT)) return { ok: false };
    if (card.changes.title !== undefined && (codePoints(card.changes.title) > 40 || codePoints(card.changes.title) < 1)) {
      return { ok: false };
    }
    const fields: { title?: string; deadline?: string | null } = {};
    if (card.changes.title !== undefined) fields.title = card.changes.title;
    if (card.changes.deadline !== undefined) fields.deadline = card.changes.deadline;
    try {
      return {
        ok: true,
        todos,
        goals: editGoal(goals, goal.id, fields, now, random),
        watches,
        resultIds: [goal.id],
      };
    } catch (error) {
      if (error instanceof GoalTransitionError) return { ok: false };
      throw error;
    }
  }
  const watch = owned(watches.items, userId, card.id);
  if (watch === null || watch.status !== "active") return { ok: false };
  if (!allowedChanges(card.changes, WATCH_EDIT)) return { ok: false };
  const next: Watch = {
    ...watch,
    query: card.changes.query ?? watch.query,
    until: card.changes.until === undefined ? watch.until : card.changes.until,
  };
  const parsed = watchSchema.safeParse(next);
  if (!parsed.success) return { ok: false };
  return {
    ok: true,
    todos,
    goals,
    watches: {
      version: watches.version,
      items: watches.items.map((item) => (item.id === parsed.data.id ? parsed.data : item)),
    },
    resultIds: [watch.id],
  };
}

/** 目标情况最多存这么多条（schemas/pa.ts）；满了请用户去掉一条，不替用户删 */
export const GOAL_CONTEXT_MAX = 20;

export function confirmProgressCard(
  goals: GoalsFile,
  todos: TodosFile,
  card: ProgressConfirm,
  messageId: string,
  userId: string,
  now: Date,
  random: () => number,
): { ok: true; goals: GoalsFile; todos: TodosFile; resultIds: string[] } | { ok: false } {
  const goal = owned(goals.items, userId, card.goalId);
  if (goal === null || goal.status !== "active" || goal.context.length >= GOAL_CONTEXT_MAX) return { ok: false };
  const taken = new Set<string>();
  for (const item of goals.items) {
    taken.add(item.id);
    for (const entry of item.context) taken.add(entry.id);
  }
  let entryId: string;
  try {
    entryId = freshId("k", taken, random);
  } catch {
    return { ok: false };
  }
  const context = [...goal.context];
  context.push({
    id: entryId,
    label: card.contextAdd.label,
    text: card.contextAdd.text,
    sourceMessageId: messageId,
    updatedAt: now.toISOString(),
  });
  const nextGoal: Goal = { ...goal, context };
  const parsedGoal = goalSchema.safeParse(nextGoal);
  if (!parsedGoal.success) return { ok: false };
  let file = todos;
  const resultIds: string[] = [];
  try {
    for (const item of card.youDo) {
      const planned = schedule(item, now);
      const created = createTodo(
        file,
        {
          userId,
          title: item.title,
          kind: "once",
          date: planned.date,
          time: planned.time,
          remind: planned.remind,
          repeat: null,
          goalId: goal.id,
          sourceMessageId: messageId,
        },
        now,
        random,
      );
      file = created.file;
      resultIds.push(created.todo.id);
    }
  } catch (error) {
    if (error instanceof TodoTransitionError) return { ok: false };
    throw error;
  }
  return {
    ok: true,
    goals: {
      version: goals.version,
      items: goals.items.map((item) => (item.id === parsedGoal.data.id ? parsedGoal.data : item)),
    },
    todos: file,
    resultIds,
  };
}

export function readEditCard(data: unknown): EditConfirm | null {
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  const parsed = editConfirmSchema.safeParse({
    kind: record.kind,
    target: record.target,
    id: record.id,
    changes: record.changes,
  });
  return parsed.success ? parsed.data : null;
}

export function readProgressCard(data: unknown): ProgressConfirm | null {
  const parsed = progressConfirmSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export function readWatchCard(data: unknown): DraftWatch | null {
  const parsed = draftWatchSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}
