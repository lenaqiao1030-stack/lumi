import {
  goalSchema,
  type Goal,
  type GoalsFile,
  type Material,
  type Todo,
} from "../schemas/index.js";
import { newId } from "./ids.js";

export class GoalTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoalTransitionError";
  }
}

export interface GoalContextInput {
  label: string;
  text: string;
  sourceMessageId: string | null;
}

export interface CreateGoalInput {
  userId: string;
  title: string;
  deadline: string | null;
  context: GoalContextInput[];
  sourceMessageId: string | null;
}

export interface GoalEditFields {
  title?: string;
  deadline?: string | null;
  context?: { label: string; text: string }[];
}

export interface GoalStats {
  days: number;
  doneTodos: number;
  materials: number;
}

export type ContextParse =
  | { ok: true; items: { label: string; text: string }[] }
  | { ok: false; line: number; reason: string };

const DAY = /^(\d{4}-\d{2}-\d{2})/;

function issueText(error: { issues: { message: string }[] }): string {
  const text = error.issues.map((issue) => issue.message).join("；");
  return text.length > 0 ? text : "目标内容未通过校验";
}

function shifted(random: () => number, attempt: number): () => number {
  return () => {
    const raw = random();
    const base = Number.isFinite(raw) ? raw : 0;
    const value = base + attempt / 36;
    return value - Math.floor(value);
  };
}

function takenIds(file: GoalsFile): Set<string> {
  const taken = new Set<string>();
  for (const goal of file.items) {
    taken.add(goal.id);
    for (const entry of goal.context) taken.add(entry.id);
  }
  return taken;
}

function freshId(prefix: "g" | "k", taken: ReadonlySet<string>, random: () => number): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = newId(prefix, shifted(random, attempt));
    if (!taken.has(id)) return id;
  }
  throw new GoalTransitionError(prefix === "g" ? "无法分配目标编号" : "无法分配情况编号");
}

function activeGoal(file: GoalsFile, goalId: string): Goal {
  const goal = file.items.find((item) => item.id === goalId);
  if (goal === undefined) throw new GoalTransitionError("没有这个目标");
  if (goal.status !== "active") throw new GoalTransitionError("这个目标不是进行中");
  return goal;
}

function save(file: GoalsFile, goal: Goal): GoalsFile {
  const parsed = goalSchema.safeParse(goal);
  if (!parsed.success) throw new GoalTransitionError(issueText(parsed.error));
  return {
    version: file.version,
    items: file.items.map((item) => (item.id === parsed.data.id ? parsed.data : item)),
  };
}

export function createGoal(
  file: GoalsFile,
  input: CreateGoalInput,
  now: Date,
  random: () => number = Math.random,
): { file: GoalsFile; goal: Goal } {
  const iso = now.toISOString();
  const taken = takenIds(file);
  const id = freshId("g", taken, random);
  taken.add(id);
  const context = input.context.map((item) => {
    const entryId = freshId("k", taken, random);
    taken.add(entryId);
    return {
      id: entryId,
      label: item.label,
      text: item.text,
      sourceMessageId: item.sourceMessageId,
      updatedAt: iso,
    };
  });
  const parsed = goalSchema.safeParse({
    id,
    userId: input.userId,
    title: input.title,
    deadline: input.deadline,
    status: "active",
    context,
    endedAt: null,
    sourceMessageId: input.sourceMessageId,
    createdAt: iso,
  });
  if (!parsed.success) throw new GoalTransitionError(issueText(parsed.error));
  return { file: { version: file.version, items: [...file.items, parsed.data] }, goal: parsed.data };
}

function rebuildContext(
  goal: Goal,
  items: readonly { label: string; text: string }[],
  now: Date,
  random: () => number,
  taken: Set<string>,
): Goal["context"] {
  const used = new Set<string>();
  const iso = now.toISOString();
  return items.map((item) => {
    const found = goal.context.find(
      (entry) => !used.has(entry.id) && entry.label === item.label && entry.text === item.text,
    );
    if (found !== undefined) {
      used.add(found.id);
      return found;
    }
    const id = freshId("k", taken, random);
    taken.add(id);
    return { id, label: item.label, text: item.text, sourceMessageId: null, updatedAt: iso };
  });
}

export function editGoal(
  file: GoalsFile,
  goalId: string,
  fields: GoalEditFields,
  now: Date,
  random: () => number = Math.random,
): GoalsFile {
  const goal = activeGoal(file, goalId);
  const next: Goal = { ...goal, context: [...goal.context] };
  if (fields.title !== undefined) next.title = fields.title;
  if (fields.deadline !== undefined) next.deadline = fields.deadline;
  if (fields.context !== undefined) next.context = rebuildContext(goal, fields.context, now, random, takenIds(file));
  return save(file, next);
}

function closeGoal(file: GoalsFile, goalId: string, status: "achieved" | "abandoned", now: Date): GoalsFile {
  const goal = activeGoal(file, goalId);
  return save(file, { ...goal, status, endedAt: now.toISOString() });
}

export function achieveGoal(file: GoalsFile, goalId: string, now: Date): GoalsFile {
  return closeGoal(file, goalId, "achieved", now);
}

export function abandonGoal(file: GoalsFile, goalId: string, now: Date): GoalsFile {
  return closeGoal(file, goalId, "abandoned", now);
}

export function setGoalDeadline(file: GoalsFile, goalId: string, date: string, now: Date): GoalsFile {
  const goal = activeGoal(file, goalId);
  if (!Number.isFinite(now.getTime())) throw new GoalTransitionError("时间不对");
  return save(file, { ...goal, deadline: date });
}

function calendarDay(iso: string): string {
  return DAY.exec(iso)?.[1] ?? "";
}

function daySpan(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 1;
  return Math.max(1, Math.round((end - start) / 86_400_000));
}

export function goalStats(
  goal: Goal,
  todos: readonly Todo[],
  materials: readonly Material[],
  today: string,
): GoalStats {
  const end = goal.endedAt === null ? today : calendarDay(goal.endedAt);
  const todoIds = new Set(todos.filter((todo) => todo.goalId === goal.id).map((todo) => todo.id));
  return {
    days: daySpan(calendarDay(goal.createdAt), end),
    doneTodos: todos.filter((todo) => todo.goalId === goal.id && todo.status === "done").length,
    materials: materials.filter(
      (item) => item.goalId === goal.id || (item.todoId !== null && todoIds.has(item.todoId)),
    ).length,
  };
}

function lineReason(label: string, text: string): string | null {
  const labelLen = Array.from(label).length;
  const textLen = Array.from(text).length;
  if (labelLen < 1 || labelLen > 6) return "标签最多 6 个字";
  if (textLen === 0) return "内容不能为空";
  if (textLen > 60) return "内容最多 60 个字";
  return null;
}

export function parseContextLines(text: string): ContextParse {
  const lines = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const items: { label: string; text: string }[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.length === 0) continue;
    const full = line.indexOf("：");
    const half = line.indexOf(":");
    const cut = full >= 0 && half >= 0 ? Math.min(full, half) : Math.max(full, half);
    const label = cut < 0 ? "情况" : line.slice(0, cut);
    const body = cut < 0 ? line : line.slice(cut + 1);
    const reason = lineReason(label, body);
    const lineNo = index + 1;
    if (reason !== null) return { ok: false, line: lineNo, reason };
    if (items.length >= 20) return { ok: false, line: lineNo, reason: "最多 20 条" };
    items.push({ label, text: body });
  }
  return { ok: true, items };
}
