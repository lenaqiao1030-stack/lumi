import { z, type ZodType } from "zod";
import { createTimeLimit, timedBy } from "../../agent/time-limit.js";
import { createWebFetchTool, type SearchHit } from "../../tools/index.js";
import { nextPageTurn } from "../one-by-one.js";
import { isUnreadable } from "../recheck/compare.js";
import { bodyLines } from "../recheck/page-text.js";
import { numbersOn } from "../../pa/rules.js";
import { runWriter, type FailReason } from "./call.js";
import type { BuiltContext, ResearchPage } from "./context.js";
import { canonicalEvidenceUrl, compactEvidencePages } from "./evidence.js";
import { ageDays, firstSearch, freshNeed, freshRule, pageDate, publishedDate, secondSearch, type DatedSource } from "./freshness.js";
import { PASSAGE_CHARS, passagesOf, rankFresh, rankHits, siteOf } from "./lean-pages.js";
import type { ResearchMeter } from "./meter.js";
import { nextQueryOf, reworded } from "./next-query.js";
import type { PipelineDeps, PipelineInput } from "./pipeline.js";
import { researchRequestSchema, type Research } from "./researcher.js";
import { answerProblem, verifySources, type SourceCheck } from "./sources.js";
import { emptyToolContextStats } from "./tool-context.js";
import { addUsage, emitTrace, emptyUsage, type Usage } from "./trace.js";

/**
 * 查资料少想几遍：代码先搜、先读，模型一次写出结论；它说不够才再搜一次。最多两轮。
 * 搜索和网页都是不可信内容，只当数据；模型只能提一句「下一句搜什么」，发出去之前由代码检查。
 */

const MAX_ROUNDS = 2;
const PAGES_PER_ROUND = 3;
const SPARE_PAGES = 2;
const MAX_HITS = 10;
const SEARCH_MS = 15_000;
const PAGE_MS = 8_000;
/** 第二轮的请求最多多大：网页以外的部分，加上新读的几页。都往大里估 */
const WRITER_BYTES = 8 * 1024;
const MORE_PAGES_BYTES = PAGES_PER_ROUND * PASSAGE_CHARS * 3;
const DEFAULT_OUTPUT_TOKENS = 4_096;

const ENOUGH_RULE = [
  "结论写在 answer 里，照上面的要求写。另外判断这些材料够不够：",
  "官方或原始出处已经说清楚，或者已经说明还没公布，enough 填 true，nextQuery 填 null。",
  "关键的日期、状态没查到，或者几处说法不一样又没有原始出处，enough 填 false，nextQuery 写下一句该搜什么：换个说法，带上机构或活动的名字，30 字以内，只写公开的名字和要查的事，不写用户自己的情况。",
  "不管够不够，answer 都按现有材料写；没查到就直说，不猜。",
].join("\n");

export type LeanResult<T> =
  | { ok: true; value: T; research: Research; check: SourceCheck; usage: Usage; rounds: number; /** 用的材料还是旧的：最近的是这一天 */ asOf?: string; /** 引用的材料里最新的那条：编号和日期 */ dated?: DatedSource }
  | { ok: false; reason: FailReason | "research_failed"; detail: string; research: Research; usage: Usage; rounds: number };

interface Judged<T> {
  answer: T;
  enough: boolean;
  nextQuery: string | null;
}

const judged = new WeakMap<ZodType, ZodType>();

/** 同一种输出只包一次，格式说明才能跟着只生成一次。下一句太长不算格式错，由代码截短：不为它多问一次 */
function judgedSchema<T>(schema: ZodType<T>): ZodType<Judged<T>> {
  const known = judged.get(schema) ?? z.strictObject({ answer: schema, enough: z.boolean(), nextQuery: z.string().nullable() });
  judged.set(schema, known);
  return known as ZodType<Judged<T>>;
}

function withRule(context: BuiltContext, rule: string): BuiltContext {
  return { ...context, system: `${context.system}\n${rule}` };
}

