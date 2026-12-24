export interface UndoEntry {
  id: string;
  text: string;
  expiresAt: number;
  restore: RestoreItem[];
}

export type RestoreItem = {
  store: "todos" | "watches" | "materials" | "suggestions" | "goals" | "memory" | "memory_md" | "notices";
  before: unknown | null;
  id: string;
};

export interface UndoRegistry {
  /** nowMs：顺手丢掉已经过期的，删了的内容不多留 */
  record(entry: UndoEntry, nowMs?: number): void;
  /** leftMs：这份快照还留多久 */
  isActive(id: string, nowMs: number): { text: string; leftMs: number } | null;
  take(id: string, nowMs: number): UndoEntry | null;
  /** 现在还能撤销的有几件；页面靠它知道按钮该收了 */
  open?(nowMs: number): number;
}

export function createUndoRegistry(): UndoRegistry {
  const entries = new Map<string, UndoEntry>();
  const trim = (nowMs: number): void => {
    for (const [id, entry] of entries) if (nowMs > entry.expiresAt) entries.delete(id);
  };
  return {
    record(entry, nowMs) {
      if (nowMs !== undefined) trim(nowMs);
      entries.set(entry.id, entry);
    },
    isActive(id, nowMs) {
      trim(nowMs);
      const entry = entries.get(id);
      return entry === undefined ? null : { text: entry.text, leftMs: entry.expiresAt - nowMs };
    },
    open: (nowMs) => [...entries.values()].filter((entry) => nowMs <= entry.expiresAt).length,
    take(id, nowMs) {
      trim(nowMs);
      const entry = entries.get(id);
      if (entry === undefined) return null;
      entries.delete(id);
      return entry;
    },
  };
}
