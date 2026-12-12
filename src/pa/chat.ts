import {
  draftGoalSchema,
  draftTodoSchema,
  type DraftGoal,
  type DraftTodo,
} from "../schemas/chat.js";
import {
  watchSchema,
  type Goal,
  type GoalsFile,
  type Message,
  type Todo,
  type TodosFile,
  type Watch,
  type WatchesFile,
} from "../schemas/index.js";
import { localDate } from "./clock.js";
import { createGoal } from "./goals.js";
import { newId } from "./ids.js";
import type { Rules } from "./rules.js";
import { createTodo } from "./todos.js";

const WEEK = ["日", "一", "二", "三", "四", "五", "六"] as const;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface ChatBuildData {
  userId: string;
  aboutYou: string;
  memory: { text: string; updatedAt: string }[];
  messages: Message[];
  goals: Goal[];
  todos: Todo[];
}

export interface ChatJobInput {
  jobId: string;
  today: string;
  weekday: string;
  text: string;
  aboutYou: string;
  memory: { text: string; updatedAt: string }[];
  history: { role: "user" | "lumi"; text: string }[];
  goals: { id: string; title: string; deadline: string | null; context: { label: string; text: string }[] }[];
  todos: { id: string; title: string; date: string | null; time: string | null; goalId: string | null }[];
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
      context: goal.context.map((item) => ({ label: item.label, text: item.text })),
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
    memory: data.memory.map((item) => ({ text: item.text, updatedAt: item.updatedAt })),
    history,
    goals,
    todos,
  };
}

export function correctTodoCard(card: DraftTodo, goals: readonly Goal[], userId: string): DraftTodo {
  const active = new Set(
    goals.filter((goal) => goal.userId === userId && goal.status === "active").map((goal) => goal.id),
  );
  let goalId = card.goalId;
  if (goalId !== null && !active.has(goalId)) goalId = null;
  let time = card.time;
  let remind = card.remind;
  if (card.date === null) {
    time = null;
    remind = "none";
  }
  if (time === null && remind === "hour_before") remind = "same_day_0800";
  return { ...card, goalId, time, remind };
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
  source: "with_goal" | "with_todo";
  todoId: string | null;
  goalId: string | null;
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
    reason: null,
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
