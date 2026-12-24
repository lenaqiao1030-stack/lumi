import { z } from "zod";
import type { ModelClient } from "../agent/index.js";
import { createTimeLimit, timedBy } from "../agent/time-limit.js";
import type { ModelMoneyRate } from "../billing/cost.js";
import { isCallNotSent, isCallRejected, markCallNotSent } from "../billing/call-boundary.js";
import { ModelHttpError, attemptErrorKind, latencyOf, truncatedOf, type ModelAttemptAudit } from "../model/index.js";
import { ModelUnavailableError, isModelDown, isModelOverloaded } from "../model/busy.js";
import { BudgetError } from "./budget.js";

/** 用户说一句、在那里等的这一次，先用快的模型；用不了就在同一句里换回主模型。 */

const FAILS_TO_PAUSE = 2;
const PAUSE_MS = 10 * 60 * 1000;
/** 对方说自己太忙：很快会好，一次就停，只停这么久 */
const OVERLOAD_PAUSE_MS = 60_000;
/** 主模型也连续用不了：停这么久，期间不再发请求 */
export const MAIN_PAUSE_MS = 60_000;
/** 去试还是不行，就停得更久：1、2、4 分钟，最长 5 分钟；试成一次就回到 1 分钟 */
export const MAIN_PAUSE_MAX_MS = 5 * 60_000;
/** 去试的那个这么久还没回，就放下一个去试；前一个不杀 */
const PROBE_MS = 20_000;
/** 快的最多等这么久，排队不算；一句话总共 90 秒，剩下的留给主模型 */
const FAST_MS = 30_000;

const PRICES = {
  LUMI_CHAT_INPUT_MICROS_PER_MILLION: "inputMicrosPerMillion",
  LUMI_CHAT_OUTPUT_MICROS_PER_MILLION: "outputMicrosPerMillion",
  LUMI_CHAT_CACHED_INPUT_MICROS_PER_MILLION: "cachedInputMicrosPerMillion",
  LUMI_CHAT_CACHE_WRITE_MICROS_PER_MILLION: "cacheWriteMicrosPerMillion",
} as const;
const priceSchema = z.string().trim().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive());

/** 读对话单独用的模型和单价。没填是 null；填得不对就返回不对的变量名，只是不开快的 */
export function parseChatModel(
  env: Record<string, string | undefined>,
  cacheTtl: ModelMoneyRate["cacheTtl"],
): { rate: ModelMoneyRate | null; invalid: string[] } {
  const modelId = env.LUMI_CHAT_MODEL?.trim() ?? "";
  const names = Object.keys(PRICES) as (keyof typeof PRICES)[];
  if (modelId === "" && names.every((name) => (env[name]?.trim() ?? "") === "")) return { rate: null, invalid: [] };
  const rate: ModelMoneyRate = { modelId, cacheTtl, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0, cachedInputMicrosPerMillion: 0, cacheWriteMicrosPerMillion: 0 };
  const invalid: string[] = modelId === "" ? ["LUMI_CHAT_MODEL"] : [];
  for (const name of names) {
    const price = priceSchema.safeParse(env[name]);
    if (price.success) rate[PRICES[name]] = price.data;
    else invalid.push(name);
  }
  return invalid.length === 0 ? { rate, invalid } : { rate: null, invalid };
}

/** probe 是第几次去试；null 是平常发的 */
export interface Turn {
  readonly probe: number | null;
}

/** 全站共用：一个模型连续用不了就先停一阵，到点只放一个去试，20 秒没回再放下一个 */
export interface FastLane {
  /** 返回 null 就是停着，不要发 */
  enter(): Turn | null;
  /** 现在发会被拦下；到点、还没人去试时是 false */
  paused(): boolean;
  /** 停过、还没试成：这时发出去的多半不成 */
  shaky(): boolean;
  leave(turn: Turn, result: "ok" | "bad" | "overloaded" | "unknown", why?: string): void;
}

