import { createTimeLimit, timedBy } from "../agent/time-limit.js";
import type { ModelClient, ModelResponse, RouteChoice, RouteKind, RouteStep, SwitchReason } from "../agent/types.js";
import { isCallNotSent } from "../billing/call-boundary.js";
import { ModelUnavailableError, isModelBusy, isModelDown, isModelOverloaded } from "./busy.js";
import { guardMain, pauseReason, type Lane, type Turn } from "./lane.js";
import { latencyOf } from "./latency.js";
import { ModelHttpError, ModelResponseError } from "./openai-compatible.js";

/** 每一类调用先问谁、不行换谁。一次请求里最多换一次。 */

export const MODEL_TASKS = ["structured_parse", "complex_reasoning", "research", "final_writing"] as const;
export type ModelTask = (typeof MODEL_TASKS)[number];

/** 任务归哪个开关管。让模型一步步查的那条旧路（research）带着工具来回问，中途不能换模型，不分流 */
const KIND_OF: Record<ModelTask, RouteKind | null> = {
  complex_reasoning: "chat",
  final_writing: "research",
  structured_parse: "recheck",
  research: null,
};

/** 先问备用模型时最多等它这么久。评测里它不思考时 P90 是 1.3 秒，开了思考会慢 */
export const CANDIDATE_MS = 20_000;
/** 先问主模型、又有备用的可换时，最多等主模型这么久；排队不算。评测里 P90 是 8.7 秒 */
export const ORIGINAL_MS = 25_000;

export type Routes = Readonly<Record<RouteKind, RouteChoice>>;

export interface ModelAttemptAudit {
  task: ModelTask;
  provider: RouteChoice;
  status: "success" | "error";
  usage?: ModelResponse["usage"];
  /** 写到输出上限、没写完 */
  truncated?: true;
  /** 从发出到收完；没有发出去时没有 */
  latencyMs?: number;
  errorKind?: "transient" | "auth" | "permission" | "quota" | "invalid_response" | "other";
  /** 没有备用模型时没有 */
  route?: RouteStep;
}

export interface ModelRouter {
  forTask(task: ModelTask): ModelClient;
}

export interface ModelRouterConfig {
  original: ModelClient;
  /** 主模型的停用开关；不传就不停 */
  originalLane?: Lane;
  candidate?: { client: ModelClient; lane: Lane };
  /** 没有备用模型时不看 */
  routes?: Routes;
  onAttempt?: (attempt: ModelAttemptAudit) => void;
  candidateMs?: number;
  originalMs?: number;
}

type Request = Parameters<ModelClient["complete"]>[0];
type Answers = NonNullable<ModelResponse["answers"]>;
type Tried = { response: ModelResponse } | { reason: SwitchReason; answers: Answers };

export function attemptErrorKind(error: unknown): NonNullable<ModelAttemptAudit["errorKind"]> {
  if (error instanceof ModelResponseError || error instanceof SyntaxError) return "invalid_response";
  if (error instanceof Error && error.name === "TimeoutError") return "transient";
  if (!(error instanceof ModelHttpError)) return "other";
  if (error.status === 401) return "auth";
  if (error.status === 403) return "permission";
  if (error.status === 402 || error.status === 429) return "quota";
  if ([0, 408, 500, 502, 503, 504].includes(error.status)) return "transient";
  return "other";
}

function reasonOf(error: unknown): SwitchReason {
  if (error instanceof ModelResponseError) return "format";
  if (error instanceof ModelUnavailableError) return error.kind === "down" ? "paused" : "rate_limited";
  if (!(error instanceof ModelHttpError)) return "timeout";
  if (error.status === 0) return "offline";
  return isModelBusy(error) ? "rate_limited" : "error";
}

function audited(client: ModelClient, task: ModelTask, provider: RouteChoice, onAttempt: ModelRouterConfig["onAttempt"]): ModelClient {
  return {
    async complete(request) {
      const base = { task, provider, ...(request.route === undefined ? {} : { route: request.route }) };
      try {
        const response = await client.complete(request);
        onAttempt?.({ ...base, status: "success", usage: response.usage, latencyMs: latencyOf(response), ...(response.truncated === true ? { truncated: true } : {}) });
        return response;
      } catch (error) {
        onAttempt?.({ ...base, status: "error", errorKind: attemptErrorKind(error), latencyMs: latencyOf(error) });
        throw error;
      }
    },
  };
}

