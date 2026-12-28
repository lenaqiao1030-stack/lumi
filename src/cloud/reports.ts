import type { ModelClient } from "../agent/index.js";
import type { CliDeps } from "../cli/run.js";
import { beijingDate } from "../pa/clock.js";
import { reportSchema } from "../schemas/index.js";
import type { SearchProvider } from "../tools/index.js";
import { writeBriefing, type BriefingOutcome, type BriefingPrice } from "./briefing.js";
import { dueAt } from "./briefing-schedule.js";
import type { CloudDb, SharedReport, SharedReportState } from "./db.js";

/** 全站每天只真实生成一份早报，所有访客共用。 */

/** 旧数据库兼容标记。迁移后使用 claim_shared_report 原子领取。 */
const TRIED = JSON.stringify({ tried: true });
const LEASE_MS = 10 * 60 * 1000;
const SAVE_TRIES = 3;
const SAVE_WAIT_MS = 2_000;
/** 今天的还没有时，隔这么久才再问一次数据库；这边自己在写的马上知道 */
const ASK_AGAIN_MS = 15_000;

export interface SharedReports {
  latest(): Promise<SharedReport | null>;
  /** 今天的早报：没有就生成，正在生成就等它。没生成成功返回 null，当天不再试 */
  today(mayStart?: () => boolean): Promise<SharedReport | null>;
  /** 备稿期间，连已经存进访客历史的当日记录也先不展示。 */
  hiddenFromDay?(): string | undefined;
  /** 供真实版明确区分：尚未执行、生成中、失败、成功。 */
  todayState(): Promise<SharedReportState | null>;
}

export function reportIdOf(report: SharedReport): string {
  return `${report.day}-ai`;
}

