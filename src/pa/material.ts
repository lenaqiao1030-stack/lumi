import type { ListJobInput } from "../assistant/material.js";
import type { Goal, Material, Todo, Watch } from "../schemas/index.js";
import type { Rules } from "./rules.js";

const DAY_MS = 86_400_000;
const LIST_REFRESH_MS = 7 * DAY_MS;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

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

export interface ListDraft {
  items: { title: string; meta: string; sourceId: string }[];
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

export function latestListMaterial(
  goal: Pick<Goal, "id" | "userId">,
  materials: readonly Material[],
): Material | undefined {
  let best: Material | undefined;
  for (const item of materials) {
    if (item.userId !== goal.userId || item.goalId !== goal.id || item.type !== "list") continue;
    if (
      best === undefined ||
      item.updatedAt > best.updatedAt ||
      (item.updatedAt === best.updatedAt && item.id > best.id)
    ) {
      best = item;
    }
  }
  return best;
}

function listIsStale(material: Material | undefined, atMs: number): boolean {
  if (material === undefined) return true;
  const updated = new Date(material.updatedAt).getTime();
  if (!Number.isFinite(updated)) return true;
  return updated < atMs - LIST_REFRESH_MS;
}

function hasActiveWithGoal(goal: Goal, watches: readonly Watch[]): boolean {
  return watches.some(
    (watch) =>
      watch.userId === goal.userId &&
      watch.goalId === goal.id &&
      watch.source === "with_goal" &&
      watch.status === "active",
  );
}

/** 到点来源与 timer_due 共用:进行中、有随目标追踪,且没有清单或清单早于 7 天前。 */
export function isScheduledListGoal(
  goal: Goal,
  watches: readonly Watch[],
  materials: readonly Material[],
  atMs: number,
): boolean {
  if (goal.status !== "active") return false;
  if (!hasActiveWithGoal(goal, watches)) return false;
  return listIsStale(latestListMaterial(goal, materials), atMs);
}

export function buildListJobInput(input: {
  jobId: string;
  today: string;
  goal: Goal;
  watches: readonly Watch[];
  rules: Rules;
}): ListJobInput | null {
  if (!CLOCK.test(input.rules.list.at)) return null;
  const watch = input.watches
    .filter(
      (item) =>
        item.userId === input.goal.userId &&
        item.goalId === input.goal.id &&
        item.source === "with_goal" &&
        item.status === "active",
    )
    .sort((left, right) => {
      if (left.createdAt < right.createdAt) return -1;
      if (left.createdAt > right.createdAt) return 1;
      if (left.id < right.id) return -1;
      if (left.id > right.id) return 1;
      return 0;
    })[0];
  if (watch === undefined) return null;
  return {
    jobId: input.jobId,
    query: watch.query,
    today: input.today,
    goal: { title: input.goal.title, deadline: input.goal.deadline },
    goalContext: input.goal.context.map((item) => ({ label: item.label, text: item.text })),
  };
}

export function writeListMaterial(input: {
  existing: Material | null;
  id: string;
  userId: string;
  goalId: string;
  now: string;
  draft: ListDraft;
  sources: BriefSourceRef[];
}): Material {
  const content = {
    type: "list" as const,
    items: input.draft.items.map((item) => ({
      title: item.title,
      meta: item.meta,
      sourceId: item.sourceId,
    })),
  };
  const sources = input.sources.map((item) => ({ id: item.id, title: item.title, url: item.url }));
  if (input.existing === null) {
    return {
      id: input.id,
      userId: input.userId,
      todoId: null,
      goalId: input.goalId,
      type: "list",
      title: "清单",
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
