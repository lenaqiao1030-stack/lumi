import { describe, expect, it } from "vitest";
import { finishJob, newChatJob, staleJobs } from "../../src/pa/jobs.js";
import type { Job } from "../../src/schemas/index.js";
import { CHAT_USER, JOB_CHAT, MSG_USER } from "../helpers/chat-harness.js";

const ISO = "2026-12-12T08:00:00.000Z";
const LATER = "2026-12-12T09:00:00.000Z";

describe("chat jobs", () => {
  it("newChatJob 创建 running 的 chat 长任务", () => {
    const job = newChatJob(JOB_CHAT, CHAT_USER, MSG_USER, ISO);
    expect(job).toEqual({
      id: JOB_CHAT,
      userId: CHAT_USER,
      kind: "chat",
      status: "running",
      progress: { stage: "write", pagesRead: 0 },
      messageId: MSG_USER,
      targetId: null,
      attempt: 1,
      startedAt: ISO,
      endedAt: null,
      tokens: 0,
    });
  });

  it("finishJob 写入结束状态与 tokens,已结束的 Job 原样返回", () => {
    const running = newChatJob(JOB_CHAT, CHAT_USER, MSG_USER, ISO);
    const done = finishJob(running, true, 42, LATER);
    expect(done.status).toBe("done");
    expect(done.progress.stage).toBe("done");
    expect(done.endedAt).toBe(LATER);
    expect(done.tokens).toBe(42);
    expect(finishJob(done, false, 0, LATER)).toBe(done);
  });

  it("staleJobs 只返回该用户仍在 running 的 Job", () => {
    const running = newChatJob(JOB_CHAT, CHAT_USER, MSG_USER, ISO);
    const failed: Job = { ...finishJob(running, false, 0, LATER), id: "j_other0000001" };
    const otherUser: Job = { ...running, id: "j_other0000002", userId: "other" };
    expect(staleJobs([running, failed, otherUser], CHAT_USER).map((item) => item.id)).toEqual([JOB_CHAT]);
  });
});