import { z, type ZodType } from "zod";
import { createTimeLimit, timedBy } from "../../agent/time-limit.js";
import { createWebFetchTool, type SearchHit } from "../../tools/index.js";
import { nextPageTurn } from "../one-by-one.js";
import { isUnreadable } from "../recheck/compare.js";
import { bodyLines } from "../recheck/page-text.js";
import { runWriter, type FailReason } from "./call.js";
import type { BuiltContext, ResearchPage } from "./context.js";
import { canonicalEvidenceUrl, compactEvidencePages } from "./evidence.js";
import { PASSAGE_CHARS, passagesOf, rankHits, siteOf } from "./lean-pages.js";
import type { ResearchMeter } from "./meter.js";
import { nextQueryOf, reworded } from "./next-query.js";
import type { PipelineDeps, PipelineInput } from "./pipeline.js";
import { researchRequestSchema, type Research } from "./researcher.js";
import { sourceProblem, verifySources, type SourceCheck } from "./sources.js";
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
  | { ok: true; value: T; research: Research; check: SourceCheck; usage: Usage; rounds: number }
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

function withEnoughRule(context: BuiltContext): BuiltContext {
  return { ...context, system: `${context.system}\n${ENOUGH_RULE}` };
}

export async function runLean<T>(input: PipelineInput<T>, deps: PipelineDeps, meter: ResearchMeter): Promise<LeanResult<T>> {
  const parsed = researchRequestSchema.safeParse(input.request);
  const signal = deps.signal ?? new AbortController().signal;
  const taskId = deps.auditTaskId ?? crypto.randomUUID();
  const startedAt = deps.now().getTime();
  const tried = new Set<string>();
  let pages: ResearchPage[] = [];
  let searches = 0;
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
    let body: { text: string; html: boolean } | null = null;
    const limit = createTimeLimit(PAGE_MS, (abort) => abort(new DOMException("已超时", "TimeoutError")));
    const tool = createWebFetchTool({
      fetchImpl: deps.fetchImpl,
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
    if (output.isError === true || got === null) return null;
    await nextPageTurn();
    if (signal.aborted) return null;
    return meter.pick(() => {
      deps.onBody?.(hit.url, got);
      const lines = bodyLines(got);
      const text = isUnreadable(lines) ? "" : passagesOf(lines, about);
      return text.length === 0 ? null : { id: "s0", title: hit.title.trim() || siteOf(hit.url), url: hit.url, text };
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
  const accept = (value: T) => sourceProblem(input.factFields(value), pages);
  const verify = (value: T): SourceCheck => {
    deps.onProgress?.({ stage: "verify", pagesRead: pages.length });
    const check = verifySources(input.factFields(value), pages);
    emitTrace(deps.trace, deps.now, { type: "source_check", task: input.task, ok: check.ok, unknownIds: check.unknownIds, unsourced: check.unsourced });
    return check;
  };
  const mismatch = (check: SourceCheck): LeanResult<T> =>
    failed("source_mismatch", `unknownIds: ${check.unknownIds.join(", ")}; unsourced: ${check.unsourced.join(", ")}`);

  const hits = await search(query);
  if (signal.aborted) return failed("research_failed", "aborted");
  if (hits === null) return failed("research_failed", "搜索都没有成功");
  await readSome(rankHits(hits, query, today));
  if (pages.length === 0 && !signal.aborted) {
    // 一页都没有，没有东西可以问模型：代码换个说法再搜一次
    rounds = MAX_ROUNDS;
    const again = await search(reworded(query));
    await readSome(rankHits(again ?? [], query, today, tried));
  }
  if (signal.aborted) return failed("research_failed", "aborted");
  if (pages.length === 0) return failed("research_failed", "一个网页都没有读到");

  deps.onProgress?.({ stage: "write", pagesRead: pages.length });
  if (rounds === MAX_ROUNDS) {
    const only = await runWriter(input.task, input.writerContext(pages), input.schema, writerDeps, accept);
    usage = addUsage(usage, only.usage);
    if (!only.ok) return failed(only.reason, only.detail);
    const check = verify(only.value);
    return check.ok ? { ok: true, value: only.value, research: research(), check, usage, rounds } : mismatch(check);
  }

  const first = await runWriter(input.task, withEnoughRule(input.writerContext(pages)), judgedSchema(input.schema), writerDeps, (value) => accept(value.answer));
  usage = addUsage(usage, first.usage);
  if (!first.ok) return failed(first.reason, first.detail);
  const firstCheck = verify(first.value.answer);
  if (!firstCheck.ok) return mismatch(firstCheck);
  const settled = (): LeanResult<T> => ({ ok: true, value: first.value.answer, research: research(), check: firstCheck, usage, rounds });

  const next = first.value.enough ? null : nextQueryOf(first.value.nextQuery, { query, today, privateText: input.writerContext([]).user });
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
  const added = more === null ? 0 : await readSome(rankHits(more, `${query} ${next}`, today, tried), `${query} ${next}`);
  if (signal.aborted) return failed("aborted", "已中止");
  // 没有新东西就不再问，第一轮的结论照用
  if (added === 0) return settled();
  deps.onProgress?.({ stage: "write", pagesRead: pages.length });
  const second = await runWriter(input.task, input.writerContext(pages), input.schema, writerDeps, accept);
  usage = addUsage(usage, second.usage);
  if (!second.ok) {
    if (second.reason === "aborted") return failed(second.reason, second.detail);
    pages = firstPages;
    return settled();
  }
  const check = verify(second.value);
  return check.ok ? { ok: true, value: second.value, research: research(), check, usage, rounds } : mismatch(check);
}
