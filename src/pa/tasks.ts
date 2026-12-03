import { taskSchema, type CheckOutcome, type Task } from "../schemas/pa.js";
import { dateSchema } from "../schemas/report.js";
import { localDate, localNineAm } from "./clock.js";
import { newId } from "./ids.js";

export type { CheckOutcome };

export interface ProposeTaskInput {
  userId: string;
  kind: Task["kind"];
  label: string;
  query: string;
  origin: Task["origin"];
  checkDate?: string;
}

export class TaskTransitionError extends Error {
  readonly status: Task["status"];
  readonly action: string;

  constructor(status: Task["status"], action: string) {
    super(`状态 ${status} 不能执行 ${action}`);
    this.name = "TaskTransitionError";
    this.status = status;
    this.action = action;
  }
}

function assertStatus(task: Task, allowed: Task["status"], action: string): void {
  if (task.status !== allowed) {
    throw new TaskTransitionError(task.status, action);
  }
}

function addLocalDays(now: Date, days: number): string {
  const shifted = new Date(now.getTime());
  shifted.setDate(shifted.getDate() + days);
  return localDate(shifted);
}

const STALE_MS = 7 * 24 * 60 * 60 * 1000;

export function proposeTask(input: ProposeTaskInput, now: Date, random: () => number = Math.random): Task {
  const checkDate = input.checkDate === undefined ? addLocalDays(now, 2) : dateSchema.parse(input.checkDate);
  return taskSchema.parse({
    id: newId("t", random),
    userId: input.userId,
    kind: input.kind,
    label: input.label,
    query: input.query,
    origin: input.origin,
    status: "proposed",
    nextCheckAt: localNineAm(checkDate),
    checksLeft: input.kind === "track" ? 5 : 1,
    createdAt: now.toISOString(),
    confirmedAt: null,
    closedAt: null,
  });
}

export function confirmTask(task: Task, now: Date, checkDate?: string): Task {
  assertStatus(task, "proposed", "confirmTask");
  let nextCheckAt = task.nextCheckAt;
  if (checkDate !== undefined) {
    const date = dateSchema.parse(checkDate);
    const today = localDate(now);
    if (date < today) {
      throw new Error(`checkDate ${date} 早于本地日期 ${today}`);
    }
    nextCheckAt = localNineAm(date);
  }
  return {
    ...task,
    status: "active",
    nextCheckAt,
    confirmedAt: now.toISOString(),
  };
}

export function rejectTask(task: Task, now: Date): Task {
  assertStatus(task, "proposed", "rejectTask");
  return {
    ...task,
    status: "rejected",
    nextCheckAt: null,
    closedAt: now.toISOString(),
  };
}

export function expireIfStale(task: Task, now: Date): Task {
  if (task.status !== "proposed") return task;
  if (now.getTime() - new Date(task.createdAt).getTime() <= STALE_MS) return task;
  return {
    ...task,
    status: "expired",
    nextCheckAt: null,
    closedAt: now.toISOString(),
  };
}

export function recordCheck(task: Task, outcome: CheckOutcome, now: Date): Task {
  assertStatus(task, "active", "recordCheck");
  if (task.checksLeft <= 0) {
    return { ...task, checksLeft: 0, nextCheckAt: null };
  }
  const checksLeft = task.checksLeft - 1;
  const finished = outcome === "concluded" || checksLeft === 0;
  return {
    ...task,
    checksLeft,
    nextCheckAt: finished ? null : localNineAm(addLocalDays(now, 2)),
  };
}

export function closeTask(task: Task, now: Date): Task {
  assertStatus(task, "active", "closeTask");
  return {
    ...task,
    status: "done",
    nextCheckAt: null,
    closedAt: now.toISOString(),
  };
}

export function isDue(task: Task, now: Date): boolean {
  if (task.status !== "active" || task.nextCheckAt === null) return false;
  return new Date(task.nextCheckAt).getTime() <= now.getTime();
}
