import { eventsFileSchema, messagesFileSchema, suggestionsFileSchema, todosFileSchema } from "../schemas/index.js";
import { localDate } from "../pa/clock.js";
import { countDays, type VisitorDay } from "../pa/signals.js";
import { createFileStore, type FsLike } from "../store/index.js";
import type { CloudDb } from "./db.js";

/** 每天那几个数记到数据库里。都在后台做：算不出来、存不进去只记一行日志，不影响用户。 */

/** 一次等得比这更久的不记：多半是人走开了又回来 */
const TOOK_MAX_MS = 10 * 60_000;
/** 没记上时隔这么久再试 */
const AGAIN_MS = 10 * 60_000;
const FILES = ["messages", "events", "suggestions", "todos", "todo_extras", "event_extras"];

export interface Signals {
  /** 自己打开了一页。同一天只写一次 */
  opened(visitorId: string): void;
  /** 从发出到看见回答用了多久 */
  took(visitorId: string, ms: number): void;
  /** 重算这位访客最近几天；一次只算一位 */
  tally(visitorId: string): Promise<void>;
}

export function readOnly(files: ReadonlyMap<string, string>): FsLike {
  return {
    readFileSync(path) {
      const text = files.get(path);
      if (text === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return text;
    },
    writeFileSync() {},
    renameSync() {},
    mkdirSync() {},
  };
}

export function daysFrom(files: ReadonlyMap<string, string>, now: Date): VisitorDay[] {
  const store = createFileStore("data", readOnly(files));
  const none = { version: 1 as const, items: [] };
  return countDays({
    messages: store.read("messages", messagesFileSchema, none).items,
    events: store.read("events", eventsFileSchema, none).items,
    suggestions: store.read("suggestions", suggestionsFileSchema, none).items,
    todos: store.read("todos", todosFileSchema, none).items,
  }, now);
}

export function createSignals(options: { db: Pick<CloudDb, "loadVersionedFiles" | "saveVisitorDays" | "noteVisitorDay">; now: () => Date; log: (text: string) => void }): Signals {
  const { db } = options;
  let day = "";
  /** 今天记过的；没记上的过一会儿再试 */
  const noted = new Map<string, number>();
  let line: Promise<void> = Promise.resolve();

  function failed(step: string, error: unknown): void {
    const status = error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : null;
    options.log(JSON.stringify({ event: "online_metrics_failed", step, error: error instanceof Error ? error.name : "Unknown", status }));
  }

  async function count(visitorId: string): Promise<void> {
    try {
      const { files } = await db.loadVersionedFiles(visitorId, FILES.map((name) => `data/${name}.json`));
      const days = daysFrom(files, options.now());
      if (days.length > 0) await db.saveVisitorDays(visitorId, days);
    } catch (error) {
      failed("tally", error);
    }
  }

  return {
    opened(visitorId) {
      const now = options.now();
      if (localDate(now) !== day) {
        day = localDate(now);
        noted.clear();
      }
      if ((noted.get(visitorId) ?? 0) > now.getTime()) return;
      noted.set(visitorId, Infinity);
      db.noteVisitorDay(visitorId, day, null).catch((error: unknown) => {
        noted.set(visitorId, options.now().getTime() + AGAIN_MS);
        failed("opened", error);
      });
    },
    took(visitorId, ms) {
      if (!Number.isInteger(ms) || ms <= 0 || ms > TOOK_MAX_MS) return;
      db.noteVisitorDay(visitorId, localDate(options.now()), ms).catch((error: unknown) => failed("took", error));
    },
    tally(visitorId) {
      line = line.then(() => count(visitorId));
      return line;
    },
  };
}
