import { createHash } from "node:crypto";
import type { ModelClient } from "../../agent/index.js";
import { createWebFetchTool, type SearchHit } from "../../tools/index.js";
import { CHECK_ROLE, checkFacts, checkOutputSchema, checkTask, nothingRead, runCheck, tidyCheck, writtenChanges, type CheckJobInput, type CheckOutput, type CheckRun } from "../check.js";
import { formatInstruction, runWriter } from "../harness/call.js";
import { buildContext, type BuiltContext, type ResearchPage } from "../harness/context.js";
import { canonicalEvidenceUrl } from "../harness/evidence.js";
import { createResearchMeter } from "../harness/meter.js";
import { reportResearchDone, type PipelineDeps } from "../harness/pipeline.js";
import { answerProblem, verifySources } from "../harness/sources.js";
import { nextPageTurn } from "../one-by-one.js";
import { comparePage, isRelated, isUnreadable, markPage, watchTerms, type PageChange } from "./compare.js";
import { MAX_PAGES, type PageNote, type RecheckNotes, type WatchNote } from "./notes.js";
import { bodyLines, type PageLine } from "./page-text.js";

/** 复查一条追踪：先重读上次的网页比对，变了才问一次模型。 */

const DAY_MS = 86_400_000;
const NEW_PAGES = 3;
const ASK_PAGES = 5;
/** 第一次请求留一点余地，格式不对时补问一次也不超过上限 */
const REPAIR_ROOM = 1_000;
const ALL_MISSED = "上次的网页都没读到";
export const PAGE_CHANGED = "页面有变化，点开看看";
export const PAGE_ADDED = "有新的页面，点开看看";

const ROLE = [
  CHECK_ROLE,
  "材料是同一个网页前后两次不一样的地方：「之前」是上次的原文，「现在」是这次的原文。",
  "只是换了说法或排版，或者和要盯的事无关，填 no_change。",
  "body 只说现在是什么样。",
].join("\n");

export interface RecheckOptions {
  searchEveryDays?: number;
  missedDaysLimit?: number;
  maxRequestBytes?: number;
  maxOutputTokens?: number;
  /** 这个错是不是「额度用完了，没有发出去」 */
  outOfBudget: (error: unknown) => boolean;
  /** 只报数字和走了哪条路，不含内容和网址 */
  onResult?: (result: { path: "full" | "same" | "changed"; ok: boolean; unpaid: boolean }) => void;
}

interface Item {
  url: string;
  title: string;
  change: PageChange;
  /** 以前没见过的网页 */
  added: PageNote | null;
}

const urlKey = (url: string): string => createHash("sha1").update(canonicalEvidenceUrl(url)).digest("base64url").slice(0, 10);
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const clip = (text: string, max: number): string => Array.from(text).slice(0, max).join("");

function materialOf(item: Item, chars: number): string {
  const take = (lines: readonly string[]): string => {
    const out: string[] = [];
    let left = chars;
    for (const line of lines) {
      if (left <= 0) break;
      out.push(clip(line, left));
      left -= line.length;
    }
    return out.join("\n");
  };
  if (item.added !== null) return `以前没见过这个网页。\n现在：\n${take(item.added.excerpt)}`;
  return `之前：\n${item.change.before.length === 0 ? "（没有下面这几句）" : take(item.change.before)}\n现在：\n${item.change.after.length === 0 ? "（上面这几句不见了）" : take(item.change.after)}`;
}