export function sharedBriefingId(day: string): string { return `b_${day}_lumi`; }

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
  /** 单次输出上限，含思考 */
  maxOutputTokens?: number;
  price?: BriefingPrice;
  /** 当天成稿和状态在这个 UTC 钟点才对访客可见；未配置则即时展示。 */
  publishUtcHour?: number;
  /** 测试用 */
  askAgainMs?: number;
  log?: (text: string) => void;
  /** 只有真实共享早报使用：先确认首轮整包能付，不能确认就不搜索。 */
  monthlyBudget?: {
    beforeRun(day: string): Promise<{ allowed: boolean; reason: string | null; remainingMicros: number }>;
    finishRun?(day: string): Promise<boolean>;
  };
}): SharedReports & { preparationState(): Promise<SharedReportState | null> } {
  const log = options.log ?? ((): void => {});
  let cached: SharedReport | null = null;
  let previous: SharedReport | null = null;
  let running: Promise<SharedReport | null> | null = null;
  const askAgainMs = options.askAgainMs ?? ASK_AGAIN_MS;

  function beforePublication(now: Date): boolean {
    return options.publishUtcHour !== undefined && now < dueAt(now, options.publishUtcHour);
  }

  /** 每次打开页面都要看早报：同一天、15 秒内问过的就不再问数据库 */
  function remember<T>(ask: (day: string) => Promise<T>): { get(day: string): Promise<T>; forget(): void } {
    let kept: { key: string; at: number; value: Promise<T> } | null = null;
    return {
      get(day) {
        // 另一实例可能刚写完，到发布时不能沿用备稿期的空结果。
        const key = beforePublication(options.deps.now()) ? `${day}:early` : day;
        if (kept !== null && kept.key === key && performance.now() - kept.at < askAgainMs) return kept.value;
        const mine = { key, at: performance.now(), value: ask(day) };
        kept = mine;
        // 没问到的不留着
        mine.value.catch(() => {
          if (kept === mine) kept = null;
        });
        return mine.value;
      },
      forget() {
        kept = null;
      },
    };
  }
  const recent = remember(async (through) => {
    const rows = options.publishUtcHour === undefined
      ? await options.db.recentReports()
      : await options.db.recentReports(through);
    // 兼容不支持日期过滤的旧存储，发布边界也在本层验证。
    return rows.find((report) => report.day <= through && usable(report.content));
  });
  const state = remember(async (day): Promise<SharedReportState | null> => {
    if (options.db.reportState !== undefined) return options.db.reportState(day);
    const found = (await options.db.recentReports()).find((report) => report.day === day);
    if (found === undefined) return null;
    return { day, status: usable(found.content) ? "ready" : "failed", content: found.content, errorCode: usable(found.content) ? null : "unknown", attempt: 1 };
  });

  async function latest(now: Date, includeDraft: boolean): Promise<SharedReport | null> {
    const today = beijingDate(now);
    const hideToday = !includeDraft && beforePublication(now);
    if (!hideToday && cached?.day === today) return cached;
    if (cached !== null && cached.day < today && (!previous || cached.day > previous.day)) previous = cached;
    try {
      const through = hideToday ? beijingDate(new Date(now.getTime() - 86_400_000)) : today;
      const found = await recent.get(through);
      if (found?.day === today) cached = found;
      else if (found && (!previous || found.day > previous.day)) previous = found;
    } catch {
      /* 读不到就用手上这份 */
    }
    if (!hideToday && cached?.day === today) return cached;
    return previous !== null && previous.day < today ? previous : null;
  }

  async function preparationState(): Promise<SharedReportState | null> {
    const day = beijingDate(options.deps.now());
    if (cached?.day === day) return { day, status: "ready", content: cached.content, errorCode: null, attempt: 1 };
    const found = await state.get(day);
    // 重启后调度已读到成稿，即使发布时数据库暂时断开，也可直接展示。
    if (options.publishUtcHour !== undefined && found?.status === "ready" && found.day === day && usable(found.content)) {
      if (cached && cached.day < day && (!previous || cached.day > previous.day)) previous = cached;
      cached = { day, content: found.content };
    }
    return found;
  }

  /** 先记下「今天试过了」再开始，中途重启也算数；记不上就不生成 */
  async function claim(day: string): Promise<boolean> {
    try {
      if (options.db.claimReport !== undefined) {
        return await options.db.claimReport(day, new Date(options.deps.now().getTime() + LEASE_MS).toISOString());
      }
      if ((await options.db.recentReports()).some((report) => report.day === day)) return false;
      await options.db.saveReport({ day, content: TRIED });
      return true;
    } catch {
      log("早报没有开始：数据库不通");
      return false;
    }
  }

  /** 花过钱的结果，存一次不成就再试两次 */
  async function finish(day: string, status: "ready" | "failed", content: string, errorCode: string | null): Promise<void> {
    for (let count = 1; count <= SAVE_TRIES; count += 1) {
      state.forget();
      recent.forget();
      try {
        if (options.db.finishReport !== undefined) await options.db.finishReport(day, status, content, errorCode);
        else if (status === "ready") await options.db.saveReport({ day, content });
        state.forget();
        recent.forget();
        return;
      } catch {
        if (count < SAVE_TRIES) await new Promise((resolve) => setTimeout(resolve, SAVE_WAIT_MS));
      }
    }
    log("早报的结果没有存进数据库");
  }

  function redact(text: string): string {
    return options.secrets.reduce((out, secret) => (secret.length === 0 ? out : out.split(secret).join("***")), text);
  }

  async function generate(day: string): Promise<SharedReport | null> {
    const claimed = await claim(day);
    state.forget();
    if (!claimed) return null;
    if (options.monthlyBudget !== undefined) {
      const decision = await options.monthlyBudget.beforeRun(day);
      if (!decision.allowed) {
        const code = `monthly_budget_${decision.reason ?? "unknown"}`;
        log(`早报没有开始：月度费用保护（${decision.reason ?? "unknown"}），剩余 ${(decision.remainingMicros / 1_000_000).toFixed(3)} 元`);
        await finish(day, "failed", "", code);
        return null;
      }
    }
    const started = performance.now();
    let outcome: BriefingOutcome;
    try {
      outcome = await writeBriefing({
        model: options.model,
        search: options.search,
        fetchImpl: options.deps.fetchImpl,
        resolveHost: options.deps.resolveHost,
        signal: options.deps.signal,
        now: options.deps.now,
        maxOutputTokens: options.maxOutputTokens,
        price: options.price,
      });
    } catch (error) {
      const name = error instanceof Error ? error.name.slice(0, 80) : "run_error";
      log(`早报没有生成：${name}，用时 ${String(Math.round((performance.now() - started) / 1000))} 秒`);
      await finish(day, "failed", "", name);
      return null;
    } finally {
      try {
        await options.monthlyBudget?.finishRun?.(day);
      } catch {
        // 结算失败时整包预留不释放，过期任务会按完整上界保守落账。
        log("早报费用没有即时结算，保留整包上界等待恢复");
      }
    }
    log(redact(outcome.line));
    const content = redact(JSON.stringify(outcome.report));
    if (outcome.errorCode !== null || !usable(content)) {
      await finish(day, "failed", content, outcome.errorCode ?? "write_error");
      return null;
    }
    const report = { day, content };
    // 存不上也先给在线的访客看
    cached = report;
    await finish(day, "ready", content, null);
    return report;
  }

  return {
    latest: () => latest(options.deps.now(), false),
    hiddenFromDay() {
      const at = options.deps.now();
      return beforePublication(at) ? beijingDate(at) : undefined;
    },
    preparationState,
    async todayState() {
      return beforePublication(options.deps.now()) ? null : preparationState();
    },
    async today(mayStart) {
      const now = options.deps.now();
      const day = beijingDate(now);
      const found = await latest(now, true);
      if (found !== null && found.day === day) return found;
      if (running !== null) return running;
      if (mayStart && !mayStart()) return null;
      running = generate(day)
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}
