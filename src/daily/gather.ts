import { createWebFetchTool, type SearchHit, type SearchProvider } from "../tools/index.js";
import { articleText } from "./article-text.js";
import type { Material } from "./materials.js";
import { newsQueries, pickHits } from "./pick.js";

/** 早报查资料：固定 3 次搜索、按规则挑、并行读最多 8 个网页。全程不调用模型。 */

const RESULTS_PER_SEARCH = 20;
const MAX_PAGES = 8;
const SEARCH_TIMEOUT_MS = 12_000;
const EXCERPT_CHARS = 3000;

export interface GatherInput {
  search: SearchProvider;
  fetchImpl: typeof fetch;
  resolveHost: (host: string) => Promise<string[]>;
  now: Date;
  signal: AbortSignal;
  auditTaskId: string;
}

export interface GatherResult {
  materials: Material[];
  searches: number;
  searchErrors: unknown[];
  hits: number;
  picked: number;
  /** 读到正文的网页数；其余用搜索摘要 */
  pagesRead: number;
}

/** web_fetch 的结果前面有几行说明，空行之后才是正文 */
function bodyOf(content: string): string {
  const at = content.indexOf("\n\n");
  return at === -1 ? "" : content.slice(at + 2).trim();
}

export async function gatherNews(input: GatherInput): Promise<GatherResult> {
  const groups: SearchHit[][] = [];
  const searchErrors: unknown[] = [];
  let searches = 0;
  for (const query of newsQueries(input.now)) {
    if (input.signal.aborted) break;
    searches += 1;
    try {
      groups.push(await input.search.search(query, {
        maxResults: RESULTS_PER_SEARCH,
        signal: AbortSignal.any([input.signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]),
        auditTaskId: input.auditTaskId,
      }));
    } catch (error) {
      searchErrors.push(error);
    }
  }

  const picked = pickHits(groups, input.now, MAX_PAGES);
  // 网址检查、重定向逐跳检查、大小和时间上限都沿用 web_fetch
  const page = createWebFetchTool({
    fetchImpl: input.fetchImpl,
    resolveHost: input.resolveHost,
    now: () => input.now,
    toText: (html) => ({ text: articleText(html, EXCERPT_CHARS), truncated: false }),
  });
  const texts = await Promise.all(picked.map(async (hit) => {
    const output = await page.execute({ url: hit.url }, { runId: input.auditTaskId, signal: input.signal });
    return output.isError === true ? "" : Array.from(bodyOf(output.content)).slice(0, EXCERPT_CHARS).join("");
  }));

  const materials = picked.flatMap((hit, index): Material[] => {
    const text = texts[index] ?? "";
    const snippet = hit.snippet.trim();
    if (text.length === 0 && snippet.length === 0) return [];
    return [{
      url: hit.url,
      title: hit.title.trim().length === 0 ? hit.url : hit.title,
      ...(text.length > 0 ? { text } : { snippet }),
      ...(hit.publishedAt === undefined ? {} : { publishedAt: hit.publishedAt }),
    }];
  });
  return { materials, searches, searchErrors, hits: groups.flat().length, picked: picked.length, pagesRead: texts.filter((text) => text.length > 0).length };
}
