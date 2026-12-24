import { createStopwatch, timedBy } from "../agent/time-limit.js";
import type { ModelClient } from "../agent/types.js";

/** 一次模型请求从发出到收完用了多久。记在返回的结果或抛出的错误上，日志再取出来；不含预留、结算和排队的时间 */
const LATENCY = new WeakMap<object, number>();

export function measureLatency(client: ModelClient, clock: () => number = () => performance.now()): ModelClient {
  return {
    ...client,
    async complete(request) {
      const started = clock();
      const queued = createStopwatch();
      const note = (value: unknown): void => {
        if (typeof value === "object" && value !== null) LATENCY.set(value, Math.max(0, Math.round(clock() - started - queued.heldMs())));
      };
      try {
        const response = await timedBy(queued, () => client.complete(request));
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
