import { CloudDbError, type CloudDb } from "./db.js";

/**
 * 记账不能挡住回答，也不能丢（P-61）。
 * 结算、退还、确认句数：先试一次，没写进去就在后台一直重试到成功，调用的人不用等，也不会收到错误。
 * 数据库里这几步重复执行结果都一样，所以回话丢了也可以放心重试。
 * 占钱要先占到才能发请求，所以只当场多试几次；还是不行就报错，再在后台把可能占上的退掉。
 */

const RETRY_MS = [500, 1_000, 2_000, 5_000, 10_000, 30_000] as const;
const RESERVE_WAITS_MS = [300, 1_000] as const;
/** 第一次就写得进去时等它写完，看板上的数字才是新的；慢了就不等 */
const GRACE_MS = 1_500;
/** 数据库明确说不行的（不是连不上），重试也不会好 */
const REFUSED_TRIES = 10;
/** 要停了：重试不再越隔越久 */
const LAST_RETRY_MS = 300;

export interface SteadyDb extends CloudDb {
  /** 等后台的记账都写进去，最多等这么久；全部写完返回 true */
  settled(maxMs: number): Promise<boolean>;
}

/** 后台重试不该拖着进程不退；真要退出时由 settled 撑住 */
const pause = (ms: number): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, ms).unref();
});

/** 过一会儿可能就好：没连上，或数据库自己出错 */
function passing(error: unknown): boolean {
  return error instanceof CloudDbError && (error.status === 0 || error.status >= 500 || error.status === 429);
}

export function createSteadyDb(db: CloudDb, options: { log?: (text: string) => void; retryMs?: readonly number[]; graceMs?: number; reserveWaitsMs?: readonly number[] } = {}): SteadyDb {
  const retryMs = options.retryMs ?? RETRY_MS;
  /** 同一件事按先后写：先确认、后释放，不能反过来 */
  const chains = new Map<string, Promise<void>>();
  /** 有人在等都写完：正隔着时间的马上再试 */
  let hurrying = 0;
  const waiting = new Set<() => void>();

  function untilRetry(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const go = (): void => {
        clearTimeout(timer);
        waiting.delete(go);
        resolve();
      };
      const timer = setTimeout(go, hurrying > 0 ? Math.min(ms, LAST_RETRY_MS) : ms);
      timer.unref();
      waiting.add(go);
    });
  }

  async function untilDone(action: string, write: () => Promise<void>): Promise<void> {
    for (let count = 0; ; count += 1) {
      try {
        await write();
        if (count > 0) options.log?.(JSON.stringify({ event: "bookkeeping_recovered", action, tries: count + 1 }));
        return;
      } catch (error) {
        if (!passing(error) && count + 1 >= REFUSED_TRIES) {
          options.log?.(JSON.stringify({ event: "bookkeeping_refused", action, status: error instanceof CloudDbError ? error.status : null }));
          return;
        }
        if (count === 0) options.log?.(JSON.stringify({ event: "bookkeeping_delayed", action, status: error instanceof CloudDbError ? error.status : null }));
        await untilRetry(retryMs[Math.min(count, retryMs.length - 1)] ?? 30_000);
      }
    }
  }

  function keep(key: string, action: string, write: () => Promise<void>): Promise<void> {
    const before = chains.get(key) ?? Promise.resolve();
    const done = before.then(() => untilDone(action, write)).finally(() => {
      if (chains.get(key) === done) chains.delete(key);
    });
    chains.set(key, done);
    return Promise.race([done, pause(options.graceMs ?? GRACE_MS)]);
  }

  return {
    ...db,
    commitMessage: (visitorId, requestKey) => keep(`${visitorId} ${requestKey}`, "commit_message", () => db.commitMessage(visitorId, requestKey)),
    releaseMessage: (visitorId, requestKey) => keep(`${visitorId} ${requestKey}`, "release_message", () => db.releaseMessage(visitorId, requestKey)),
    settleUsage: (id, audit) => keep(id, "settle_usage", () => db.settleUsage(id, audit)),
    releaseUsage: (id, code, audit) => keep(id, "release_usage", () => db.releaseUsage(id, code, audit)),
    async reserveUsage(input) {
      const waits = options.reserveWaitsMs ?? RESERVE_WAITS_MS;
      for (let count = 0; ; count += 1) {
        try {
          return await db.reserveUsage(input);
        } catch (error) {
          const wait = passing(error) ? waits[count] : undefined;
          if (wait !== undefined) {
            await pause(wait);
            continue;
          }
          // 可能占上了、只是回话丢了。用同一个编号再问一次就知道是哪一笔，退掉它
          void keep(input.idempotencyKey, "cancel_reservation", async () => {
            const found = await db.reserveUsage(input);
            if (found.reservationId !== undefined) await db.releaseUsage(found.reservationId, "reserve_unconfirmed", { requestBytes: 0, billing: "not_sent" });
          });
          throw error;
        }
      }
    },
    async settled(maxMs) {
      const deadline = Date.now() + maxMs;
      hurrying += 1;
      for (const go of [...waiting]) go();
      // 这个定时器不能 unref：没有别的事撑着时，进程会当场退出，账就没写上
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxMs);
      });
      try {
        while (chains.size > 0) {
          if (Date.now() >= deadline) return false;
          await Promise.race([Promise.all(chains.values()), late]);
        }
        return true;
      } finally {
        clearTimeout(timer);
        hurrying -= 1;
      }
    },
  };
}