export async function runRecheck(input: CheckJobInput, deps: PipelineDeps, notes: RecheckNotes, options: RecheckOptions): Promise<CheckRun> {
  const watchId = input.watchId ?? "";
  const maxBytes = options.maxRequestBytes ?? 9_216;
  const terms = watchTerms(input.query, input.target?.title ?? "");
  const signal = deps.signal ?? new AbortController().signal;
  const meter = createResearchMeter();
  let pagesRead = 0;
  /** 有网站好好回了话：读不到是它不给看，不是没连上 */
  let answered = false;
  const fetchImpl: typeof fetch = async (...args) => {
    const response = await deps.fetchImpl(...args);
    if (response.status < 500) answered = true;
    return response;
  };
  const report = (path: "full" | "same" | "changed", run: CheckRun, unpaid = false): CheckRun => {
    options.onResult?.({ path, ok: run.ok, unpaid });
    // 完整研究自己会报
    if (path !== "full") reportResearchDone(deps, meter.finish({ task: "check", method: "compare", ok: run.ok, pagesRead }));
    return run;
  };
  const noteOf = (url: string, title: string, lines: readonly PageLine[], at = deps.now()): PageNote => {
    return { url, title: clip(title.trim(), 200) || clip(url, 200), seenAt: at.toISOString(), ...markPage(lines, terms, at) };
  };

  async function read(url: string): Promise<PageLine[] | null> {
    let lines: PageLine[] | null = null;
    const tool = createWebFetchTool({ fetchImpl, resolveHost: deps.resolveHost, now: deps.now, onBody: (_url, body) => { lines = bodyLines(body); } });
    const output = await meter.read(() => tool.execute({ url }, { runId: input.jobId, signal }));
    const found = lines as PageLine[] | null;
    return output.isError === true || found === null || isUnreadable(found) ? null : found;
  }

  /** 原来的完整研究；顺手记下读过的网页，供下次比对 */
  async function full(): Promise<CheckRun> {
    const seen = new Map<string, { url: string; lines: PageLine[]; at: Date }>();
    const run = await runCheck(input, {
      ...deps,
      onBody(url, body) {
        deps.onBody?.(url, body);
        const lines = bodyLines(body);
        if (!isUnreadable(lines)) seen.set(canonicalEvidenceUrl(url), { url, lines, at: deps.now() });
      },
    });
    if (run.ok && seen.size > 0) {
      const read = new Map<string, PageNote>();
      // 一页要算不少：做完一页让出一次，别的请求插得进来
      for (const [key, page] of seen) {
        await nextPageTurn();
        read.set(key, noteOf(page.url, page.url, page.lines, page.at));
      }
      const titles = new Map(run.sources.map((source) => [canonicalEvidenceUrl(source.url), source.title]));
      const pages = [...read].map(([key, page]) => ({ page: { ...page, title: clip(titles.get(key) ?? page.title, 200) }, cited: titles.has(key) }));
      const rank = (item: (typeof pages)[number]): number => (item.cited ? 2 : 0) + (item.page.excerpt.length > 0 ? 1 : 0);
      notes.put({
        watchId,
        query: input.query,
        checkedAt: deps.now().toISOString(),
        searchedOn: input.today,
        missedDays: 0,
        missedOn: null,
        pages: pages.sort((left, right) => rank(right) - rank(left)).slice(0, MAX_PAGES).map((item) => item.page),
        seen: [...read.values()].map((page) => urlKey(page.url)),
      });
    }
    return report("full", run);
  }

  const old = watchId === "" ? null : notes.get(watchId);
  if (old === null || old.query !== input.query) return full();

  const now = await Promise.all(old.pages.map(async (page) => {
    const lines = await read(page.url);
    if (lines !== null) {
      pagesRead += 1;
      deps.onProgress?.({ stage: "search", pagesRead });
    }
    return { page, lines };
  }));
  if (signal.aborted) return { ok: false, error: "已中止", tokens: 0 };
  if (pagesRead === 0) {
    const missedDays = old.missedOn === input.today ? old.missedDays : old.missedDays + 1;
    const again = missedDays >= (options.missedDaysLimit ?? 3);
    notes.put({ ...old, missedDays: again ? 0 : missedDays, missedOn: input.today });
    if (again) return full();
    return report("same", answered ? nothingRead(0) : { ok: false, error: ALL_MISSED, tokens: 0 });
  }

  const at = deps.now();
  const items: Item[] = [];
  const pages = now.map(({ page, lines }): PageNote => {
    if (lines === null) return page;
    const change = comparePage(page, new Date(page.seenAt), lines, terms, at);
    if (change !== null) items.push({ url: page.url, title: page.title, change, added: null });
    return noteOf(page.url, page.title, lines);
  });
  const next: WatchNote = { ...old, checkedAt: at.toISOString(), missedDays: 0, missedOn: null, pages };

  if (daysBetween(old.searchedOn, input.today) >= (options.searchEveryDays ?? 3)) {
    const hits = await meter.search(deps.search).search(input.query, { maxResults: 5, signal, auditTaskId: input.jobId }).catch((): SearchHit[] | null => null);
    // 没搜成（出错或没额度）就不记日期，下次再搜；比对的结果照样作数
    if (hits !== null) next.searchedOn = input.today;
    const known = new Set([...old.seen, ...old.pages.map((page) => urlKey(page.url))]);
    const fresh = (hits ?? []).filter((hit) => !known.has(urlKey(hit.url)) && isRelated(`${hit.title} ${hit.snippet}`, terms)).slice(0, NEW_PAGES);
    const found = await Promise.all(fresh.map(async (hit) => ({ hit, lines: await read(hit.url) })));
    for (const { hit, lines } of found) {
      if (lines === null) continue;
      const added = noteOf(hit.url, hit.title, lines);
      const related = added.excerpt.some((line) => isRelated(line, terms)) || isRelated(lines.map((line) => line.text).join(" "), terms);
      if (related && added.excerpt.length > 0) {
        if (items.length >= ASK_PAGES) continue;
        items.push({ url: hit.url, title: added.title, change: { before: [], after: added.excerpt }, added });
      }
      next.seen = [...next.seen, urlKey(hit.url)];
    }
  }

  if (items.length === 0) {
    notes.put(next);
    return report("same", { ok: true, output: { outcome: "no_change", timeChange: null, body: null }, sources: [], tokens: 0 });
  }

  const real: ResearchPage[] = items.map((item, index) => ({ id: `s${String(index + 1)}`, title: item.title, url: item.url, text: "" }));
  const instruction = formatInstruction(checkOutputSchema) ?? "";
  const shownOf = (chars: number): ResearchPage[] => items.map((item, index) => ({ id: `s${String(index + 1)}`, title: clip(item.title, 60), url: clip(item.url, 120), text: materialOf(item, chars) }));
  const build = (chars: number): BuiltContext => buildContext({
    role: "writer", rolePrompt: ROLE, aboutYou: null, memory: [], entry: null, goalContext: [], history: [],
    research: shownOf(chars),
    task: checkTask(input), now: at, rules: deps.rules,
  });
  const sizeOf = (system: string, messages: unknown): number => Buffer.byteLength(JSON.stringify({ system, messages })) + 300;
  let chars = 1_200;
  let context = build(chars);
  while (chars > 40 && sizeOf(`${context.system}\n\n${instruction}`, [{ role: "user", content: context.user }]) > maxBytes - REPAIR_ROOM) {
    chars = Math.floor(chars * 0.8);
    context = build(chars);
  }

  const shown = shownOf(chars);
  const mismatched = (value: CheckOutput): boolean => writtenChanges(value, shown, input.today) !== value;

  let unpaid = false;
  const base = meter.model(deps.recheckModel ?? deps.writerModel ?? deps.model);
  const model: ModelClient = {
    async complete(request) {
      if (sizeOf(request.system, request.messages) > maxBytes) throw new Error("请求超过上限，没有发出");
      try {
        return await base.complete({ ...request, maxOutputTokens: options.maxOutputTokens ?? 2_000 });
      } catch (error) {
        unpaid = options.outOfBudget(error);
        throw error;
      }
    },
  };
  deps.onProgress?.({ stage: "write", pagesRead });
  const written = await runWriter("recheck", context, checkOutputSchema, { ...deps, model }, (value) => answerProblem({ factFields: checkFacts, tidy: tidyCheck, mismatched }, value, real));
  const tokens = written.usage.inputTokens + written.usage.outputTokens;

  if (!written.ok && unpaid) {
    const changed = items.slice(0, 3).map((_item, index) => `s${String(index + 1)}`);
    const body = `${items.every((item) => item.added !== null) ? PAGE_ADDED : PAGE_CHANGED}${changed.map((id) => `[${id}]`).join("")}`;
    notes.put(next);
    return report("changed", { ok: true, output: { outcome: "weak", timeChange: null, body }, sources: verifySources({ facts: [body], others: [] }, real).sources, tokens }, true);
  }
  // 没问成就不更新记录，下次重试时这些变化还在
  if (!written.ok) return report("changed", { ok: false, error: written.detail || written.reason, tokens });
  deps.onProgress?.({ stage: "verify", pagesRead });
  const output = writtenChanges(tidyCheck(written.value), shown, input.today);
  const check = verifySources(checkFacts(output), real);
  if (!check.ok) return report("changed", { ok: false, error: "source_mismatch", tokens });

  // 新网页说到了这件事，以后也一起看；满了就换掉这次没读到的，再换最后一页
  for (const [index, item] of items.entries()) {
    if (item.added === null || !check.sources.some((source) => source.id === `s${String(index + 1)}`)) continue;
    if (next.pages.length >= MAX_PAGES) {
      const lost = now.find(({ page, lines }) => lines === null && next.pages.includes(page))?.page ?? next.pages.at(-1);
      next.pages = next.pages.filter((page) => page !== lost);
    }
    next.pages = [item.added, ...next.pages];
  }
  notes.put(next);
  return report("changed", { ok: true, output, sources: check.sources, tokens });
}
