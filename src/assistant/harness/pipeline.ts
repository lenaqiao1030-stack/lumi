import type { ZodType } from "zod";
import type { Source } from "../../schemas/report.js";
import type { SearchHit } from "../../tools/index.js";
import type { BuiltContext, ResearchPage } from "./context.js";
import {
  loadVerifiedEvidence,
  saveVerifiedEvidence,
  type EvidenceReusePolicy,
  type EvidenceStore,
} from "./evidence.js";
import { runWriter, type FailReason } from "./call.js";
import { freshNeed, freshRule, type DatedSource, type FreshNeed } from "./freshness.js";
import { runLean } from "./lean.js";
import { createResearchMeter, type ResearchMeter, type ResearchMethod, type ResearchStats } from "./meter.js";
import { answerProblem, verifySources } from "./sources.js";
import {
  addUsage,
  emitTrace,
  emptyUsage,
  redactedDetail,
  type Usage,
} from "./trace.js";
import { runResearcher, type Research, type ResearchDeps, type ResearchRequest } from "./researcher.js";
import { emptyToolContextStats, type ToolContextCompactionStats } from "./tool-context.js";

export type Stage = "search" | "write" | "verify";

export interface PipelineInput<T> {
  request: ResearchRequest;
  task: string;
  writerContext: (pages: ResearchPage[]) => BuiltContext;
  schema: ZodType<T>;
  factFields: (value: T) => { facts: string[]; others: string[] };
  /** 核对以前,把写得不标准的来源编号改成标准写法 */
  tidy?: (value: T) => T;
  /** 只有调用方能提供完整 user/target/workflow 隔离键时才启用。 */
  reuse?: EvidenceReusePolicy;
  /** 要多新。不传就由代码看查询问的是不是「现在怎么样」 */
  fresh?: FreshNeed | null;
  /** 上次那一页，先重读它 */
  prefer?: SearchHit;
  /** 写的和原文对不上（盯数字的数、改期的日期）：先问便宜的那次据此换一家重答 */
  mismatched?: (value: T, pages: readonly ResearchPage[]) => boolean;
  /** 要的东西不在这些网页里：再查一轮 */
  lacking?: (value: T, pages: readonly ResearchPage[]) => boolean;
}

export type PipelineResult<T> =
  | { ok: true; value: T; research: Research; sources: Source[]; usage: Usage; /** 够不上「现在」：材料最近的是这一天 */ asOf?: string; /** 引用的材料里最新的那条 */ dated?: DatedSource }
  | {
      ok: false;
      reason: FailReason | "research_failed";
      detail: string;
      research: Research | null;
      usage: Usage;
      /** 搜成了，但没有一页能看的 */
      empty?: true;
    };

export interface ResearchContextAggregate extends ToolContextCompactionStats {
  task: string;
  reused: boolean;
}

export type PipelineDeps = ResearchDeps & {
  /** 研究与成稿可用不同任务路由；不传时沿用研究模型。 */
  writerModel?: ResearchDeps["model"];
  /** 复查时比对网页前后变化用的；不传就和写结论用同一个 */
  recheckModel?: ResearchDeps["model"];
  onProgress?: (progress: { stage: Stage; pagesRead: number }) => void;
  secrets?: readonly string[];
  evidenceStore?: EvidenceStore;
  /** 只报告本次研究的数字聚合，不含 query、网页正文、用户或来源标识。 */
  onResearchContextStats?: (stats: ResearchContextAggregate) => void;
  /** 代码先搜先读、模型一次写出结论，不够才再来一轮。不传就让模型一步步查 */
  lean?: boolean;
  /** 每次查完报一次用了多少；只有数字和走了哪条路 */
  onResearchDone?: (stats: ResearchStats) => void;
  auditTaskId?: string;
};

export function reportResearchDone(deps: Pick<PipelineDeps, "onResearchDone">, stats: ResearchStats): void {
  try {
    deps.onResearchDone?.(stats);
  } catch {
    // 记账失败不影响结果。
  }
}

function clockMs(now: () => Date): number {
  try {
    return now().getTime();
  } catch {
    return 0;
  }
}

function notify(
  deps: PipelineDeps,
  progress: { stage: Stage; pagesRead: number },
): void {
  try {
    deps.onProgress?.(progress);
  } catch {
    // 进度回调失败不中断流水线。
  }
}

function reportResearchContext(
  deps: PipelineDeps,
  task: string,
  research: Research,
): void {
  try {
    deps.onResearchContextStats?.({
      task,
      reused: research.reused,
      ...research.contextStats,
    });
  } catch {
    // 观测回调失败不中断用户任务。
  }
}

export async function runResearchPipeline<T>(
  input: PipelineInput<T>,
  deps: PipelineDeps,
): Promise<PipelineResult<T>> {
  const started = clockMs(deps.now);
  const meter = createResearchMeter();
  const seen: { method: ResearchMethod; rounds: number } = { method: deps.lean === true ? "lean" : "steps", rounds: 1 };
  const metered: PipelineDeps = {
    ...deps,
    meter,
    model: meter.model(deps.model),
    search: meter.search(deps.search),
    ...(deps.writerModel === undefined ? {} : { writerModel: meter.model(deps.writerModel) }),
  };
  const done = (result: PipelineResult<T>): PipelineResult<T> => {
    reportResearchDone(deps, meter.finish({ task: input.task, ...seen, ok: result.ok, pagesRead: result.research?.pages.length ?? 0 }));
    return result;
  };
  try {
    return done(await runPipeline(input, metered, started, meter, seen));
  } catch (error) {
    const detail = error instanceof Error && error.message.length > 0 ? error.message : "流水线失败";
    const usage = emptyUsage();
    emitTrace(deps.trace, deps.now, {
      type: "result",
      task: input.task,
      ok: false,
      reason: "model_error",
      detail: redactedDetail(detail, deps.secrets ?? []),
      durationMs: Math.max(0, clockMs(deps.now) - started),
      usage,
      pagesRead: 0,
    });
    return done({ ok: false, reason: "model_error", detail, research: null, usage });
  }
}

