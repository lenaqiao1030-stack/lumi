import { SearchHttpError } from "../tools/index.js";
import { isCallNotSent, isCallRejected } from "../billing/call-boundary.js";
import { ModelHttpError } from "../model/openai-compatible.js";
import { beijingDate } from "../pa/clock.js";
import type { CloudDb } from "./db.js";

/**
 * 对方一直坏着时，普通路径的估算仍可能偏离供应商账单；早报另按完整上界记。
 * 所以同一份邀请一天坏满 20 次，当天就不再替它发请求（P-66）。
 * 次数记在内存里，重启后从用量记录里数回来，不用改数据库。
 */
export const MAX_FAILURES = 20;
/** 没数出来时隔这么久再数 */
const READ_AGAIN_MS = 30_000;

export interface FailureCap {
  over(visitorId: string): Promise<boolean>;
  /** 同上，只看已经数出来的；页面写原因时用 */
  known(visitorId: string): boolean;
  hit(visitorId: string): void;
}

/** 断线、超时、5xx。用户自己停下的、没发出去的、对方说太快的不算 */
export function isProviderFailure(error: unknown): boolean {
  if (error instanceof ModelHttpError || error instanceof SearchHttpError) {
    if (isCallNotSent(error) && !isCallRejected(error)) return false;
    return error.status === 0 || error.status === 408 || error.status >= 500;
  }
  return error instanceof Error && error.name === "TimeoutError" && !isCallNotSent(error);
}

export function createFailureCap(options: { db: Pick<CloudDb, "failuresOn">; now: () => Date; max?: number }): FailureCap {
  const max = options.max ?? MAX_FAILURES;
  let day = "";
  /** 访客 → 邀请：同一份邀请的几个人合在一起数 */
  const subjects = new Map<string, string>();
  const counts = new Map<string, number>();
  const reading = new Map<string, Promise<void>>();
  const readAgainAt = new Map<string, number>();

  function today(): string {
    const now = beijingDate(options.now());
    if (now !== day) {
      day = now;
      for (const map of [subjects, counts, reading, readAgainAt]) map.clear();
    }
    return day;
  }

  async function read(visitorId: string, on: string): Promise<void> {
    try {
      const found = await options.db.failuresOn(visitorId, on);
      if (on !== day) return;
      // 数的时候又坏了的，先记在访客名下，这时并过去
      const own = counts.get(visitorId) ?? 0;
      counts.delete(visitorId);
      counts.set(found.subject, Math.max(counts.get(found.subject) ?? 0, found.count) + own);
      subjects.set(visitorId, found.subject);
    } catch {
      readAgainAt.set(visitorId, options.now().getTime() + READ_AGAIN_MS);
    } finally {
      reading.delete(visitorId);
    }
  }

  const count = (visitorId: string): number => counts.get(subjects.get(visitorId) ?? visitorId) ?? 0;

  return {
    async over(visitorId) {
      const on = today();
      if (!subjects.has(visitorId) && options.now().getTime() >= (readAgainAt.get(visitorId) ?? 0)) {
        const job = reading.get(visitorId) ?? read(visitorId, on);
        reading.set(visitorId, job);
        await job;
      }
      return count(visitorId) >= max;
    },
    known(visitorId) {
      today();
      return count(visitorId) >= max;
    },
    hit(visitorId) {
      today();
      counts.set(subjects.get(visitorId) ?? visitorId, count(visitorId) + 1);
    },
  };
}
