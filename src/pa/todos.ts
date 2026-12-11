import { todoSchema, type Todo, type TodosFile } from "../schemas/index.js";
import { newId } from "./ids.js";

export class TodoTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TodoTransitionError";
  }
}

export interface CreateTodoInput {
  userId: string;
  title: string;
  kind: Todo["kind"];
  date: string | null;
  time: string | null;
  remind: Todo["remind"];
  repeat: Todo["repeat"];
  goalId: string | null;
  sourceMessageId: string | null;
}

export interface TodoEditFields {
  title?: string;
  date?: string | null;
  time?: string | null;
  remind?: Todo["remind"];
  repeat?: Todo["repeat"];
  goalId?: string | null;
}

export interface TimeLabel {
  text: string;
  tone: "soon" | "overdue" | "plain";
}

const WEEK = ["日", "一", "二", "三", "四", "五", "六"] as const;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function issueText(error: { issues: { message: string }[] }): string {
  const text = error.issues.map((issue) => issue.message).join("；");
  return text.length > 0 ? text : "待办内容未通过校验";
}

function shifted(random: () => number, attempt: number): () => number {
  return () => {
    const raw = random();
    const base = Number.isFinite(raw) ? raw : 0;
    const value = base + attempt / 36;
    return value - Math.floor(value);
  };
}

function utcMidnight(isoDate: string): number {
  const match = DATE.exec(isoDate);
  const year = Number(match?.[1]);
  const month = Number(match?.[2]);
  const day = Number(match?.[3]);
  return Date.UTC(year, month - 1, day);
}

function diffDays(from: string, to: string): number {
  return Math.round((utcMidnight(to) - utcMidnight(from)) / 86_400_000);
}

function weekIndex(isoDate: string): number {
  return new Date(utcMidnight(isoDate)).getUTCDay();
}

function monthDay(isoDate: string): string {
  const match = DATE.exec(isoDate);
  return `${Number(match?.[2])}月${Number(match?.[3])}日`;
}

function compareTodo(left: Todo, right: Todo): number {
  if (left.order !== right.order) return left.order - right.order;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

export function sortedOpen(file: TodosFile, userId: string): Todo[] {
  return file.items.filter((todo) => todo.userId === userId && todo.status === "open").sort(compareTodo);
}

function findTodo(file: TodosFile, todoId: string): Todo {
  const todo = file.items.find((item) => item.id === todoId);
  if (todo === undefined) throw new TodoTransitionError("没有这条待办");
  return todo;
}

function save(file: TodosFile, todo: Todo): TodosFile {
  const parsed = todoSchema.safeParse(todo);
  if (!parsed.success) throw new TodoTransitionError(issueText(parsed.error));
  return {
    version: file.version,
    items: file.items.map((item) => (item.id === parsed.data.id ? parsed.data : item)),
  };
}

export function createTodo(
  file: TodosFile,
  input: CreateTodoInput,
  now: Date,
  random: () => number = Math.random,
): { file: TodosFile; todo: Todo } {
  const iso = now.toISOString();
  const max = file.items
    .filter((todo) => todo.userId === input.userId && todo.status !== "deleted")
    .reduce((highest, todo) => Math.max(highest, todo.order), -1);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = newId("t", shifted(random, attempt));
    if (file.items.some((item) => item.id === id)) continue;
    const parsed = todoSchema.safeParse({
      id,
      userId: input.userId,
      title: input.title,
      kind: input.kind,
      date: input.date,
      time: input.time,
      remind: input.remind,
      repeat: input.repeat,
      repeatLog: null,
      goalId: input.goalId,
      order: max + 1,
      status: "open",
      doneAt: null,
      deletedAt: null,
      lastTouchedAt: iso,
      trimAsked: false,
      sourceMessageId: input.sourceMessageId,
      createdAt: iso,
    });
    if (!parsed.success) throw new TodoTransitionError(issueText(parsed.error));
    return { file: { version: file.version, items: [...file.items, parsed.data] }, todo: parsed.data };
  }
  throw new TodoTransitionError("无法分配待办编号");
}

export function completeTodo(file: TodosFile, todoId: string, now: Date): TodosFile {
  const todo = findTodo(file, todoId);
  if (todo.status !== "open") throw new TodoTransitionError("这条待办不是进行中");
  const iso = now.toISOString();
  return save(file, { ...todo, status: "done", doneAt: iso, lastTouchedAt: iso });
}

