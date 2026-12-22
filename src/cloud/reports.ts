import type { ModelClient } from "../agent/index.js";
import { runDaily } from "../cli/daily.js";
import { CLI_LIMITS, type CliDeps } from "../cli/run.js";
import { localDate } from "../pa/clock.js";
import { reportSchema } from "../schemas/index.js";
import type { SearchProvider } from "../tools/index.js";
import type { CloudDb, SharedReport } from "./db.js";

/** 全站每天只真实生成一份早报，所有访客共用。 */

const RETRY_MS = 30 * 60 * 1000;

export interface SharedReports {
  latest(): Promise<SharedReport | null>;
  /** 今天的早报：没有就生成，正在生成就等它。生成失败返回 null，半小时内不再试 */
  today(): Promise<SharedReport | null>;
}

export function reportIdOf(report: SharedReport): string {
  return `${report.day}-ai`;
}

function usable(content: string): boolean {
  try {
    const parsed = reportSchema.safeParse(JSON.parse(content));
    return parsed.success && parsed.data.status !== "failed" && parsed.data.cards.length > 0;
  } catch {
    return false;
  }
}

export function createSharedReports(options: {
  db: Pick<CloudDb, "latestReport" | "saveReport">;
  deps: Omit<CliDeps, "model" | "searchProvider" | "readFile" | "writeFile" | "listFiles" | "store" | "listen">;
  model: ModelClient;
  search: SearchProvider;
  secrets: readonly string[];
}): SharedReports {
  let cached: SharedReport | null = null;
  let running: Promise<SharedReport | null> | null = null;
  let failedAt = Number.NEGATIVE_INFINITY;

  async function latest(): Promise<SharedReport | null> {
    const today = localDate(options.deps.now());
    if (cached !== null && cached.day === today) return cached;
    try {
      const found = await options.db.latestReport();
      if (found !== null && usable(found.content)) cached = found;
    } catch {
      /* 读不到就用手上这份 */
    }
    return cached;
  }

  async function generate(day: string): Promise<SharedReport | null> {
    const files = new Map<string, string>();
    try {
      await runDaily({
        deps: {
          ...options.deps,
          readFile: (path) => files.get(path) ?? null,
          writeFile: (path, content) => {
            files.set(path, content);
          },
          listFiles: () => [],
        },
        model: options.model,
        search: options.search,
        limits: CLI_LIMITS,
        secrets: options.secrets,
        userId: "me",
      });
    } catch {
      return null;
    }
    const content = files.get(`reports/${day}-ai.json`);
    if (content === undefined || !usable(content)) return null;
    const report = { day, content };
    cached = report;
    try {
      await options.db.saveReport(report);
    } catch {
      /* 存不上也先给在线的访客看 */
    }
    return report;
  }

  return {
    latest,
    async today() {
      const day = localDate(options.deps.now());
      const found = await latest();
      if (found !== null && found.day === day) return found;
      if (running !== null) return running;
      const at = options.deps.now().getTime();
      if (at - failedAt < RETRY_MS) return null;
      running = generate(day)
        .then((report) => {
          if (report === null) failedAt = at;
          return report;
        })
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}