export async function runLean<T>(input: PipelineInput<T>, deps: PipelineDeps, meter: ResearchMeter): Promise<LeanResult<T>> {
  const parsed = researchRequestSchema.safeParse(input.request);
  const signal = deps.signal ?? new AbortController().signal;
  const taskId = deps.auditTaskId ?? crypto.randomUUID();
  const startedAt = deps.now().getTime();
  const tried = new Set<string>();
  let pages: ResearchPage[] = [];
  let searches = 0;
  let fetchesTried = 0;
  /** 至少有一个网站正常回了话（非 5xx、非断网/超时）：读不到是它不给看，不是没连上 */
  let answered = false;
  let searchFailed = false;
  let usage = emptyUsage();
  let rounds = 1;

  const research = (detail?: string): Research => ({
    ok: detail === undefined,
    status: detail === undefined ? "completed" : signal.aborted ? "aborted" : "error",
    conclusion: "",
    pages,
    searches,
    usage: emptyUsage(),
    reused: false,
    contextStats: emptyToolContextStats(),
    ...(detail === undefined ? {} : { detail }),
  });
  const failed = (reason: FailReason | "research_failed", detail: string): LeanResult<T> => ({
    ok: false, reason, detail, research: research(reason === "research_failed" ? detail : undefined), usage, rounds,
  });
  if (!parsed.success) return failed("research_failed", parsed.error.issues.map((issue) => issue.message).join("\n"));
  const { query, today } = parsed.data;
  const need = input.fresh === undefined ? freshNeed(query) : input.fresh;
  const order = (found: readonly SearchHit[], about: string, skip?: ReadonlySet<string>): SearchHit[] =>
    need === null ? rankHits(found, about, today, skip) : rankFresh(found, about, today, need.kind, skip, input.prefer ?? null);
  const contextOf = (): BuiltContext => {
    const context = input.writerContext(pages);
    return need === null ? context : withRule(context, freshRule(need));
  };
  /** 问的是现在怎么样时，结论引用的那几页里最新的一页和它的日期；没有日期就没有 */
  const datedOf = (check: SourceCheck): { dated?: DatedSource } => {
    if (need === null) return {};
    const cited = new Set(check.sources.map((source) => source.id));
    const [latest] = pages.flatMap((page) => (cited.has(page.id) && page.date !== undefined ? [{ id: page.id, date: page.date }] : [])).sort((left, right) => (left.date < right.date ? 1 : -1));
    return latest === undefined ? {} : { dated: latest };
  };
  /** 结论靠的那几页里，最近的一页是哪天；超过了限度才返回 */
  const oldSince = (check: SourceCheck): string | undefined => {
    if (need === null || need.maxAgeDays === null) return undefined;
    const cited = new Set(check.sources.map((source) => source.id));
    const used = cited.size === 0 ? pages : pages.filter((page) => cited.has(page.id));
    const latest = used.flatMap((page) => page.date ?? []).sort().at(-1);
    return latest !== undefined && ageDays(latest, today) > need.maxAgeDays ? latest : undefined;
  };

  /** 没搜成是 null，搜成了没有结果是空的 */
  async function search(text: string): Promise<SearchHit[] | null> {
    const limit = createTimeLimit(SEARCH_MS, (abort) => abort(new DOMException("已超时", "TimeoutError")));
    try {
      const hits = await timedBy(limit, () => deps.search.search(text, { maxResults: MAX_HITS, signal: AbortSignal.any([signal, limit.signal]), auditTaskId: taskId }));
      searches += 1;
      return hits;
    } catch {
      // 原来的错误由外面那一层记着（额度、停用）；这里只当没搜成
      return null;
    } finally {
      limit.clear();
    }
  }

  async function open(hit: SearchHit, about: string): Promise<ResearchPage | null> {
    tried.add(canonicalEvidenceUrl(hit.url));
    fetchesTried += 1;
    let body: { text: string; html: boolean } | null = null;
    let status: number | null = null;
    let fetchError = false;
    const fetchImpl: typeof fetch = async (...args) => {
      try {
        const response = await deps.fetchImpl(...args);
        status = response.status;
        return response;
      } catch (error) {
        fetchError = true;
        throw error;
      }
    };
    const limit = createTimeLimit(PAGE_MS, (abort) => abort(new DOMException("已超时", "TimeoutError")));
    const tool = createWebFetchTool({
      fetchImpl,
      resolveHost: deps.resolveHost,
      now: deps.now,
      onBody: (_url, raw) => { body = raw; },
      // 下载可以同时，拆网页要排队，所以这里先不转
      toText: () => ({ text: "", truncated: false }),
    });
    const output = await meter
      .read(() => tool.execute({ url: hit.url }, { runId: taskId, signal: AbortSignal.any([signal, limit.signal]) }))
      .finally(() => limit.clear());
    const got = body as { text: string; html: boolean } | null;
    const code = status as number | null;
    const threw = fetchError as boolean;
    const reached = !threw && !limit.signal.aborted && !signal.aborted && code !== null && code < 500;
    const cleanNon2xx = reached && (code < 200 || code >= 300);
    const cleanBodyless2xx = reached && code >= 200 && code < 300 && (output.content === "不支持的内容类型" || output.content === "响应体超过 1 MB");
    if (got !== null || cleanNon2xx || cleanBodyless2xx) answered = true;
    if (output.isError === true || got === null) return null;
    await nextPageTurn();
    if (signal.aborted) return null;
    return meter.pick(() => {
      deps.onBody?.(hit.url, got);
      const lines = bodyLines(got);
      const text = isUnreadable(lines) ? "" : passagesOf(lines, about);
      const date = text.length === 0 || need === null ? null : pageDate(hit, text, today);
      return text.length === 0 ? null : { id: "s0", title: hit.title.trim() || siteOf(hit.url), url: hit.url, text, ...(need === null ? {} : { published: publishedDate(hit.publishedAt, today) }), ...(date === null ? {} : { date }) };
    });
  }

  /** 同时开几个；哪个打不开，马上用下一个替补 */
  async function readSome(hits: readonly SearchHit[], about = query): Promise<number> {
    const queue = hits.slice(0, PAGES_PER_ROUND + SPARE_PAGES).map((hit, order) => ({ hit, order }));
    const got: { page: ResearchPage; order: number }[] = [];
    const before = pages.length;
    await Promise.all(Array.from({ length: PAGES_PER_ROUND }, async () => {
      for (let next = queue.shift(); next !== undefined && !signal.aborted; next = queue.shift()) {
        const page = await open(next.hit, about);
        if (page === null) continue;
        got.push({ page, order: next.order });
        deps.onPage?.(before + got.length);
        return;
      }
    }));
    // 编号按该先读哪个排，不看谁先下载完；第一轮的编号不变
    pages = compactEvidencePages([...pages, ...got.sort((left, right) => left.order - right.order).map((item) => item.page)]);
    return pages.length - before;
  }

  const writerDeps = { ...deps, auditTaskId: taskId, model: deps.writerModel ?? deps.model };
  const accept = (value: T) => answerProblem(input, value, pages);
  const verify = (value: T): SourceCheck => {
    deps.onProgress?.({ stage: "verify", pagesRead: pages.length });
    const check = verifySources(input.factFields(value), pages);
    emitTrace(deps.trace, deps.now, { type: "source_check", task: input.task, ok: check.ok, unknownIds: check.unknownIds, unsourced: check.unsourced });
    return check;
  };
  const tidy = (value: T): T => input.tidy?.(value) ?? value;
  const mismatch = (check: SourceCheck): LeanResult<T> =>
    failed("source_mismatch", `unknownIds: ${check.unknownIds.join(", ")}; unsourced: ${check.unsourced.join(", ")}`);

  const hits = await search(firstSearch(query, today, need));
  if (signal.aborted) return failed("research_failed", "aborted");
  if (hits === null) return failed("research_failed", "搜索都没有成功");
  await readSome(order(hits, query));
  if (pages.length === 0 && !signal.aborted) {
    // 一页都没有，没有东西可以问模型：代码换个说法再搜一次
    rounds = MAX_ROUNDS;
    const again = await search(need === null ? reworded(query) : secondSearch(query, null, today));
    if (again === null) searchFailed = true;
    else await readSome(order(again, query, tried));
  }
  if (signal.aborted) return failed("research_failed", "aborted");
  if (pages.length === 0) {
    const none = failed("research_failed", searchFailed ? "搜索失败" : "一个网页都没有读到");
    return !searchFailed && (fetchesTried === 0 || answered)
      ? { ...none, research: { ...none.research, empty: true } }
      : none;
  }

  deps.onProgress?.({ stage: "write", pagesRead: pages.length });
  if (rounds === MAX_ROUNDS) {
    const only = await runWriter(input.task, contextOf(), input.schema, writerDeps, accept);
    usage = addUsage(usage, only.usage);
    if (!only.ok) return failed(only.reason, only.detail);
    const value = tidy(only.value);
    const check = verify(value);
    return check.ok ? { ok: true, value, research: research(), check, usage, rounds, asOf: oldSince(check), ...datedOf(check) } : mismatch(check);
  }

  const first = await runWriter(input.task, withRule(contextOf(), ENOUGH_RULE), judgedSchema(input.schema), writerDeps, (value) => accept(value.answer));
  usage = addUsage(usage, first.usage);
  if (!first.ok) return failed(first.reason, first.detail);
  const answer = tidy(first.value.answer);
  const firstCheck = verify(answer);
  if (!firstCheck.ok) return mismatch(firstCheck);
  const settled = (): LeanResult<T> => ({ ok: true, value: answer, research: research(), check: firstCheck, usage, rounds, asOf: oldSince(firstCheck), ...datedOf(firstCheck) });

  // 开着时，模型说够了，代码还要看够不够新、要的东西在不在；这会多搜一次、多问一次，关着就只听模型的
  const strict = numbersOn(deps.rules);
  const enough = first.value.enough && !(strict && (oldSince(firstCheck) !== undefined || input.lacking?.(answer, pages) === true));
  const proposed = enough ? null : nextQueryOf(first.value.nextQuery, { query, today, privateText: input.writerContext([]).user });
  const next = enough || need === null || (!strict && proposed === null) ? proposed : secondSearch(query, proposed, today);
  if (next === null) return settled();
  if (deps.now().getTime() - startedAt >= deps.rules.researcher.maxDurationSec * 1000) return settled();
  const plan = {
    calls: [{ requestBytes: WRITER_BYTES + Buffer.byteLength(JSON.stringify(pages)) + MORE_PAGES_BYTES, outputTokens: deps.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS }],
    searches: 1,
  };
  // 剩下的钱不够再来一轮：就用第一轮的结论
  if (deps.quota?.spare !== undefined && !(await deps.quota.spare(plan))) return settled();

  rounds = MAX_ROUNDS;
  const firstPages = pages;
  deps.onProgress?.({ stage: "search", pagesRead: pages.length });
  const more = await search(next);
  const about = `${query} ${need === null ? next : (proposed ?? "")}`.trim();
  const added = more === null ? 0 : await readSome(order(more, about, tried), about);
  if (signal.aborted) return failed("aborted", "已中止");
  // 没有新东西就不再问，第一轮的结论照用
  if (added === 0) return settled();
  deps.onProgress?.({ stage: "write", pagesRead: pages.length });
  const second = await runWriter(input.task, contextOf(), input.schema, writerDeps, accept);
  usage = addUsage(usage, second.usage);
  if (!second.ok) {
    if (second.reason === "aborted") return failed(second.reason, second.detail);
    pages = firstPages;
    return settled();
  }
  const value = tidy(second.value);
  const check = verify(value);
  return check.ok ? { ok: true, value, research: research(), check, usage, rounds, asOf: oldSince(check), ...datedOf(check) } : mismatch(check);
}
