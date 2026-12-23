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
import { GoalTransitionError, createGoal, editGoal } from "./goals.js";
import { newId } from "./ids.js";
import type { Rules } from "./rules.js";
import { TodoTransitionError, createTodo, editTodo, type TodoEditFields } from "./todos.js";

const WEEK = ["日", "一", "二", "三", "四", "五", "六"] as const;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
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
  text: string;
  aboutYou: string;
  memory: { line: number; text: string }[];
  history: { role: "user" | "lumi"; text: string }[];
  goals: { id: string; title: string; deadline: string | null; context: { id: string; label: string; text: string }[] }[];
  todos: { id: string; title: string; date: string | null; time: string | null; goalId: string | null }[];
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

function historyText(message: Message): string {
  const card = message.card;
  if (card === null) return message.text;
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
  const todos = data.todos
    .filter((todo) => todo.userId === data.userId && todo.status === "open")
    .sort(compareTodo)
    .slice(0, 50)
    .map((todo) => ({
      id: todo.id,
      title: todo.title,
      date: todo.date,
      time: todo.time,
      goalId: todo.goalId,
    }));
  return {
    jobId,
    today: localDate(now),
    weekday: weekdayName(now),
    text: newMessage.text,
    aboutYou: data.aboutYou,
    memory: data.memory.flatMap((item) => {
      if (typeof item.line !== "number" || !Number.isInteger(item.line)) return [];
      return [{ line: item.line, text: item.text }];
    }),
    history,
    goals,
    todos,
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
  } else if (nextTime === null && nextRemind === "hour_before") {
    nextRemind = "same_day_0800";
  }
  return { date, time: nextTime, remind: nextRemind };
}

export function correctTodoCard(card: DraftTodo, goals: readonly Goal[], userId: string): DraftTodo {
  const active = new Set(
    goals.filter((goal) => goal.userId === userId && goal.status === "active").map((goal) => goal.id),
  );
  let goalId = card.goalId;
  if (goalId !== null && !active.has(goalId)) goalId = null;
  const schedule = correctSchedule(card.date, card.time, card.remind);
  return { ...card, goalId, time: schedule.time, remind: schedule.remind };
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
  const corrected = correctTodoCard(card, goals, userId);
  const created = createTodo(
    todos,
    {
      userId,
      title: corrected.title,
      kind: "once",
      date: corrected.date,
      time: corrected.time,
      remind: corrected.remind,
      repeat: null,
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
const REPEAT_CARD_EDIT = new Set(["title", "goalId"]);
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
  return editTodo(file, todo.id, fields, now);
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

export function prepareEditCard(
  card: EditConfirm,
  data: { userId: string; todos: readonly Todo[]; goals: readonly Goal[]; watches: readonly Watch[] },
): (EditConfirm & { from: Record<string, string | null> }) | null {
  if (card.target === "todo") {
    const todo = owned(data.todos, data.userId, card.id);
    if (todo === null || todo.status !== "open") return null;
    return withFrom(card, todo);
  }
  if (card.target === "goal") {
    const goal = owned(data.goals, data.userId, card.id);
    if (goal === null || goal.status !== "active") return null;
    return withFrom(card, goal);
  }
  const watch = owned(data.watches, data.userId, card.id);
  if (watch === null || watch.status !== "active") return null;
  return withFrom(card, watch);
}

export function prepareProgressCard(
  card: ProgressConfirm,
  goals: readonly Goal[],
  userId: string,
): ProgressConfirm | null {
  const goal = owned(goals, userId, card.goalId);
  if (goal === null || goal.status !== "active") return null;
  return {
    ...card,
    youDo: card.youDo.map((item) => {
      const schedule = correctSchedule(item.date, item.time, item.remind);
      return { ...item, date: schedule.date, time: schedule.time, remind: schedule.remind };
    }),
  };
}

export type AutoWatchBlock = "auto_max" | "blocked_category" | "duplicate_query";

export function gateAutoWatch(
  auto: AutoWatch,
  watches: readonly Watch[],
  rules: { autoMax: number; blockedCategories: readonly string[] },
): { ok: true } | { ok: false; reason: AutoWatchBlock } {
  const active = watches.filter((watch) => watch.status === "active");
  const autoCount = active.filter((watch) => watch.source === "auto").length;
  if (autoCount >= rules.autoMax) return { ok: false, reason: "auto_max" };
  if (rules.blockedCategories.includes(auto.category)) return { ok: false, reason: "blocked_category" };
  const query = auto.query.trim().toLowerCase();
  const duplicate = active.some((watch) => watch.query.trim().toLowerCase() === query);
  if (duplicate) return { ok: false, reason: "duplicate_query" };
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
    goalId: null,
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
    if (card.changes.time !== undefined) fields.time = card.changes.time;
    if (card.changes.remind !== undefined) fields.remind = card.changes.remind;
    if (card.changes.goalId !== undefined) fields.goalId = card.changes.goalId;
    try {
      return {
        ok: true,
        todos: commitTodoEdit(todos, todo, fields, goals.items, userId, now, allow),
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
  if (goal === null || goal.status !== "active") return { ok: false };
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
  const context = goal.context.length >= 20 ? goal.context.slice(goal.context.length - 19) : [...goal.context];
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
      const schedule = correctSchedule(item.date, item.time, item.remind);
      const created = createTodo(
        file,
        {
          userId,
          title: item.title,
          kind: "once",
          date: schedule.date,
          time: schedule.time,
          remind: schedule.remind,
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
