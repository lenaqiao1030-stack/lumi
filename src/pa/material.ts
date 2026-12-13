import type { Goal, Material, Todo, Watch } from "../schemas/index.js";
import type { Rules } from "./rules.js";

export interface BriefAssembly {
  jobId: string;
  query: string;
  today: string;
  todo: { title: string; date: string; time: string | null };
  goalContext: { label: string; text: string }[];
}

export interface BriefDraft {
  recent: { text: string; sourceIds: string[]; needsDecision: boolean }[];
  questions: { text: string }[];
}

export interface BriefSourceRef {
  id: string;
  title: string;
  url: string;
}

function activeWatches(todo: Todo, watches: readonly Watch[]): Watch[] {
  return watches
    .filter((watch) => watch.userId === todo.userId && watch.todoId === todo.id && watch.status === "active")
    .sort((left, right) => {
      if (left.createdAt < right.createdAt) return -1;
      if (left.createdAt > right.createdAt) return 1;
      if (left.id < right.id) return -1;
      if (left.id > right.id) return 1;
      return 0;
    });
}

export function hasBriefMaterial(todo: Pick<Todo, "id" | "userId">, materials: readonly Material[]): boolean {
  return materials.some((item) => item.userId === todo.userId && item.todoId === todo.id && item.type === "brief");
}

/** 一次性、未完成、有日期、挂着进行中的追踪。重写不要求「还没有速览」。 */
export function isLiveBriefTodo(todo: Todo, watches: readonly Watch[]): boolean {
  if (todo.status !== "open" || todo.kind !== "once" || todo.date === null) return false;
  return activeWatches(todo, watches).length > 0;
}

/** 到点来源用：还没有速览才产生。 */
export function isScheduledBriefTodo(todo: Todo, watches: readonly Watch[], materials: readonly Material[]): boolean {
  return isLiveBriefTodo(todo, watches) && !hasBriefMaterial(todo, materials);
}

export function buildBriefJobInput(input: {
  jobId: string;
  today: string;
  todo: Todo;
  watches: readonly Watch[];
  goals: readonly Goal[];
  rules: Rules;
}): BriefAssembly | null {
  if (!Number.isInteger(input.rules.brief.daysBefore) || input.rules.brief.daysBefore < 1) return null;
  if (input.todo.date === null) return null;
  const watch = activeWatches(input.todo, input.watches)[0];
  if (watch === undefined) return null;
  const goal =
    input.todo.goalId === null
      ? undefined
      : input.goals.find((item) => item.id === input.todo.goalId && item.userId === input.todo.userId);
  return {
    jobId: input.jobId,
    query: watch.query,
    today: input.today,
    todo: { title: input.todo.title, date: input.todo.date, time: input.todo.time },
    goalContext: goal === undefined ? [] : goal.context.map((item) => ({ label: item.label, text: item.text })),
  };
}

export function shouldCreateReadySuggestion(existing: Material | null): boolean {
  return existing === null;
}

export function writeBriefMaterial(input: {
  existing: Material | null;
  id: string;
  userId: string;
  todoId: string;
  now: string;
  draft: BriefDraft;
  sources: BriefSourceRef[];
}): Material {
  const content = {
    type: "brief" as const,
    recent: input.draft.recent.map((item) => ({
      text: item.text,
      sourceIds: [...item.sourceIds],
      needsDecision: item.needsDecision,
    })),
    questions: input.draft.questions.map((item) => ({ text: item.text })),
  };
  const sources = input.sources.map((item) => ({ id: item.id, title: item.title, url: item.url }));
  if (input.existing === null) {
    return {
      id: input.id,
      userId: input.userId,
      todoId: input.todoId,
      goalId: null,
      type: "brief",
      title: "速览",
      content,
      sources,
      updatedAt: input.now,
      createdAt: input.now,
    };
  }
  return {
    ...input.existing,
    content,
    sources,
    updatedAt: input.now,
  };
}
