import type { ModelClient, ModelResponse } from "../agent/index.js";
import { isCallNotSent } from "../billing/call-boundary.js";
import { gatherNews, writeLeanReport, type GatherResult, type LeanCall, type LeanResult } from "../daily/index.js";
import { ModelHttpError, ModelResponseError } from "../model/index.js";
import { beijingDate } from "../pa/clock.js";
import type { Report } from "../schemas/index.js";
import type { SearchProvider } from "../tools/index.js";
import { BudgetError } from "./budget.js";

/** 全站早报的一次生成：查资料 → 写作 → 一行日志。次数、大小和时间都写死上限。 */

/** 从领取到结束最多 7 分半；数据库里领取 10 分钟过期 */
export const TOTAL_MS = 450_000;
const GATHER_MS = 50_000;
const CALL_MS = 270_000;
export const DEFAULT_OUTPUT_TOKENS = 6_000;

export interface BriefingPrice {
  /** 按供应商报的用量算，单位微元；算不出来返回 null */
  actual(response: ModelResponse): number | null;
  /** 没拿到用量时按请求大小和输出上限算最多多少 */
  upperBound(requestBytes: number, maxOutputTokens: number): number | null;
  searchMicros: number;
}

export interface BriefingOptions {
  model: ModelClient;
  search: SearchProvider;
  fetchImpl: typeof fetch;
  resolveHost: (host: string) => Promise<string[]>;
  now: () => Date;
  signal: AbortSignal;
  maxOutputTokens?: number;
  price?: BriefingPrice;
}

export interface BriefingOutcome {
  report: Report;
  errorCode: string | null;
  /** 给日志看的一行：只有次数、用量、金额、耗时和原因 */
  line: string;
}

function notSent(error: unknown): boolean {
  return error instanceof BudgetError || isCallNotSent(error);
}

/** 只写类别，不带接口返回的正文 */
export function failureText(error: unknown): string {
  if (error instanceof BudgetError) return error.message;
  if (error instanceof ModelHttpError) return error.status === 0 ? "模型接口连不上" : `模型接口返回 ${String(error.status)}`;
  if (error instanceof ModelResponseError) return "模型接口的返回看不懂";
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "等得太久，超时了";
  if (error instanceof Error && "status" in error && typeof error.status === "number") return `接口返回 ${String(error.status)}`;
  return error instanceof Error ? error.name : "未知错误";
}

function costMicros(price: BriefingPrice, gathered: GatherResult, calls: readonly LeanCall[], error: unknown, maxOutputTokens: number): number | null {
  let total = (gathered.searches - gathered.searchErrors.filter(notSent).length) * price.searchMicros;
  for (const call of calls) {
    if (call.response === null && notSent(error)) continue;
    const spent = (call.response === null ? null : price.actual(call.response)) ?? price.upperBound(call.requestBytes, maxOutputTokens);
    if (spent === null) return null;
    total += spent;
  }
  return total;
}

function reasonOf(gathered: GatherResult, written: LeanResult): string {
  if (gathered.materials.length === 0 && gathered.searchErrors.length > 0) {
    return `没有找到资料，搜索失败 ${String(gathered.searchErrors.length)} 次：${failureText(gathered.searchErrors.at(-1))}`;
  }
  if (written.error !== undefined) return failureText(written.error);
  return written.report.meta.degradations.join("；").replace(/「[^」]*」/g, "").slice(0, 300);
}

export async function writeBriefing(options: BriefingOptions): Promise<BriefingOutcome> {
  const startedAt = options.now();
  const started = performance.now();
  const day = beijingDate(startedAt);
  const maxOutputTokens = options.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(TOTAL_MS)]);

  const gathered = await gatherNews({
    search: options.search,
    fetchImpl: options.fetchImpl,
    resolveHost: options.resolveHost,
    now: startedAt,
    signal: AbortSignal.any([signal, AbortSignal.timeout(GATHER_MS)]),
    auditTaskId: `briefing:${day}:search`,
  });
  // 月账本或既有额度在中途拒绝时，前面搜到的材料也不能拿来发布一份残缺早报。
  const budgetStop = gathered.searchErrors.find((error) => error instanceof BudgetError);
  const writable = budgetStop === undefined ? gathered : { ...gathered, materials: [] };
  const written = await writeLeanReport({
    model: options.model,
    materials: writable.materials,
    date: day,
    userId: "me",
    signal,
    baseStats: { searches: gathered.searches, fetches: gathered.pagesRead, inputTokens: 0, outputTokens: 0, durationMs: 0 },
    maxOutputTokens,
    callTimeoutMs: CALL_MS,
    remainingMs: () => TOTAL_MS - (performance.now() - started),
    auditTaskId: (attempt) => `briefing:${day}:${attempt}`,
  });

  const { report, calls } = written;
  const stats = report.meta.stats;
  stats.durationMs = Math.round(performance.now() - started);
  const ok = report.status !== "failed" && report.cards.length > 0;
  const reason = reasonOf(writable, written);
  const micros = options.price === undefined ? null : costMicros(options.price, gathered, calls, written.error, maxOutputTokens);
  const unknown = calls.filter((call) => call.response === null && !notSent(written.error)).length;
  const line = [
    ok ? `早报已生成：状态 ${report.status}，${String(report.cards.length)} 条` : `早报没有生成：状态 failed，原因：${reason || "不明"}`,
    `搜索 ${String(gathered.searches)} 次（${String(gathered.hits)} 条结果）`,
    `读到 ${String(gathered.pagesRead)}/${String(gathered.picked)} 页`,
    `模型 ${String(calls.length)} 次`,
    `输入 ${String(stats.inputTokens)} token`,
    `输出 ${String(stats.outputTokens)} token`,
    ...(unknown > 0 ? [`${String(unknown)} 次没拿到用量，金额按上限算`] : []),
    ...(written.truncated > 0 ? [`${String(written.truncated)} 次输出被截断`] : []),
    micros === null ? "金额算不出（价格表没配全）" : `约 ${(micros / 1_000_000).toFixed(3)} 元`,
    `用时 ${String(Math.round(stats.durationMs / 1000))} 秒`,
    ...(ok && reason.length > 0 ? [`说明：${reason}`] : []),
  ].join("，");
  const errorCode = ok
    ? null
    : budgetStop instanceof BudgetError
      ? `budget_${budgetStop.reason}`
      : gathered.materials.length === 0 ? "no_material" : written.error !== undefined ? "model_error" : "write_error";
  return { report, errorCode, line };
}
