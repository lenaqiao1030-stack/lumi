// AUTO-06 计时重试。等待与触发都由注入的 sleep、runGh 完成,不访问网络。

export const RETRY_DELAYS_MINUTES = [20, 40, 80, 160] as const;

/** 读不到跟踪状态时的等待。不改 retryCount。 */
export const BLIND_RETRY_MINUTES = 60;

export const MANUAL_ADJUDICATE_COMMAND =
  "gh workflow run auto-loop-adjudicate.yml -R lenaqiao1030-stack/lumi";

export type CountedRetryPlan =
  | { kind: "schedule"; retryCount: number; minutes: number; note: string }
  | { kind: "human"; reason: string };

const TIMER_WORKFLOWS = new Set<string>(["auto-loop-adjudicate.yml", "auto-loop-dispatch.yml", "auto-loop-reconcile.yml", "auto-loop-accept.yml"]);

export type RetryTimerRun = {
  repo: string;
  token: string;
  delay: string;
  /** 缺省触发裁决。空串和其他名字都拒绝。 */
  workflow?: string;
  sleep: (seconds: number) => Promise<void>;
  runGh: (args: readonly string[]) => Promise<number>;
};

function timerWorkflow(workflow: string | undefined): string | null {
  if (workflow === undefined) return "auto-loop-adjudicate.yml";
  return TIMER_WORKFLOWS.has(workflow) ? workflow : null;
}

export function readRetryCount(state: { retryCount?: number }): number {
  const count = state.retryCount;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count <= 0) return 0;
  return count;
}

/** retryCount 是这一次重试之后的连续次数。1→20,2→40,3→80,4→160,其余为 null。 */
export function retryDelayMinutes(retryCount: number): number | null {
  if (!Number.isSafeInteger(retryCount) || retryCount < 1) return null;
  const delay = RETRY_DELAYS_MINUTES[retryCount - 1];
  return delay === undefined ? null : delay;
}

export function planCountedRetry(currentCount: number, reason: string): CountedRetryPlan {
  const retryCount = readRetryCount({ retryCount: currentCount }) + 1;
  const minutes = retryDelayMinutes(retryCount);
  if (minutes === null) {
    return { kind: "human", reason: `连续 4 次重试仍失败(约 5 小时):${reason}` };
  }
  return {
    kind: "schedule",
    retryCount,
    minutes,
    note: `已安排 ${minutes} 分钟后自动重试(第 ${retryCount} / 4 次)。`,
  };
}

export function manualRetryLine(): string {
  return `自动安排失败,可在终端运行:${MANUAL_ADJUDICATE_COMMAND}`;
}

/** 1 到 300 的整数字符串。前导零、空串和非数字都无效。 */
export function parseDelayMinutes(raw: string): number | null {
  if (!/^[0-9]+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > 300) return null;
  if (String(value) !== raw) return null;
  return value;
}

export async function runRetryTimer(input: RetryTimerRun): Promise<number> {
  const target = timerWorkflow(input.workflow);
  if (target === null) return 1;
  const minutes = parseDelayMinutes(input.delay);
  if (minutes === null) return 1;
  await input.sleep(minutes * 60);
  return input.runGh(["workflow", "run", target, "-R", input.repo, "--ref", "main"]);
}
