import type { Job, Run, Watch } from "../schemas/index.js";
import { COPY } from "../server/copy.js";
import { firstCheckOwed } from "./catch-up.js";
import { latestLine, stopLine, type ShownStop } from "./watch-view.js";

export type StepState = "done" | "doing";

export interface CheckStep {
  state: StepState;
  text: string;
}

export interface CheckStepsView {
  steps: CheckStep[];
  live: boolean;
}

/** 第一次查的那一回：已经查完的优先，被重启打断的往后放 */
function firstCheck(watch: Watch, jobs: readonly Job[], runs: readonly Run[]): Job | undefined {
  const matched = jobs.filter(
    (job) => job.kind === "check" && job.targetId === watch.id && job.startedAt >= watch.createdAt,
  );
  matched.sort((left, right) => {
    if (left.startedAt < right.startedAt) return -1;
    if (left.startedAt > right.startedAt) return 1;
    if (left.id < right.id) return -1;
    if (left.id > right.id) return 1;
    return 0;
  });
  return matched.find((job) => runs.some((run) => run.jobId === job.id)) ?? matched.find((job) => job.status !== "failed") ?? matched.at(-1);
}

function withSeen(pagesRead: number, rest: readonly CheckStep[]): CheckStep[] {
  if (pagesRead <= 0) return [...rest];
  return [{ state: "done", text: COPY.stepPagesSeen(pagesRead) }, ...rest];
}

function stepText(text: string): string {
  return text.trimEnd();
}

function missedLine(job: Job, watch: Watch, now: Date): string {
  const when = job.endedAt ?? job.startedAt;
  const failed: Run = {
    id: "r_missedline001",
    userId: watch.userId,
    watchId: watch.id,
    scheduledFor: job.startedAt,
    status: "failed",
    outcome: null,
    timeChange: null,
    body: null,
    sources: [],
    retryOf: null,
    jobId: job.id,
    createdAt: when,
  };
  return latestLine([failed], now);
}

export function firstCheckSteps(
  watch: Watch,
  jobs: readonly Job[],
  runs: readonly Run[],
  now: Date,
  waitMinutes: number,
  stops: readonly ShownStop[] = [],
  /** 打断的会自己接着查（真实版） */
  resumes = false,
  /** 还在排队、没开始 */
  lining = false,
): CheckStepsView | null {
  const job = firstCheck(watch, jobs, runs);
  if (job === undefined) {
    if (watch.status !== "active") return null;
    const elapsed = now.getTime() - new Date(watch.createdAt).getTime();
    if (!Number.isFinite(elapsed) || elapsed > waitMinutes * 60_000) return null;
    return { steps: [{ state: "doing", text: COPY.stepPrepare }], live: true };
  }
  // 被重启打断的，马上会接着查
  if (resumes && job.status === "failed" && firstCheckOwed(watch, { runs, jobs, stops })) {
    return { steps: [{ state: "doing", text: COPY.stepPrepare }], live: true };
  }
  const pages = job.progress.pagesRead;
  if (lining && job.status === "running") return { steps: [{ state: "doing", text: COPY.stepLining }], live: true };
  if (job.status === "running" && job.progress.stage === "search") {
    return { steps: [{ state: "doing", text: COPY.stepSearch(pages) }], live: true };
  }
  if (job.status === "running" && job.progress.stage === "write") {
    return { steps: withSeen(pages, [{ state: "doing", text: COPY.stepCompare }]), live: true };
  }
  if (job.status === "running" && job.progress.stage === "verify") {
    return {
      steps: withSeen(pages, [
        { state: "done", text: COPY.stepCompared },
        { state: "doing", text: COPY.stepVerify },
      ]),
      live: true,
    };
  }
  const matched = runs.filter((run) => run.jobId === job.id);
  if (job.status === "done" && matched.length > 0) {
    return { steps: withSeen(pages, [{ state: "done", text: stepText(latestLine(matched, now)) }]), live: false };
  }
  if (job.status === "done") {
    // 做完了却没有记录，就是额度拦下的；后来查成了，写后来的
    const later = runs.filter((run) => run.watchId === watch.id);
    const text = stopLine(stops, watch.id, now) ?? (later.length > 0 ? latestLine(later, now) : null);
    if (text !== null) return { steps: withSeen(pages, [{ state: "done", text: stepText(text) }]), live: false };
  }
  if (job.status === "failed" || job.status === "done") {
    return { steps: withSeen(pages, [{ state: "done", text: stepText(missedLine(job, watch, now)) }]), live: false };
  }
  return null;
}
