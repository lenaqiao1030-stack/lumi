import { z } from "zod";
import { dateSchema } from "../../schemas/report.js";
import type { Store } from "../../store/index.js";

/** 每条追踪上次看过的网页：网址、指纹、一小段原文、看的时间。和访客的其他数据放在一起。 */

export const MAX_PAGES = 5;
const MAX_SEEN = 80;
/** 一位访客的全部记录加起来不超过这么多字节 */
const MAX_FILE_BYTES = 400_000;

const pageNoteSchema = z.strictObject({
  url: z.string().min(1).max(4000),
  title: z.string().min(1).max(200),
  seenAt: z.iso.datetime(),
  digest: z.string().length(16),
  lines: z.string().max(9_000),
  excerpt: z.array(z.string().max(300)).max(40),
});

const watchNoteSchema = z.strictObject({
  watchId: z.string().min(1).max(80),
  /** 追踪内容改了，旧的比对就不作数 */
  query: z.string().min(1).max(200),
  checkedAt: z.iso.datetime(),
  searchedOn: dateSchema,
  /** 连着几天一页都没读到 */
  missedDays: z.number().int().min(0),
  missedOn: dateSchema.nullable(),
  pages: z.array(pageNoteSchema).min(1).max(MAX_PAGES),
  /** 见过的网址，只存指纹 */
  seen: z.array(z.string().max(16)).max(MAX_SEEN),
});

const notesFileSchema = z.strictObject({ version: z.literal(1), items: z.array(watchNoteSchema) });

export type PageNote = z.infer<typeof pageNoteSchema>;
export type WatchNote = z.infer<typeof watchNoteSchema>;
type NotesFile = z.infer<typeof notesFileSchema>;

export interface RecheckNotes {
  get(watchId: string): WatchNote | null;
  put(note: WatchNote): void;
  /** 只留还在追踪的；结束了的连同原文一起删掉 */
  keep(watchIds: ReadonlySet<string>): void;
}

function sizeOf(items: readonly WatchNote[]): number {
  return Buffer.byteLength(JSON.stringify(items, null, 2));
}

/** 超出上限时，先从页数最多的追踪里去掉最后一页；都只剩一页还超，就去掉最久没看的 */
function fit(items: readonly WatchNote[], maxBytes: number): WatchNote[] {
  let kept = [...items];
  while (kept.length > 0 && sizeOf(kept) > maxBytes) {
    const most = kept.reduce((left, right) => (right.pages.length > left.pages.length ? right : left));
    if (most.pages.length > 1) {
      kept = kept.map((item) => (item === most ? { ...item, pages: item.pages.slice(0, -1) } : item));
      continue;
    }
    const oldest = kept.reduce((left, right) => (right.checkedAt < left.checkedAt ? right : left));
    kept = kept.filter((item) => item !== oldest);
  }
  return kept;
}

export function createRecheckNotes(store: Store, maxBytes = MAX_FILE_BYTES): RecheckNotes {
  const read = (): NotesFile => {
    try {
      return store.read("pages", notesFileSchema, { version: 1, items: [] });
    } catch {
      // 读不懂就当没有：下次重新完整查一遍，不能让整个看板打不开
      return { version: 1, items: [] };
    }
  };
  const write = (items: readonly WatchNote[]): void => store.write("pages", notesFileSchema, { version: 1, items: fit(items, maxBytes) });
  return {
    get: (watchId) => read().items.find((item) => item.watchId === watchId) ?? null,
    put(note) {
      write([...read().items.filter((item) => item.watchId !== note.watchId), { ...note, seen: note.seen.slice(-MAX_SEEN) }]);
    },
    keep(watchIds) {
      const items = read().items;
      const kept = items.filter((item) => watchIds.has(item.watchId));
      if (kept.length < items.length) write(kept);
    },
  };
}
