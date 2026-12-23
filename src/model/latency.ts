import type { ModelClient } from "../agent/types.js";

/** 一次模型请求从发出到收完用了多久。记在返回的结果或抛出的错误上，日志再取出来；不含预留和结算的时间 */
const LATENCY = new WeakMap<object, number>();

export function measureLatency(client: ModelClient, clock: () => number = () => performance.now()): ModelClient {
  return {
    ...client,
    async complete(request) {
      const started = clock();
      const note = (value: unknown): void => {
        if (typeof value === "object" && value !== null) LATENCY.set(value, Math.round(clock() - started));
      };
      try {
        const response = await client.complete(request);
        note(response);
        return response;
      } catch (error) {
        note(error);
        throw error;
      }
    },
  };
}

/** 没有发出去就没有用时 */
export function latencyOf(value: unknown): number | undefined {
  return typeof value === "object" && value !== null ? LATENCY.get(value) : undefined;
}
