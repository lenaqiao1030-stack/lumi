import type { ModelClient } from "../agent/index.js";
import type { SearchProvider } from "../tools/index.js";

/** 为什么停：trial 是这份试用用完了，today 是只有今天的用完了，failures 是今天对方坏的次数太多 */
export type QuotaStop = "trial" | "today" | "failures";

/** 接下来打算花的：几次模型请求、几次搜索 */
export interface SpendPlan {
  calls: readonly { requestBytes: number; outputTokens: number }[];
  searches: number;
}

/** 真实版传入。判断「是不是额度拦的」只看错误类型，不看错误文字 */
export interface QuotaGate {
  /** 剩下的够不够做完一次；够就返回 null */
  before(): Promise<QuotaStop | null>;
  /** 这个错是不是额度拦下的 */
  blocked(error: unknown): boolean;
  /** 做到一半被拦下，是哪一种 */
  why(error: unknown): Promise<QuotaStop>;
  /** 剩下的钱够不够这些都做完；查的过程中靠它给写结论留够钱 */
  spare?(plan: SpendPlan): Promise<boolean>;
  /** 这个错是不是全站停用拦下的 */
  closed?(error: unknown): boolean;
  /** 这个错是不是因为这份邀请停用或到期了；不是用完，恢复以后接着做 */
  ended?(error: unknown): boolean;
  /** 现在的额度够不够重新开始；只看一眼，不等 */
  enough?(): Promise<boolean>;
}

export interface QuotaBlocked {
  ok: false;
  error: string;
  tokens: number;
  blocked: QuotaStop;
}

/** 做到一半，这份邀请停用或到期了 */
export interface QuotaEnded {
  ok: false;
  error: string;
  tokens: number;
  ended: true;
}

const BLOCKED_TEXT = "额度不够，没有做";
const ENDED_TEXT = "这份试用停用或到期了，没有做完";

export interface QuotaClients {
  model: ModelClient;
  writerModel: ModelClient;
  recheckModel?: ModelClient;
  search: SearchProvider;
}

/**
 * 先看额度，不够就不开始；做到一半被拦下，后面的调用不再发出去。
 * 做的过程会把错误变成文字，所以在模型和搜索这一层记住原来的错误。
 */
export async function withQuota<R extends { ok: boolean; tokens: number }>(
  gate: QuotaGate | undefined,
  clients: QuotaClients,
  run: (clients: QuotaClients) => Promise<R>,
): Promise<R | QuotaBlocked | QuotaEnded> {
  if (gate === undefined) return run(clients);
  const early = await gate.before();
  if (early !== null) return { ok: false, error: BLOCKED_TEXT, tokens: 0, blocked: early };

  let hit: { error: unknown } | null = null;
  // 查的时候被拦下，写结论还可以再试：写要的钱可能更少
  async function guard<T>(call: () => Promise<T>, writing = false): Promise<T> {
    if (hit !== null && !writing) throw hit.error;
    try {
      return await call();
    } catch (error) {
      if (gate?.blocked(error) === true || gate?.ended?.(error) === true) hit = { error };
      throw error;
    }
  }
  const watchModel = (model: ModelClient, writing: boolean): ModelClient => ({
    ...(model.requestBytes === undefined ? {} : { requestBytes: model.requestBytes.bind(model) }),
    complete: (request) => guard(() => model.complete(request), writing),
  });
  const stop = async (tokens: number): Promise<QuotaBlocked | QuotaEnded | null> => {
    if (hit === null) return null;
    const { error } = hit as { error: unknown };
    if (gate.ended?.(error) === true) return { ok: false, error: ENDED_TEXT, tokens, ended: true };
    return { ok: false, error: BLOCKED_TEXT, tokens, blocked: await gate.why(error) };
  };

  let result: R;
  try {
    result = await run({
      model: watchModel(clients.model, false),
      writerModel: watchModel(clients.writerModel, true),
      ...(clients.recheckModel === undefined ? {} : { recheckModel: watchModel(clients.recheckModel, true) }),
      search: { search: (query, options) => guard(() => clients.search.search(query, options)) },
    });
  } catch (error) {
    const blocked = await stop(0);
    if (blocked === null) throw error;
    return blocked;
  }
  return result.ok ? result : ((await stop(result.tokens)) ?? result);
}
