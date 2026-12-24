import type { UsageGuard } from "./db.js";

const EVERY_MS = 10 * 60 * 1000;

/** 全站因为用量超过天花板停住时，日志里看得到：只有类型和时间，10 分钟最多一行 */
export function createGuardLog(options: { now: () => Date; log: (text: string) => void }): (guard: UsageGuard) => void {
  let lastMs = Number.NEGATIVE_INFINITY;
  return (guard) => {
    const nowMs = options.now().getTime();
    if (nowMs - lastMs < EVERY_MS) return;
    lastMs = nowMs;
    options.log(JSON.stringify({ event: "usage_guard_open", type: guard.type, since: guard.at }));
  };
}
