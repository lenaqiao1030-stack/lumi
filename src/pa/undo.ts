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
  record(entry: UndoEntry): void;
  isActive(id: string, nowMs: number): { text: string } | null;
  take(id: string, nowMs: number): UndoEntry | null;
  /** 现在还能撤销的有几件；页面靠它知道按钮该收了 */
  open?(nowMs: number): number;
}

export function createUndoRegistry(): UndoRegistry {
  const entries = new Map<string, UndoEntry>();
  return {
    record(entry) {
      entries.set(entry.id, entry);
    },
    isActive(id, nowMs) {
      const entry = entries.get(id);
      if (entry === undefined || nowMs > entry.expiresAt) return null;
      return { text: entry.text };
    },
    open: (nowMs) => [...entries.values()].filter((entry) => nowMs <= entry.expiresAt).length,
    take(id, nowMs) {
      const entry = entries.get(id);
      if (entry === undefined) return null;
      entries.delete(id);
      if (nowMs > entry.expiresAt) return null;
      return entry;
    },
  };
}