async function runPipeline<T>(
  input: PipelineInput<T>,
  deps: PipelineDeps,
  started: number,
  meter: ResearchMeter,
  seen: { method: ResearchMethod; rounds: number },
): Promise<PipelineResult<T>> {
  const reusable =
    input.reuse === undefined || deps.evidenceStore === undefined
      ? null
      : await loadVerifiedEvidence({
          store: deps.evidenceStore,
          policy: input.reuse,
          query: input.request.query,
          now: deps.now(),
        });
  if (reusable !== null) seen.method = "reused";
  const onPage = (pagesRead: number): void => {
    try {
      deps.onPage?.(pagesRead);
    } catch {
      // 页回调失败不中断研究。
    }
    notify(deps, { stage: "search", pagesRead });
  };
  const finish = (
    result: PipelineResult<T>,
    pagesRead: number,
  ): PipelineResult<T> => {
    emitTrace(deps.trace, deps.now, {
      type: "result",
      task: input.task,
      ok: result.ok,
      reason: result.ok ? null : result.reason,
      detail: result.ok ? null : redactedDetail(result.detail, deps.secrets ?? []),
      durationMs: Math.max(0, clockMs(deps.now) - started),
      usage: result.usage,
      pagesRead,
    });
    return result;
  };

  const keepEvidence = async (pages: readonly ResearchPage[], sources: readonly Source[]): Promise<void> => {
    if (input.reuse === undefined || deps.evidenceStore === undefined) return;
    await saveVerifiedEvidence({
      store: deps.evidenceStore,
      policy: input.reuse,
      query: input.request.query,
      now: deps.now(),
      pages,
      verifiedSourceIds: sources.map((source) => source.id),
    });
  };

  if (reusable === null && deps.lean === true) {
    const lean = await runLean(input, { ...deps, onPage, onProgress: (progress) => notify(deps, progress) }, meter);
    seen.rounds = lean.rounds;
    const { research, usage } = lean;
    if (!lean.ok) return finish({ ok: false, reason: lean.reason, detail: lean.detail, research, usage, ...(lean.research.empty === true ? { empty: true as const } : {}) }, research.pages.length);
    await keepEvidence(research.pages, lean.check.sources);
    return finish({ ok: true, value: lean.value, research, sources: lean.check.sources, usage, ...(lean.asOf === undefined ? {} : { asOf: lean.asOf }), ...(lean.dated === undefined ? {} : { dated: lean.dated }) }, research.pages.length);
  }

  const research: Research =
    reusable === null
      ? await runResearcher(input.request, {
          ...deps,
          onPage,
        })
      : {
          ok: true,
          status: "completed",
          conclusion: "",
          pages: reusable,
          searches: 0,
          usage: emptyUsage(),
          reused: true,
          contextStats: emptyToolContextStats(),
        };
  reportResearchContext(deps, input.task, research);

  if (!research.ok) {
    return finish(
      {
        ok: false,
        reason: "research_failed",
        detail: research.detail ?? research.status,
        research,
        usage: research.usage,
        ...(research.empty === true ? { empty: true as const } : {}),
      },
      research.pages.length,
    );
  }

  notify(deps, { stage: "write", pagesRead: research.pages.length });
  const need = input.fresh === undefined ? freshNeed(input.request.query) : input.fresh;
  // 发布日期只在问现在怎么样时写，别的查询一个字不多
  const context = input.writerContext(need === null ? research.pages.map((page) => ({ ...page, published: undefined })) : research.pages);
  const written = await runWriter(input.task, need === null ? context : { ...context, system: `${context.system}\n${freshRule(need)}` }, input.schema, {
    ...deps,
    model: deps.writerModel ?? deps.model,
  }, (value) => answerProblem(input, value, research.pages));
  const usage = addUsage(research.usage, written.usage);
  if (!written.ok) {
    return finish(
      {
        ok: false,
        reason: written.reason,
        detail: written.detail,
        research,
        usage,
      },
      research.pages.length,
    );
  }

  notify(deps, { stage: "verify", pagesRead: research.pages.length });
  const value = input.tidy?.(written.value) ?? written.value;
  const check = verifySources(input.factFields(value), research.pages);
  emitTrace(deps.trace, deps.now, {
    type: "source_check",
    task: input.task,
    ok: check.ok,
    unknownIds: check.unknownIds,
    unsourced: check.unsourced,
  });
  if (!check.ok) {
    return finish(
      {
        ok: false,
        reason: "source_mismatch",
        detail: `unknownIds: ${check.unknownIds.join(", ")}; unsourced: ${check.unsourced.join(", ")}`,
        research,
        usage,
      },
      research.pages.length,
    );
  }

  await keepEvidence(research.pages, check.sources);

  return finish(
    {
      ok: true,
      value,
      research,
      sources: check.sources,
      usage,
    },
    research.pages.length,
  );
}
