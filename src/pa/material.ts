import type { ListJobInput } from "../assistant/material.js";
import type { Goal, Material, Source, Todo, Watch } from "../schemas/index.js";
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

/** 到点来源用：还没有速览，或速览的 recent 为空。 */
export function isScheduledBriefTodo(todo: Todo, watches: readonly Watch[], materials: readonly Material[]): boolean {
  if (!isLiveBriefTodo(todo, watches)) return false;
  const brief = materials.find((item) => item.userId === todo.userId && item.todoId === todo.id && item.type === "brief");
  if (brief === undefined || brief.content.type !== "brief") return brief === undefined;
  return brief.content.recent.length === 0;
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
  if (existing === null) return true;
  return existing.type === "brief" && existing.content.type === "brief" && existing.content.recent.length === 0;
}

interface BriefNote {
  text: string;
  sourceIds: string[];
}

function sourceNumber(id: string): number {
  const match = /^s(\d+)$/.exec(id);
  if (match === null) return 0;
  const value = Number(match[1]);
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function copySource(source: { id: string; title: string; url: string; publisher?: string }): Source {
  const next: Source = { id: source.id, title: source.title, url: source.url };
  if (source.publisher !== undefined) next.publisher = source.publisher;
  return next;
}

function copyNotes(material: Material | null): BriefNote[] {
  if (material === null || material.content.type !== "brief" || material.content.notes === undefined) return [];
  return material.content.notes.map((note) => ({ text: note.text, sourceIds: [...note.sourceIds] }));
}

function briefContent(draft: BriefDraft, notes: readonly BriefNote[]): Extract<Material["content"], { type: "brief" }> {
  const content = {
    type: "brief" as const,
    recent: draft.recent.map((item) => ({
      text: item.text,
      sourceIds: [...item.sourceIds],
      needsDecision: item.needsDecision,
    })),
    questions: draft.questions.map((item) => ({ text: item.text })),
  };
  if (notes.length === 0) return content;
  return { ...content, notes: notes.map((note) => ({ text: note.text, sourceIds: [...note.sourceIds] })) };
}

function remapNoteSources(
  existing: Material,
  incoming: readonly BriefSourceRef[],
  notes: readonly BriefNote[],
): { sources: Source[]; notes: BriefNote[] } {
  const cited = new Set(notes.flatMap((note) => note.sourceIds));
  const kept = existing.sources
    .filter((source) => cited.has(source.id))
    .sort((left, right) => sourceNumber(left.id) - sourceNumber(right.id) || left.id.localeCompare(right.id));
  let max = 0;
  for (const source of incoming) max = Math.max(max, sourceNumber(source.id));
  const mapping = new Map<string, string>();
  const appended: Source[] = [];
  for (const source of kept) {
    max += 1;
    const id = `s${max}`;
    mapping.set(source.id, id);
    appended.push(copySource({ ...source, id }));
  }
  return {
    sources: [...incoming.map((source) => copySource(source)), ...appended],
    notes: notes.map((note) => ({
      text: note.text,
      sourceIds: note.sourceIds.flatMap((id) => {
        const mapped = mapping.get(id);
        return mapped === undefined ? [] : [mapped];
      }),
    })),
  };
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
  const existing = input.existing;
  const notes = copyNotes(existing);
  const remapped =
    existing !== null && existing.content.type === "brief" && (existing.content.recent.length > 0 || notes.length > 0)
      ? remapNoteSources(existing, input.sources, notes)
      : null;
  const content = briefContent(input.draft, remapped?.notes ?? notes);
  const sources = remapped?.sources ?? input.sources.map((item) => copySource(item));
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

/** 补充最多存这么多条（schemas/pa.ts）；满了请用户去掉一条，不替用户删 */
export const BRIEF_NOTES_MAX = 10;

/** 去掉一条补充。位置和原文对得上才去；剩下什么都没有时返回 null，整份去掉 */
export function dropBriefNote(material: Material, at: number, text: string): Material | null {
  const notes = copyNotes(material);
  const gone = notes[at];
  if (material.content.type !== "brief" || gone === undefined || gone.text !== text) return material;
  const kept = notes.filter((_, index) => index !== at);
  if (kept.length === 0 && material.content.recent.length === 0) return null;
  const used = new Set([...material.content.recent, ...kept].flatMap((item) => item.sourceIds));
  return {
    ...material,
    content: briefContent(material.content, kept),
    sources: material.sources.filter((source) => used.has(source.id) || !gone.sourceIds.includes(source.id)),
  };
}

/** 满了返回 null，一条都不丢 */
export function addBriefNote(input: {
  existing: Material | null;
  id: string;
  userId: string;
  todoId: string;
  now: string;
  text: string;
  sources: readonly { url: string; title: string; publisher?: string }[];
}): Material | null {
  const previous = copyNotes(input.existing);
  if (previous.length >= BRIEF_NOTES_MAX) return null;
  let max = 0;
  for (const source of input.existing?.sources ?? []) max = Math.max(max, sourceNumber(source.id));
  const sourceIds: string[] = [];
  const added: Source[] = [];
  for (const source of input.sources) {
    max += 1;
    const id = `s${max}`;
    sourceIds.push(id);
    added.push(copySource({ id, url: source.url, title: source.title, publisher: source.publisher }));
  }
  const notes = [{ text: input.text, sourceIds }, ...previous];
  const recent = input.existing?.content.type === "brief" ? input.existing.content.recent : [];
  const questions = input.existing?.content.type === "brief" ? input.existing.content.questions : [];
  const content = briefContent({ recent, questions }, notes);
  const sources = [...(input.existing?.sources ?? []), ...added];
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
