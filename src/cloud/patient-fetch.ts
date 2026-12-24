import { z } from "zod";
import { markCallRejected } from "../billing/call-boundary.js";
import { PROVIDER_NO_QUOTA } from "../model/busy.js";

/** 对方忙的时候等一下再试。在一次调用里面重试，所以只占一次预留。 */

const WAITS_MS = [1_500, 4_000] as const;
const MAX_WAIT_MS = 8_000;
const JITTER_MS = 500;
/** 类型要写进日志，只收短代号 */
const errorBody = z.object({ error: z.object({ type: z.string().regex(/^[a-z0-9_]{1,60}$/i) }) });

export interface PatientFetchOptions {
  fetchImpl: typeof fetch;
  log: (text: string) => void;
  random?: () => number;
}

function errorTypeOf(raw: string): string | null {
  try {
    return errorBody.parse(JSON.parse(raw)).error.type;
  } catch {
    return null;
  }
}

/** 对方说了等多久就听它的：Retry-After 是秒数或日期，X-RateLimit-Reset 是秒数或时间戳 */
function askedWaitMs(headers: Headers): number | null {
  const text = headers.get("retry-after") ?? headers.get("x-ratelimit-reset");
  if (text === null || text.trim() === "") return null;
  const value = Number(text);
  const ms = Number.isNaN(value) ? Date.parse(text) - Date.now()
    : value > 1e12 ? value - Date.now()
    : value > 1e9 ? value * 1_000 - Date.now()
    : value * 1_000;
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
}

/** 等的时候被取消或到了时限：上一次已经被拒绝，这一次还没发，所以不花钱 */
export function waitUnlessStopped(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    // 每次新建一个错误：signal.reason 是大家共用的，标在它上面会让别的调用也不记账
    const stop = (): void => {
      clearTimeout(timer);
      const name = signal?.reason instanceof Error ? signal.reason.name : "AbortError";
      reject(markCallRejected(new DOMException("等的时候停止", name)));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal?.aborted === true) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}

export function createPatientFetch(options: PatientFetchOptions): typeof fetch {
  const random = options.random ?? Math.random;
  return async (input, init) => {
    for (let count = 0; ; count += 1) {
      const response = await options.fetchImpl(input, init);
      if (response.status !== 429 && response.status !== 503) return response;
      const raw = await response.text().catch(() => "");
      const type = errorTypeOf(raw);
      const planned = WAITS_MS[count];
      if (planned === undefined || type === PROVIDER_NO_QUOTA) {
        options.log(JSON.stringify({ event: "provider_rejected", status: response.status, type }));
        return new Response(raw, { status: response.status, headers: response.headers });
      }
      await waitUnlessStopped(Math.min(MAX_WAIT_MS, (askedWaitMs(response.headers) ?? planned) + random() * JITTER_MS), init?.signal);
    }
  };
}
