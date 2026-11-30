// Kimi 失败后是等待、标记重试、调用重跑,还是视为不可用。纯函数。

export type KimiRunView = {
  id: number;
  completed: boolean;
};

export type KimiFailurePlan =
  | { kind: "wait" }
  | { kind: "mark_retry" }
  | { kind: "rerun"; runId: number }
  | { kind: "rerun_missing" }
  | { kind: "unavailable" };

/**
 * 只在没有 status=ok 的匹配评论时调用。
 * 评论缺失:运行还没结束,或还没有这次运行,则等待。运行已结束仍没有评论,按 failed 进入 3.10。
 * 重跑只发生在下一次 schedule,且 auto-loop-retry 已在上一轮加上。
 * 最新一次运行还没结束时不重跑、不裁决。
 */
export function planKimiFailure(input: {
  event: "schedule" | "other";
  retries: number;
  retryLabel: boolean;
  comment: "absent" | "failed";
  latestRun: KimiRunView | null;
}): KimiFailurePlan {
  if (input.comment === "absent" && (input.latestRun === null || !input.latestRun.completed)) {
    return { kind: "wait" };
  }
  if (input.latestRun !== null && !input.latestRun.completed) return { kind: "wait" };
  if (!Number.isSafeInteger(input.retries) || input.retries < 0) return { kind: "mark_retry" };
  if (input.retries >= 2) return { kind: "unavailable" };
  if (input.event === "schedule" && input.retryLabel) {
    if (input.latestRun === null) return { kind: "rerun_missing" };
    return { kind: "rerun", runId: input.latestRun.id };
  }
  return { kind: "mark_retry" };
}
