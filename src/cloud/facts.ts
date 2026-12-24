import type { Budget } from "./budget.js";
import type { CloudDb, Visitor } from "./db.js";

/**
 * 看页面时要用的两样：这位访客是谁、还能说几句，额度还剩不剩。
 * 只给「看」用，最多旧 15 秒；这边自己改过就马上重新问。说话、花钱的检查不走这里，每次都查数据库。
 */

export const FACTS_MS = 15_000;

type Kind = "visitor" | "usage";

/** 这位访客的句数或额度在数据库里刚动过 */
export interface Changes {
  touched(kind: Kind, visitorId: string): void;
  /** 每动一次加一 */
  count(kind: Kind, visitorId: string): number;
  /** 到现在一共动过几次，不分是谁 */
  total(): number;
  forget(visitorId: string): void;
}

export function createChanges(): Changes {
  const counts = { visitor: new Map<string, number>(), usage: new Map<string, number>() };
  let last = 0;
  return {
    touched(kind, visitorId) {
      last += 1;
      counts[kind].set(visitorId, last);
    },
    count: (kind, visitorId) => counts[kind].get(visitorId) ?? 0,
    total: () => last,
    forget(visitorId) {
      counts.visitor.delete(visitorId);
      counts.usage.delete(visitorId);
    },
  };
}

/** 包在真正写数据库的那一层外面：写完才算动过，后台补写的也算 */
export function watchDb(db: CloudDb, changes: Changes): CloudDb {
  /** 结算时只有预留编号，记下是谁的 */
  const owners = new Map<string, string>();
  const closing = async (id: string, write: Promise<void>): Promise<void> => {
    await write;
    const owner = owners.get(id);
    owners.delete(id);
    if (owner !== undefined) changes.touched("usage", owner);
  };
  const messages = async <T>(visitorId: string, write: Promise<T>): Promise<T> => {
    try {
      return await write;
    } finally {
      // 报错也可能已经写进去了
      changes.touched("visitor", visitorId);
    }
  };
  return {
    ...db,
    useMessage: (visitorId) => messages(visitorId, db.useMessage(visitorId)),
    reserveMessage: (visitorId, key, expiresAt) => messages(visitorId, db.reserveMessage(visitorId, key, expiresAt)),
    commitMessage: (visitorId, key) => messages(visitorId, db.commitMessage(visitorId, key)),
    releaseMessage: (visitorId, key) => messages(visitorId, db.releaseMessage(visitorId, key)),
    deleteVisitor: (visitorId) => messages(visitorId, db.deleteVisitor(visitorId)),
    async recoverVisitor(recoveryHash, tokenHash) {
      const id = await db.recoverVisitor(recoveryHash, tokenHash);
      if (id !== null) changes.touched("visitor", id);
      return id;
    },
    async reserveUsage(input) {
      const found = await db.reserveUsage(input);
      if (input.visitorId !== null && found.reservationId !== undefined) owners.set(found.reservationId, input.visitorId);
      if (input.visitorId !== null && found.state !== "reserved") changes.touched("usage", input.visitorId);
      return found;
    },
    settleUsage: (id, audit) => closing(id, db.settleUsage(id, audit)),
    releaseUsage: (id, code, audit) => closing(id, db.releaseUsage(id, code, audit)),
  };
}

export type Availability = Awaited<ReturnType<Budget["status"]>>;

export interface Facts {
  visitor(tokenHash: string): Promise<Visitor | null>;
  usage(visitorId: string): Promise<Availability>;
  /** 丢掉过时的 */
  sweep(): void;
}

export function createFacts(options: { db: Pick<CloudDb, "findVisitor">; budget: Pick<Budget, "status">; changes: Changes; keepMs?: number }): Facts {
  const { db, budget, changes } = options;
  const keepMs = options.keepMs ?? FACTS_MS;
  const visitors = new Map<string, { at: number; count: number; value: Visitor }>();
  const usages = new Map<string, { at: number; count: number; value: Availability }>();
  const fresh = (kept: { at: number; count: number }, count: number): boolean => kept.count === count && performance.now() - kept.at < keepMs;

  return {
    async visitor(tokenHash) {
      const kept = visitors.get(tokenHash);
      if (kept !== undefined && fresh(kept, changes.count("visitor", kept.value.id))) return kept.value;
      visitors.delete(tokenHash);
      const at = performance.now();
      const before = changes.total();
      const value = await db.findVisitor(tokenHash);
      if (value === null) return null;
      // 问的这一会儿里又动过，这次的答案就可能是旧的：给这一次用，不留着
      const count = changes.count("visitor", value.id);
      if (count <= before) visitors.set(tokenHash, { at, count, value });
      return value;
    },
    async usage(visitorId) {
      const count = changes.count("usage", visitorId);
      const kept = usages.get(visitorId);
      if (kept !== undefined && fresh(kept, count)) return kept.value;
      const at = performance.now();
      const value = await budget.status(visitorId, "interactive");
      // 读不到时不留着，下次马上再问
      if (value.state !== "unknown" && count === changes.count("usage", visitorId)) usages.set(visitorId, { at, count, value });
      else usages.delete(visitorId);
      return value;
    },
    sweep() {
      const now = performance.now();
      for (const kept of [visitors, usages]) for (const [key, { at }] of kept) if (now - at >= keepMs) kept.delete(key);
    },
  };
}
