import { sourceIdsInBody } from "../../schemas/citations.js";
import type { Source } from "../../schemas/report.js";
import type { ResearchPage } from "./context.js";
import { clipChars } from "./trace.js";

export interface SourceCheck {
  ok: boolean;
  unknownIds: string[];
  unsourced: number[];
  sources: Source[];
}

function sourceNumber(id: string): number {
  const match = /^s(\d+)$/.exec(id);
  const digits = match?.[1];
  if (digits === undefined) return Number.MAX_SAFE_INTEGER;
  return Number(digits);
}

function toSource(page: ResearchPage): Source {
  const title = clipChars(page.title, 200);
  return { id: page.id, url: page.url, title };
}

export function verifySources(
  input: { facts: string[]; others: string[] },
  pages: readonly ResearchPage[],
): SourceCheck {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const unknownIds: string[] = [];
  const unknownSeen = new Set<string>();
  const cited: string[] = [];
  const citedSeen = new Set<string>();
  const unsourced: number[] = [];

  const take = (id: string): void => {
    if (byId.has(id)) {
      if (!citedSeen.has(id)) {
        citedSeen.add(id);
        cited.push(id);
      }
      return;
    }
    if (!unknownSeen.has(id)) {
      unknownSeen.add(id);
      unknownIds.push(id);
    }
  };

  input.facts.forEach((fact, index) => {
    const ids = sourceIdsInBody(fact);
    if (ids.length === 0) unsourced.push(index);
    for (const id of ids) take(id);
  });
  for (const other of input.others) {
    for (const id of sourceIdsInBody(other)) take(id);
  }

  const sources = cited
    .flatMap((id) => {
      const page = byId.get(id);
      return page === undefined ? [] : [page];
    })
    .sort((left, right) => sourceNumber(left.id) - sourceNumber(right.id))
    .map((page) => toSource(page));

  return {
    ok: unknownIds.length === 0 && unsourced.length === 0,
    unknownIds,
    unsourced,
    sources,
  };
}

/** 先问便宜的那次用：和最后那道核对看的是同一份，写法不标准的先改好，免得为 [1] 换一家重答 */
export function answerProblem<T>(
  input: { factFields: (value: T) => { facts: string[]; others: string[] }; tidy?: (value: T) => T; mismatched?: (value: T, pages: readonly ResearchPage[]) => boolean },
  raw: T,
  pages: readonly ResearchPage[],
): "source_mismatch" | null {
  const value = input.tidy?.(raw) ?? raw;
  return input.mismatched?.(value, pages) === true ? "source_mismatch" : sourceProblem(input.factFields(value), pages);
}

/** 来源编号对不上，就换一家重写 */
function sourceProblem(input: { facts: string[]; others: string[] }, pages: readonly ResearchPage[]): "source_mismatch" | null {
  return verifySources(input, pages).ok ? null : "source_mismatch";
}
