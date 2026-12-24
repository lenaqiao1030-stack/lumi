import type { ModelClient } from "../agent/types.js";
import { isCallNotSent, isCallRejected, markCallNotSent } from "../billing/call-boundary.js";
import { ModelUnavailableError } from "./busy.js";
import { ModelHttpError } from "./openai-compatible.js";

/** 一个模型连着用不了就先停一阵，到点只放一个去试。主模型和备用模型各有一份，全站共用。 */

const FAILS_TO_PAUSE = 2;
/** 备用模型停这么久 */
const PAUSE_MS = 10 * 60 * 1000;
/** 对方说自己太忙：很快会好，一次就停，只停这么久 */
const OVERLOAD_PAUSE_MS = 60_000;
/** 主模型连续用不了：停这么久，期间不再发请求 */
export const MAIN_PAUSE_MS = 60_000;
/** 去试还是不行，就停得更久：1、2、4 分钟，最长 5 分钟；试成一次就回到 1 分钟 */
export const MAIN_PAUSE_MAX_MS = 5 * 60_000;
/** 去试的那个这么久还没回，就放下一个去试；前一个不杀 */
const PROBE_MS = 20_000;

/** probe 是第几次去试；null 是平常发的 */
export interface Turn {
  readonly probe: number | null;
}

/** 全站共用：一个模型连续用不了就先停一阵，到点只放一个去试，20 秒没回再放下一个 */
export interface Lane {
  /** 返回 null 就是停着，不要发 */
  enter(): Turn | null;
  /** 现在发会被拦下；到点、还没人去试时是 false */
  paused(): boolean;
  /** 停过、还没试成：这时发出去的多半不成 */
  shaky(): boolean;
  leave(turn: Turn, result: "ok" | "bad" | "overloaded" | "unknown", why?: string): void;
}

export function createLane(options: { now: () => Date; log: (text: string) => void; pauseMs?: number; maxPauseMs?: number; event: string }): Lane {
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
      options.log(JSON.stringify({ event: options.event, minutes: ms / 60_000, reason: why }));
    },
  };
}

export function pauseReason(error: unknown): string {
  if (!(error instanceof ModelHttpError)) return "timeout";
  if (error.status === 0) return "offline";
  const type = error.errorType !== undefined && /^[a-z0-9_]{1,60}$/i.test(error.errorType) ? ` ${error.errorType}` : "";
  return `${String(error.status)}${type}`;
}

/** 主模型停着时一个请求也不发，直接说暂时连不上。占钱之前就拦下，所以不记账 */
export function guardMain(model: ModelClient, lane: Lane): ModelClient {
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
        lane.leave(turn, mainFailed(error) ? "bad" : "unknown", pauseReason(error));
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
