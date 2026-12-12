import type { Job } from "../schemas/index.js";

export function newChatJob(id: string, userId: string, messageId: string, now: string): Job {
  return {
    id,
    userId,
    kind: "chat",
    status: "running",
    progress: { stage: "write", pagesRead: 0 },
    messageId,
    targetId: null,
    attempt: 1,
    startedAt: now,
    endedAt: null,
    tokens: 0,
  };
}

export function finishJob(job: Job, ok: boolean, tokens: number, now: string): Job {
  if (job.status !== "running") return job;
  const status = ok ? "done" : "failed";
  return {
    ...job,
    status,
    progress: { stage: status, pagesRead: job.progress.pagesRead },
    endedAt: now,
    tokens,
  };
}

export function staleJobs(jobs: readonly Job[], userId: string): Job[] {
  return jobs.filter((job) => job.userId === userId && job.status === "running");
}
