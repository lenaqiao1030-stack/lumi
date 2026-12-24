import {
  defaultSettings,
  jobsFileSchema,
  materialsFileSchema,
  runsFileSchema,
  stopsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Job,
  type Run,
  type Stop,
  type Watch,
} from "../schemas/index.js";
import type { Store } from "../store/index.js";
import { restUntil } from "./number-schedule.js";
import type { Rules } from "./rules.js";
import { briefSource, slotToday, type DuePoint, type TimerData } from "./timers.js";

/** 同一天、同一件事最多开始几次；进程反复中断时不会一直花钱 */
const MAX_CHECKS = 3;
const MAX_BRIEFS = 2;
const BRIEF_RETRY_MINUTES = 10;

/** 算「今天还欠什么」要读的数据文件 */
export const CATCH_UP_FILES = ["watches", "todos", "runs", "jobs", "materials", "stops"] as const;

export interface CatchUpData extends TimerData {
  runs: readonly Run[];
  jobs: readonly Job[];
  /** 额度不够停下的 */
  stops?: readonly Stop[];
}

export function readCatchUpData(store: Store, userId: string): CatchUpData {
  const own = <T extends { userId: string }>(items: readonly T[]): T[] => items.filter((item) => item.userId === userId);
  return {
    watches: own(store.read("watches", watchesFileSchema, { version: 1, items: [] }).items),
    todos: own(store.read("todos", todosFileSchema, { version: 1, items: [] }).items),
    runs: own(store.read("runs", runsFileSchema, { version: 1, items: [] }).items),
    jobs: own(store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items),
    materials: own(store.read("materials", materialsFileSchema, { version: 1, items: [] }).items),
    stops: own(store.read("stops", stopsFileSchema, { version: 1, items: [] }).items),
    goals: [],
    settings: defaultSettings(),
  };
}

function newest(runs: readonly Run[]): Run | undefined {
  return runs.reduce<Run | undefined>((best, run) => (best === undefined || run.createdAt >= best.createdAt ? run : best), undefined);
}

/** 第一次还没查完（中断了，或排着队就重启了）：不等 09:00，打开页面就接着查 */
export function firstCheckOwed(watch: Watch, data: Pick<CatchUpData, "runs" | "jobs"> & { stops?: readonly Pick<Stop, "targetId">[] }): boolean {
  return watch.status === "active"
    && !data.runs.some((run) => run.watchId === watch.id)
    && !(data.stops ?? []).some((stop) => stop.targetId === watch.id)
    && data.jobs.filter((job) => job.kind === "check" && job.targetId === watch.id).length < MAX_CHECKS;
}

/**
 * 今天的到点里还欠着的追踪和事前备资料。只看数据，不看谁在什么时候醒着，
 * 所以打开时补、每天替大家看一遍、重启后接着做，算出来的是同一份。
 * 正在做的也算欠着：中断后留下的「正在做」和真的正在做，数据里分不出来，由调用方先看会话忙不忙。
 */
export function owedToday(data: CatchUpData, now: Date, rules: Rules): DuePoint[] {
  const slotMs = slotToday(now, rules.watch.checkAt);
  const scheduledFor = now.toISOString();
  if (slotMs === null || now.getTime() < slotMs) {
    return data.watches.filter((watch) => firstCheckOwed(watch, data)).map((watch) => ({ kind: "watch", targetId: watch.id, scheduledFor }));
  }
  const slot = new Date(slotMs).toISOString();
  const waited = (iso: string, minutes: number): boolean =>
    now.getTime() - new Date(iso).getTime() >= minutes * 60_000;
  const startedToday = (kind: Job["kind"], targetId: string): Job[] =>
    data.jobs.filter((job) => job.kind === kind && job.targetId === targetId && job.startedAt >= slot);

  /** 今天因为额度停过：等明天到点再看，不反复试 */
  const stoppedToday = (targetId: string): boolean =>
    (data.stops ?? []).some((stop) => stop.targetId === targetId && stop.at >= slot);

  const points: DuePoint[] = [];
  for (const watch of data.watches) {
    if (watch.status !== "active" || stoppedToday(watch.id)) continue;
    if (restUntil(watch, data.runs, rules.watch, now) !== null) continue;
    const jobs = startedToday("check", watch.id);
    if (jobs.length >= MAX_CHECKS) continue;
    const last = newest(data.runs.filter((run) => run.watchId === watch.id));
    const owed = last === undefined || last.createdAt < slot
      || (last.status === "failed" && last.retryOf === null && waited(last.createdAt, rules.watch.retryMinutes));
    if (owed) points.push({ kind: "watch", targetId: watch.id, scheduledFor });
  }
  const created = new Map(data.todos.map((todo) => [todo.id, todo.createdAt]));
  for (const point of briefSource.due(data, slotMs - 1, slotMs, rules)) {
    if (point.targetId === null || stoppedToday(point.targetId) || (created.get(point.targetId) ?? "") > slot) continue;
    const jobs = startedToday("material", point.targetId);
    if (jobs.length >= MAX_BRIEFS || jobs.some((job) => job.status === "done")) continue;
    if (jobs.some((job) => job.endedAt !== null && !waited(job.endedAt, BRIEF_RETRY_MINUTES))) continue;
    points.push({ ...point, scheduledFor });
  }
  return points;
}
