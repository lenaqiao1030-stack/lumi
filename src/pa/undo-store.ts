import { undoFileSchema, type UndoFile } from "../schemas/index.js";
import type { Store } from "../store/index.js";
import type { UndoEntry, UndoRegistry } from "./undo.js";

/** 只给演示会话用:撤销快照跟着访客的进度走,请求换了服务实例也能撤销。只留没过期的。真实版用内存版,快照不落盘。 */
export function createStoreUndoRegistry(store: Store, nowMs: () => number): UndoRegistry {
  const read = (): UndoFile => store.read("undo", undoFileSchema, { version: 1, items: [] });
  const write = (items: UndoEntry[]): void => store.write("undo", undoFileSchema, { version: 1, items });
  const live = (items: readonly UndoEntry[], now: number): UndoEntry[] => items.filter((item) => item.expiresAt >= now);
  return {
    record(entry) {
      // 进度存在访客的 cookie 里，放不下太多：只留最近两步
      write([...live(read().items, nowMs()).filter((item) => item.id !== entry.id).slice(-1), entry]);
    },
    isActive(id, now) {
      const items = read().items;
      const kept = live(items, now);
      if (kept.length < items.length) write(kept);
      const entry = kept.find((item) => item.id === id);
      return entry === undefined ? null : { text: entry.text, leftMs: entry.expiresAt - now };
    },
    take(id, now) {
      const items = read().items;
      const entry = items.find((item) => item.id === id);
      if (entry === undefined) return null;
      write(live(items, now).filter((item) => item.id !== id));
      return entry.expiresAt >= now ? entry : null;
    },
  };
}