export function createFastLane(options: { now: () => Date; log: (text: string) => void; pauseMs?: number; maxPauseMs?: number; event?: string }): FastLane {
  const pauseMs = options.pauseMs ?? PAUSE_MS;
  let fails = 0;
  let pausedUntil: number | null = null;
  /** 连着几次去试都不行 */
  let probesFailed = 0;
  let probes = 0;
  /** 正在试的最新一个，和它什么时候开始的 */
  let probing: { id: number; since: number } | null = null;
  const paused = (): boolean => {
    if (pausedUntil === null) return false;
    const at = options.now().getTime();
    return at < pausedUntil || (probing !== null && at - probing.since < PROBE_MS);
  };
  return {
    paused,
    shaky: () => pausedUntil !== null,
    enter() {
      if (pausedUntil === null) return { probe: null };
      if (paused()) return null;
      probes += 1;
      probing = { id: probes, since: options.now().getTime() };
      return { probe: probes };
    },
    leave(turn, result, why = "other") {
      if (result === "ok") {
        // 哪一个成了都算好了，包括等了很久才回的
        fails = 0;
        probesFailed = 0;
        pausedUntil = null;
        probing = null;
        return;
      }
      const latest = turn.probe !== null && turn.probe === probing?.id;
      if (latest) probing = null;
      // 停下之前发出去、停下之后才失败的，和已经换了下一个去试的，不再往后延
      if (result === "unknown" || (turn.probe === null ? pausedUntil !== null : !latest)) return;
      fails += 1;
      if (result === "bad" && turn.probe === null && fails < FAILS_TO_PAUSE) return;
      if (turn.probe !== null) probesFailed += 1;
      const longer = Math.max(pauseMs, Math.min(pauseMs * 2 ** probesFailed, options.maxPauseMs ?? pauseMs));
      const ms = result === "overloaded" ? Math.min(pauseMs, OVERLOAD_PAUSE_MS) : longer;
      pausedUntil = options.now().getTime() + ms;
      options.log(JSON.stringify({ event: options.event ?? "chat_model_paused", minutes: ms / 60_000, reason: why }));
    },
  };
}

function reasonOf(error: unknown): string {
  if (!(error instanceof ModelHttpError)) return "timeout";
  if (error.status === 0) return "offline";
  const type = error.errorType !== undefined && /^[a-z0-9_]{1,60}$/i.test(error.errorType) ? ` ${error.errorType}` : "";
  return `${String(error.status)}${type}`;
}

/** 主模型停着时一个请求也不发，直接说暂时连不上。占钱之前就拦下，所以不记账 */
export function guardMain(model: ModelClient, lane: FastLane): ModelClient {
  return {
    ...model,
    async complete(request) {
      const turn = lane.enter();
      if (turn === null) throw markCallNotSent(new ModelUnavailableError("down", "主模型刚刚连续用不了，先停一下"));
      try {
        const response = await model.complete(request);
        lane.leave(turn, "ok");
        return response;
      } catch (error) {
        lane.leave(turn, mainFailed(error) ? "bad" : "unknown", reasonOf(error));
        throw error;
      }
    },
  };
}

/** 对方出错、断线、超时。密钥不对和欠费等一会儿不会好；用户自己停下的不算 */
function mainFailed(error: unknown): boolean {
  if (error instanceof ModelHttpError) return error.status === 0 || error.status === 408 || error.status >= 500;
  return error instanceof Error && error.name === "TimeoutError" && (!isCallNotSent(error) || isCallRejected(error));
}

export function createFastChat(options: {
  fast: ModelClient;
  main: ModelClient;
  lane: FastLane;
  onAttempt: (attempt: ModelAttemptAudit) => void;
  fastMs?: number;
}): ModelClient {
  const { fast, main, lane, onAttempt } = options;
  return {
    async complete(request) {
      const turn = lane.enter();
      if (turn === null) return main.complete(request);
      const limit = createTimeLimit(options.fastMs ?? FAST_MS, (abort) => abort(new DOMException("快的模型等得太久", "TimeoutError")));
      try {
        const response = await timedBy(limit, () => fast.complete({ ...request, signal: AbortSignal.any([request.signal, limit.signal]) }));
        lane.leave(turn, "ok");
        onAttempt({ task: "complex_reasoning", provider: "chat", status: "success", usage: response.usage, latencyMs: latencyOf(response), ...truncatedOf(response) });
        return response;
      } catch (error) {
        const stopped = request.signal.aborted;
        const late = !stopped && limit.signal.aborted;
        // 对方明确回了错误都算它用不了，400 也是：可能只是高速版不认某个参数。自己这边拦下的不算
        const bad = !stopped && !(error instanceof ModelUnavailableError) && (late || error instanceof ModelHttpError || isModelDown(error));
        // 钱不够占快的：没有发出去，也不是快的坏了
        const short = error instanceof BudgetError && error.reason === "cost";
        lane.leave(turn, !bad ? "unknown" : isModelOverloaded(error) ? "overloaded" : "bad", reasonOf(error));
        if (!(error instanceof BudgetError)) {
          onAttempt({ task: "complex_reasoning", provider: "chat", status: "error", errorKind: late ? "transient" : attemptErrorKind(error), latencyMs: latencyOf(error) });
        }
        if (stopped || !(bad || short)) throw error;
      } finally {
        limit.clear();
      }
      return main.complete(request);
    },
  };
}
