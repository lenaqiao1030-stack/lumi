import type { ModelClient } from "../agent/index.js";
import { runDaily } from "../cli/daily.js";
import { CLI_LIMITS, type CliDeps } from "../cli/run.js";
import { localDate } from "../pa/clock.js";
import { reportSchema } from "../schemas/index.js";
import type { SearchProvider } from "../tools/index.js";
import type { CloudDb, SharedReport, SharedReportState } from "./db.js";

/** 全站每天只真实生成一份早报，所有访客共用。 */

/** 旧数据库兼容标记。迁移后使用 claim_shared_report 原子领取。 */
const TRIED = JSON.stringify({ tried: true });
const LEASE_MS = 10 * 60 * 1000;

export interface SharedReports {
  latest(): Promise<SharedReport | null>;
  /** 今天的早报：没有就生成，正在生成就等它。没生成成功返回 null，当天不再试 */
  today(): Promise<SharedReport | null>;
  /** 供真实版明确区分：尚未执行、生成中、失败、成功。 */
  todayState(): Promise<SharedReportState | null>;
}

export function reportIdOf(report: SharedReport): string {
  return `${report.day}-ai`;
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

/** 给日志看的失败原因：只有状态、数字和写作自己给的说明，不含网页和早报正文 */
function describe(content: string | undefined): string {
  const parsed = reportSchema.safeParse(content === undefined ? null : parseJson(content));
  if (!parsed.success) return "没有写出早报";
  const { status, cards, meta } = parsed.data;
  const { searches, fetches, inputTokens, outputTokens, durationMs } = meta.stats;
  const notes = meta.degradations.join("；").slice(0, 300);
  return `状态 ${status}，${String(cards.length)} 条，搜索 ${String(searches)} 次，读网页 ${String(fetches)} 个，研究用 token ${String(inputTokens + outputTokens)}，${String(Math.round(durationMs / 1000))} 秒，说明：${notes || "无"}`;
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
  db: Pick<CloudDb, "recentReports" | "saveReport"> & Partial<Pick<CloudDb, "claimReport" | "finishReport" | "reportState">>;
  deps: Omit<CliDeps, "model" | "searchProvider" | "readFile" | "writeFile" | "listFiles" | "store" | "listen">;
  model: ModelClient;
  search: SearchProvider;
  secrets: readonly string[];
  log?: (text: string) => void;
}): SharedReports {
  const log = options.log ?? ((): void => {});
  let cached: SharedReport | null = null;
  let running: Promise<SharedReport | null> | null = null;

  async function latest(): Promise<SharedReport | null> {
    const today = localDate(options.deps.now());
    if (cached !== null && cached.day === today) return cached;
    try {
      const found = (await options.db.recentReports()).find((report) => usable(report.content));
      if (found !== undefined) cached = found;
    } catch {
      /* 读不到就用手上这份 */
    }
    return cached;
  }

  /** 先记下「今天试过了」再开始，中途重启也算数；记不上就不生成 */
  async function claim(day: string): Promise<boolean> {
    try {
      if (options.db.claimReport !== undefined) {
        return options.db.claimReport(day, new Date(options.deps.now().getTime() + LEASE_MS).toISOString());
      }
      if ((await options.db.recentReports()).some((report) => report.day === day)) return false;
      await options.db.saveReport({ day, content: TRIED });
      return true;
    } catch {
      log("早报没有开始：数据库不通");
      return false;
    }
  }

  async function generate(day: string): Promise<SharedReport | null> {
    if (!(await claim(day))) return null;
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
    } catch (error) {
      await options.db.finishReport?.(day, "failed", "", error instanceof Error ? error.name.slice(0, 80) : "run_error").catch(() => {});
      log(`早报没有生成：${error instanceof Error ? error.name : "未知错误"}`);
      return null;
    }
    const content = files.get(`reports/${day}-ai.json`);
    const usableContent = content !== undefined && usable(content);
    log(`早报${usableContent ? "已生成" : "没有生成"}：${describe(content)}`);
    if (!usableContent) {
      await options.db.finishReport?.(day, "failed", content ?? "", "model_error").catch(() => {});
      return null;
    }
    const report = { day, content };
    cached = report;
    try {
      if (options.db.finishReport !== undefined) await options.db.finishReport(day, "ready", content, null);
      else await options.db.saveReport(report);
    } catch {
      /* 存不上也先给在线的访客看 */
    }
    return report;
  }

  return {
    latest,
    async todayState() {
      const day = localDate(options.deps.now());
      if (options.db.reportState !== undefined) return options.db.reportState(day);
      const found = (await options.db.recentReports()).find((report) => report.day === day);
      if (found === undefined) return null;
      return { day, status: usable(found.content) ? "ready" : "failed", content: found.content, errorCode: usable(found.content) ? null : "unknown", attempt: 1 };
    },
    async today() {
      const day = localDate(options.deps.now());
      const found = await latest();
      if (found !== null && found.day === day) return found;
      if (running !== null) return running;
      running = generate(day)
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}