export function createModelRouter(config: ModelRouterConfig): ModelRouter {
  function forTask(task: ModelTask): ModelClient {
    const plain = audited(config.original, task, "original", config.onAttempt);
    const main = config.originalLane === undefined ? plain : guardMain(plain, config.originalLane);
    const kind = KIND_OF[task];
    if (config.candidate === undefined || kind === null) return main;
    const { lane } = config.candidate;
    const cheap = audited(config.candidate.client, task, "candidate", config.onAttempt);
    const first = config.routes?.[kind] ?? "original";

    /** ms 到了就当它没答；调用方自己停下的不算它坏 */
    async function askCheap(request: Request, turn: Turn, ms: number | null): Promise<Tried> {
      const limit = ms === null ? null : createTimeLimit(ms, (abort) => abort(new DOMException("备用模型等得太久", "TimeoutError")));
      try {
        const signal = limit === null ? request.signal : AbortSignal.any([request.signal, limit.signal]);
        const ask = (): Promise<ModelResponse> => cheap.complete({ ...request, signal });
        const response = await (limit === null ? ask() : timedBy(limit, ask));
        // 答得不好不算它坏：停用只看连不连得上
        lane.leave(turn, "ok");
        const problem = request.check?.(response) ?? null;
        const answers = [{ provider: "candidate", usage: response.usage }];
        return problem === null ? { response: { ...response, answers } } : { reason: problem, answers };
      } catch (error) {
        const late = !request.signal.aborted && limit?.signal.aborted === true;
        // 额度不够、数据库连不上是自己这边的事，换一家也一样
        const failed = !request.signal.aborted && (late || error instanceof ModelHttpError || error instanceof ModelResponseError || (isModelDown(error) && !(error instanceof ModelUnavailableError)));
        const sent = !(late && isCallNotSent(error));
        lane.leave(turn, !failed || !sent || error instanceof ModelResponseError ? "unknown" : isModelOverloaded(error) ? "overloaded" : "bad", pauseReason(error));
        if (!failed) throw error;
        return { reason: late ? "timeout" : reasonOf(error), answers: [] };
      } finally {
        limit?.clear();
      }
    }

    async function cheapFirst(request: Request): Promise<ModelResponse> {
      const route: RouteStep = { kind: kind as RouteKind, first: "candidate" };
      const turn = lane.enter();
      if (turn === null) return main.complete({ ...request, route });
      const tried = await askCheap({ ...request, route }, turn, config.candidateMs ?? CANDIDATE_MS);
      if ("response" in tried) return tried.response;
      const response = await main.complete({ ...request, route: { ...route, switched: { from: "candidate", reason: tried.reason } } });
      return { ...response, answers: [...tried.answers, { provider: "original", usage: response.usage }] };
    }

    async function mainFirst(request: Request): Promise<ModelResponse> {
      const route: RouteStep = { kind: kind as RouteKind, first: "original" };
      // 备用的正停着，没有可换的，就让主模型慢慢答
      if (lane.paused()) return main.complete({ ...request, route });
      const limit = createTimeLimit(config.originalMs ?? ORIGINAL_MS, (abort) => abort(new DOMException("主模型等得太久", "TimeoutError")));
      try {
        return await timedBy(limit, () => main.complete({ ...request, route, signal: AbortSignal.any([request.signal, limit.signal]) }));
      } catch (error) {
        const late = limit.signal.aborted;
        if (request.signal.aborted || !(late || isModelBusy(error) || isModelDown(error))) throw error;
        const turn = lane.enter();
        if (turn === null) throw error;
        const tried = await askCheap({ ...request, route: { ...route, switched: { from: "original", reason: late ? "timeout" : reasonOf(error) } } }, turn, null);
        // 两边都不行：照主模型的原因说
        if (!("response" in tried)) throw error;
        return tried.response;
      } finally {
        limit.clear();
      }
    }

    return {
      complete(request) {
        if (first === "original") return mainFirst(request);
        // 带着上一份不合格的回答再问：那一份是主模型写的，接着问它
        if (request.repair === true) return main.complete({ ...request, route: { kind, first } });
        return cheapFirst(request);
      },
    };
  }
  return { forTask };
}
