import type { ModelClient } from "../agent/index.js";
import type { SearchProvider } from "../tools/index.js";

/** 额度不够时为什么停：trial 是这份试用用完了，today 是只有今天的用完了 */
export type QuotaStop = "trial" | "today";

/** 真实版传入。判断「是不是额度拦的」只看错误类型，不看错误文字 */
export interface QuotaGate {
  /** 剩下的够不够做完一次；够就返回 null */
  before(): Promise<QuotaStop | null>;
  /** 这个错是不是额度拦下的 */
  blocked(error: unknown): boolean;
  /** 做到一半被拦下，是哪一种 */
  why(error: unknown): Promise<QuotaStop>;
}

export interface QuotaBlocked {
  ok: false;
  error: string;
  tokens: number;
  blocked: QuotaStop;
}

const BLOCKED_TEXT = "额度不够，没有做";

/**
 * 先看额度，不够就不开始；做到一半被拦下，后面的调用不再发出去。
 * 做的过程会把错误变成文字，所以在模型和搜索这一层记住原来的错误。
 */
export async function withQuota<R extends { ok: boolean; tokens: number }>(
  gate: QuotaGate | undefined,
  clients: { model: ModelClient; writerModel: ModelClient; search: SearchProvider },
  run: (clients: { model: ModelClient; writerModel: ModelClient; search: SearchProvider }) => Promise<R>,
): Promise<R | QuotaBlocked> {
  if (gate === undefined) return run(clients);
  const early = await gate.before();
  if (early !== null) return { ok: false, error: BLOCKED_TEXT, tokens: 0, blocked: early };

  let hit: { error: unknown } | null = null;
  async function guard<T>(call: () => Promise<T>): Promise<T> {
    if (hit !== null) throw hit.error;
    try {
      return await call();
    } catch (error) {
      if (gate?.blocked(error) === true) hit = { error };
      throw error;
    }
  }
  const watchModel = (model: ModelClient): ModelClient => ({
    ...(model.requestBytes === undefined ? {} : { requestBytes: model.requestBytes.bind(model) }),
    complete: (request) => guard(() => model.complete(request)),
  });
  const stop = async (tokens: number): Promise<QuotaBlocked | null> =>
    hit === null ? null : { ok: false, error: BLOCKED_TEXT, tokens, blocked: await gate.why((hit as { error: unknown }).error) };

  let result: R;
  try {
    result = await run({
      model: watchModel(clients.model),
      writerModel: watchModel(clients.writerModel),
      search: { search: (query, options) => guard(() => clients.search.search(query, options)) },
    });
  } catch (error) {
    const blocked = await stop(0);
    if (blocked === null) throw error;
    return blocked;
  }
  return result.ok ? result : ((await stop(result.tokens)) ?? result);
}