export function undoDone(file: TodosFile, todoId: string, now: Date): TodosFile {
  const todo = findTodo(file, todoId);
  if (todo.status !== "done") throw new TodoTransitionError("这条待办还没完成");
  return save(file, { ...todo, status: "open", doneAt: null, lastTouchedAt: now.toISOString() });
}

export function editTodo(file: TodosFile, todoId: string, fields: TodoEditFields, now: Date): TodosFile {
  const todo = findTodo(file, todoId);
  if (todo.status === "deleted") throw new TodoTransitionError("这条待办已经删除");
  const next: Todo = { ...todo, lastTouchedAt: now.toISOString() };
  if (fields.title !== undefined) next.title = fields.title;
  if (fields.date !== undefined) next.date = fields.date;
  if (fields.time !== undefined) next.time = fields.time;
  if (fields.remind !== undefined) next.remind = fields.remind;
  if (fields.repeat !== undefined) next.repeat = fields.repeat;
  if (fields.goalId !== undefined) next.goalId = fields.goalId;
  return save(file, next);
}

export function moveTodo(file: TodosFile, todoId: string, toIndex: number, now: Date): TodosFile {
  const subject = findTodo(file, todoId);
  if (subject.status !== "open") throw new TodoTransitionError("只能调整进行中的待办");
  const open = sortedOpen(file, subject.userId);
  const index = open.findIndex((todo) => todo.id === todoId);
  if (index < 0 || toIndex < 0 || toIndex >= open.length) throw new TodoTransitionError("这个位置不存在");
  const next = open.slice();
  const [picked] = next.splice(index, 1);
  if (picked === undefined) throw new TodoTransitionError("没有这条待办");
  next.splice(toIndex, 0, picked);
  const orderOf = new Map(next.map((todo, position) => [todo.id, position]));
  const iso = now.toISOString();
  const items = file.items.map((todo) => {
    const order = orderOf.get(todo.id);
    if (order === undefined || (todo.order === order && todo.id !== todoId)) return todo;
    if (todo.id === todoId) return { ...todo, order, lastTouchedAt: iso };
    return { ...todo, order };
  });
  return {
    version: file.version,
    items: items.map((todo) => {
      const parsed = todoSchema.safeParse(todo);
      if (!parsed.success) throw new TodoTransitionError(issueText(parsed.error));
      return parsed.data;
    }),
  };
}

export function deleteTodo(file: TodosFile, todoId: string, now: Date): TodosFile {
  const todo = findTodo(file, todoId);
  if (todo.status !== "open" && todo.status !== "done") throw new TodoTransitionError("这条待办已经删除");
  const iso = now.toISOString();
  return save(file, { ...todo, status: "deleted", deletedAt: iso, lastTouchedAt: iso });
}

export function setTodoDate(file: TodosFile, todoId: string, date: string | null, time: string | null, now: Date): TodosFile {
  const todo = findTodo(file, todoId);
  if (todo.kind !== "once") throw new TodoTransitionError("重复待办不能改日期");
  if (todo.status === "deleted") throw new TodoTransitionError("这条待办已经删除");
  if (time !== null && date === null) throw new TodoTransitionError("填了时间就要填日期");
  return save(file, { ...todo, date, time, lastTouchedAt: now.toISOString() });
}

export function timeLabel(todo: Todo, today: string, nowTime: string): TimeLabel | null {
  if (nowTime === "\0" || todo.kind !== "once" || todo.date === null) return null;
  if (!DATE.test(today) || !DATE.test(todo.date)) return null;
  const delta = diffDays(todo.date, today);
  if (delta > 0) return { text: `已过期 ${delta} 天`, tone: "overdue" };
  if (delta === 0) return { text: todo.time === null ? "今天" : `今天 ${todo.time}`, tone: "soon" };
  if (delta === -1) return { text: todo.time === null ? "明天" : `明天 ${todo.time}`, tone: "soon" };
  if (delta <= -2 && delta >= -6) {
    const week = WEEK[weekIndex(todo.date)] ?? "日";
    return { text: todo.time === null ? `周${week}` : `周${week} ${todo.time}`, tone: "plain" };
  }
  return { text: monthDay(todo.date), tone: "plain" };
}
