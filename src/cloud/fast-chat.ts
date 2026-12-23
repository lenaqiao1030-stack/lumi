import { z } from "zod";
import type { ModelClient } from "../agent/index.js";
import type { ModelMoneyRate } from "../billing/cost.js";
import { ModelHttpError, attemptErrorKind, latencyOf, type ModelAttemptAudit } from "../model/index.js";
import { isModelBusy, isModelDown } from "../model/busy.js";
import { BudgetError } from "./budget.js";

/** 用户说一句、在那里等的这一次，先用快的模型；用不了就在同一句里换回主模型。 */

const FAILS_TO_PAUSE = 2;
const PAUSE_MS = 10 * 60 * 1000;
/** 快的最多等这么久；一句话总共 90 秒，剩下的留给主模型 */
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

type Turn = "normal" | "probe";

/** 全站共用：快的连续用不了就先停一阵，到点只放一句去试 */
export interface FastLane {
  /** 返回 null 就直接用主模型 */
  enter(): Turn | null;
  leave(turn: Turn, result: "ok" | "bad" | "unknown", why?: string): void;
}

export function createFastLane(options: { now: () => Date; log: (text: string) => void }): FastLane {
  let fails = 0;
  let pausedUntil: number | null = null;
  let probing = false;
  return {
    enter() {
      if (pausedUntil === null) return "normal";
      if (probing || options.now().getTime() < pausedUntil) return null;
      probing = true;
      return "probe";
    },
    leave(turn, result, why = "other") {
      if (turn === "probe") probing = false;
      if (result === "ok") {
        fails = 0;
        pausedUntil = null;
      }
      // 停下之前发出去、停下之后才失败的，不再往后延
      if (result !== "bad" || (turn === "normal" && pausedUntil !== null)) return;
      fails += 1;
      if (turn === "normal" && fails < FAILS_TO_PAUSE) return;
      pausedUntil = options.now().getTime() + PAUSE_MS;
      options.log(JSON.stringify({ event: "chat_model_paused", minutes: PAUSE_MS / 60_000, reason: why }));
    },
  };
}

function reasonOf(error: unknown): string {
  if (!(error instanceof ModelHttpError)) return "timeout";
  if (error.status === 0) return "offline";
  const type = error.errorType !== undefined && /^[a-z0-9_]{1,60}$/i.test(error.errorType) ? ` ${error.errorType}` : "";
  return `${String(error.status)}${type}`;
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
      const limit = new AbortController();
      const timer = setTimeout(() => limit.abort(new DOMException("快的模型等得太久", "TimeoutError")), options.fastMs ?? FAST_MS);
      try {
        const response = await fast.complete({ ...request, signal: AbortSignal.any([request.signal, limit.signal]) });
        lane.leave(turn, "ok");
        onAttempt({ task: "complex_reasoning", provider: "chat", status: "success", usage: response.usage, latencyMs: latencyOf(response) });
        return response;
      } catch (error) {
        const stopped = request.signal.aborted;
        const late = !stopped && limit.signal.aborted;
        const bad = !stopped && (late || isModelBusy(error) || isModelDown(error));
        // 钱不够占快的：没有发出去，也不是快的坏了
        const short = error instanceof BudgetError && error.reason === "cost";
        lane.leave(turn, bad ? "bad" : "unknown", reasonOf(error));
        if (!(error instanceof BudgetError)) {
          onAttempt({ task: "complex_reasoning", provider: "chat", status: "error", errorKind: late ? "transient" : attemptErrorKind(error), latencyMs: latencyOf(error) });
        }
        if (stopped || !(bad || short)) throw error;
      } finally {
        clearTimeout(timer);
      }
      return main.complete(request);
    },
  };
}
