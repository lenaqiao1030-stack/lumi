import type { ModelClient, ModelResponse } from "../agent/index.js";
import { validateReport, type Report } from "../schemas/index.js";
import type { Material } from "./materials.js";
import {
  acceptableSummary,
  buildUserContent,
  candidate,
  DEGRADED_SUMMARY,
  EMPTY_SUMMARY,
  FAILED_SUMMARY,
  failedReport,
  initialStats,
  keepValidCards,
  parseWriterOutput,
  sourcePool,
  WRITER_SYSTEM_PROMPT,
  type BaseStats,
  type KeptCard,
  type Stats,
  type WriterDraft,
} from "./writer.js";

/** 全站早报的写作：正常问一次模型，最多两次；请求大小、输出和时间都有上限。 */

const MAX_CALLS = 2;
const ENOUGH_CARDS = 3;
/** 第一次请求的上限。按 1 字节算 1 个 token、输出用满，加上 3 次搜索也不到 0.8 元 */
export const FIRST_REQUEST_BYTES = 23_000;
/** 重写时在同样的材料后面加几句说明，最多多这么多 */
const RETRY_NOTE_BYTES = 1_500;
export const MAX_REQUEST_BYTES = FIRST_REQUEST_BYTES + RETRY_NOTE_BYTES;
/** 模型名、思考档位等固定字段 */
const ENVELOPE_BYTES = 400;
const TITLE_CHARS = 120;
const SNIPPET_CHARS = 500;
const MIN_TEXT_BYTES = 200;
const MAX_TEXT_BYTES = 6_000;
/** 剩下的时间不够写完一次，就不再花钱 */
const MIN_CALL_MS = 60_000;

const SHARED_NOTE = "这份早报给所有人看，不写 forYou 和 suggestedTasks。";
const TRUNCATED = "上一次没写完就到了长度上限：想得简短些，写 1 条头条和 2 条短讯就够";

export interface LeanCall {
  requestBytes: number;
  /** 没有拿到回答时为 null，用量未知 */
  response: ModelResponse | null;
}

export interface LeanResult {
  report: Report;
  calls: LeanCall[];
  truncated: number;
  /** 模型调用本身失败时的原因 */
  error?: unknown;
}

export interface LeanWriteOptions {
  model: ModelClient;
  materials: readonly Material[];
  date: string;
  userId: string;
  signal: AbortSignal;
  baseStats: BaseStats;
  maxOutputTokens: number;
  callTimeoutMs: number;
  /** 离必须结束还有多久 */
  remainingMs: () => number;
  /** 真实共享早报给首轮和复试分开记账；本地日报沿用旧 daily 键。 */
  auditTaskId?: (attempt: "first" | "retry") => string;
}

function clipBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  let used = 0;
  let out = "";
  for (const char of text) {
    used += Buffer.byteLength(char);
    if (used > max) break;
    out += char;
  }
  return `${out}…`;
}

function clipChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max).join("")}…`;
}

export function requestSize(content: string): number {
  return ENVELOPE_BYTES + Buffer.byteLength(JSON.stringify([
    { role: "system", content: WRITER_SYSTEM_PROMPT },
    { role: "user", content },
  ]));
}

/** 每份材料分到同样多的篇幅，短的用不完就让给长的；实在放不下从最后一份开始去掉 */
export function fitMaterials(date: string, materials: readonly Material[]): { content: string; used: Material[] } {
  let used = materials.map((item): Material => ({
    ...item,
    title: clipChars(item.title, TITLE_CHARS),
    ...(item.snippet === undefined ? {} : { snippet: clipChars(item.snippet, SNIPPET_CHARS) }),
  }));
  const build = (cap: number): string => `${buildUserContent(date, undefined, used.map((item) => (
    item.text === undefined ? item : { ...item, text: clipBytes(item.text, cap) }
  )))}\n${SHARED_NOTE}`;
  while (used.length > 1 && requestSize(build(MIN_TEXT_BYTES)) > FIRST_REQUEST_BYTES) used = used.slice(0, -1);
  let low = MIN_TEXT_BYTES;
  let high = MAX_TEXT_BYTES;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (requestSize(build(middle)) <= FIRST_REQUEST_BYTES) low = middle;
    else high = middle - 1;
  }
  return { content: build(low), used };
}

/** 重写时只在材料后面加说明，不带上一次写的东西；材料在前，还能用上缓存 */
function withRetryNote(content: string, errors: readonly string[]): string {
  const base = requestSize(content);
  let note = "\n\n上一次写的有下面这些问题，这次避开，整份重写，只输出 JSON：";
  for (const error of errors) {
    const next = `${note}\n- ${clipChars(error, 80)}`;
    if (requestSize(content + next) - base > RETRY_NOTE_BYTES) break;
    note = next;
  }
  return content + note;
}

function withoutPersonal(cards: unknown): unknown {
  if (!Array.isArray(cards)) return cards;
  return cards.map((card: unknown) => {
    if (typeof card !== "object" || card === null || Array.isArray(card)) return card;
    return Object.fromEntries(Object.entries(card).filter(([key]) => key !== "forYou" && key !== "suggestedTasks"));
  });
}

interface Draft {
  report: Report | null;
  complete: boolean;
  errors: string[];
}

function review(draft: WriterDraft, options: LeanWriteOptions, allowedUrls: ReadonlySet<string>, stats: Stats): Draft {
  const { date, userId } = options;
  const shared = { date, personalized: false, userId, stats };
  const whole = validateReport(
    candidate({ ...shared, status: "complete", summary: draft.summary, cards: draft.cards, sources: draft.sources, degradations: [] }),
    { allowedUrls },
  );
  if (whole.ok) return { report: whole.report, complete: true, errors: [] };

  const summary = acceptableSummary(draft.summary) ? draft.summary : DEGRADED_SUMMARY;
  const total = Array.isArray(draft.cards) ? draft.cards.length : 0;
  const valid = keepValidCards(draft, date, summary, false, userId, stats, allowedUrls);
  // 头条放最前；一张一张加，和前面冲突的（第二条头条、开头相同）不要
  const ordered = [...valid.filter((item) => item.card.tier === "lead"), ...valid.filter((item) => item.card.tier === "brief")];
  let kept: KeptCard[] = [];
  let report: Report | null = null;
  for (const item of ordered) {
    const next = [...kept, item];
    const checked = validateReport(
      candidate({
        ...shared, status: "degraded", summary, cards: next.map((entry) => entry.card), sources: sourcePool(next),
        degradations: [`写了 ${String(total)} 条，去掉不合格的 ${String(total - next.length)} 条`],
      }),
      { allowedUrls },
    );
    if (!checked.ok) continue;
    kept = next;
    report = checked.report;
  }
  return { report, complete: false, errors: whole.errors };
}

export async function writeLeanReport(options: LeanWriteOptions): Promise<LeanResult> {
  const calls: LeanCall[] = [];
  let truncated = 0;
  const stats = initialStats(options.baseStats, options.materials.length);
  const failed = (reason: string, summary = FAILED_SUMMARY): Report => failedReport({
    date: options.date, summary, personalized: false, userId: options.userId, degradations: [reason], stats,
  });
  if (options.materials.length === 0) return { report: failed("没有找到资料", EMPTY_SUMMARY), calls, truncated };

  const { content, used } = fitMaterials(options.date, options.materials);
  const allowedUrls = new Set(used.map((item) => item.url));
  let best: Report | null = null;
  let errors: string[] = [];
  let failure: unknown;

  while (calls.length < MAX_CALLS) {
    const left = options.remainingMs();
    if (options.signal.aborted || left < MIN_CALL_MS) {
      if (errors.length === 0) errors = ["时间不够，没有开始写"];
      break;
    }
    const message = calls.length === 0 ? content : withRetryNote(content, errors);
    const call: LeanCall = { requestBytes: requestSize(message), response: null };
    calls.push(call);
    try {
      call.response = await options.model.complete({
        system: WRITER_SYSTEM_PROMPT,
        messages: [{ role: "user", content: message }],
        tools: [],
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(Math.min(options.callTimeoutMs, left))]),
        maxOutputTokens: options.maxOutputTokens,
        auditTaskId: options.auditTaskId?.(calls.length === 1 ? "first" : "retry") ?? `daily:${options.date}`,
      });
    } catch (error) {
      // 超时、断线、额度不够：再问一次多半一样，不再花钱
      failure = error;
      errors = ["模型调用失败"];
      break;
    }
    stats.inputTokens += call.response.usage.inputTokens;
    stats.outputTokens += call.response.usage.outputTokens;
    if (call.response.truncated === true) truncated += 1;

    const parsed = parseWriterOutput(call.response.text);
    const draft: Draft = parsed.ok
      ? review({ ...parsed.draft, cards: withoutPersonal(parsed.draft.cards) }, options, allowedUrls, stats)
      : { report: null, complete: false, errors: [parsed.error] };
    // 模型觉得没有值得写的，再问也一样
    if (draft.complete && draft.report?.cards.length === 0) return { report: failed("没有值得写的新闻"), calls, truncated };
    if (draft.report !== null && draft.report.cards.length > (best?.cards.length ?? 0)) best = draft.report;
    if (draft.complete || (best?.cards.length ?? 0) >= ENOUGH_CARDS) break;
    errors = call.response.truncated === true ? [TRUNCATED] : draft.errors;
  }

  const report = best ?? failed(calls.length === 0 ? (errors[0] ?? "没有开始写") : `写了 ${String(calls.length)} 次都不合格：${errors.slice(0, 3).join("；")}`);
  report.meta.stats = { ...stats };
  return { report, calls, truncated, ...(failure === undefined ? {} : { error: failure }) };
}
