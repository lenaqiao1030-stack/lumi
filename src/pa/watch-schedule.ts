import type { Watch } from "../schemas/index.js";
import { nextWatchCheck } from "./chat.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizeNextChecks(input: {
  watches: readonly Watch[];
  userId: string;
  now: Date;
  cursorMs: number;
  checkAt: string;
  /** 盯数字的歇到什么时候；不用歇就是 null */
  restUntil?: (watch: Watch) => string | null;
}): Array<{ id: string; nextCheckAt: string }> {
  const next = nextWatchCheck(input.now, input.checkAt);
  const nextMs = new Date(next).getTime();
  const horizon = nextMs + DAY_MS;
  const updates: Array<{ id: string; nextCheckAt: string }> = [];
  for (const watch of input.watches) {
    if (watch.userId !== input.userId || watch.status !== "active" || watch.nextCheckAt === null) continue;
    const rest = input.restUntil?.(watch) ?? null;
    if (rest !== null) {
      if (watch.nextCheckAt !== rest) updates.push({ id: watch.id, nextCheckAt: rest });
      continue;
    }
    const at = new Date(watch.nextCheckAt).getTime();
    const missed = Number.isNaN(at) || at <= input.cursorMs;
    const tooFar = !Number.isNaN(at) && at > horizon;
    if (!missed && !tooFar) continue;
    if (watch.nextCheckAt === next) continue;
    updates.push({ id: watch.id, nextCheckAt: next });
  }
  return updates;
}
