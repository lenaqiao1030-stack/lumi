import type { ModelClient, ModelUsage } from "../../agent/index.js";
import { createStopwatch, timedBy } from "../../agent/time-limit.js";
import type { SearchProvider } from "../../tools/index.js";

/** 一次查资料花了多少：只记数字和走了哪条路，不含查询、网页内容和网址。 */

/** lean 代码先查、模型写一次；steps 模型一步步查；reused 用刚查过的网页；compare 和上次的网页比对 */
export type ResearchMethod = "lean" | "steps" | "reused" | "compare";

export interface ResearchStats {
  task: string;
  method: ResearchMethod;
  ok: boolean;
  /** 做到第几轮；只有 lean 会有第 2 轮 */
  rounds: number;
  searches: number;
  searchesFailed: number;
  pagesTried: number;
  pagesRead: number;
  modelCalls: number;
  modelFailed: number;
  /** 每段从开始到结束的毫秒；几个网页同时下载只算一遍。search 和 model 里包含排队 */
  ms: { total: number; search: number; read: number; pick: number; model: number; queued: number };
  /** 每份回答用了多少字，连同不合格、换一家重答的那份；没写 provider 就是原模型 */
  usages: (ModelUsage & { provider?: string })[];
}

export interface ResearchMeter {
  model(client: ModelClient): ModelClient;
  search(provider: SearchProvider): SearchProvider;
  /** 打开一个网页 */
  read<T>(run: () => Promise<T>): Promise<T>;
  /** 拆网页、挑段落 */
  pick<T>(run: () => T): T;
  finish(result: { task: string; method: ResearchMethod; ok: boolean; rounds?: number; pagesRead: number }): ResearchStats;
}

/** 同时进行的只算一遍 */
function createSpan(): { run<T>(work: () => Promise<T>): Promise<T>; ms(): number } {
  let active = 0;
  let since = 0;
  let total = 0;
  return {
    async run(work) {
      if (active === 0) since = performance.now();
      active += 1;
      try {
        return await work();
      } finally {
        active -= 1;
        if (active === 0) total += performance.now() - since;
      }
    },
    ms: () => total + (active > 0 ? performance.now() - since : 0),
  };
}

export function createResearchMeter(): ResearchMeter {
  const started = performance.now();
  const spans = { search: createSpan(), read: createSpan(), model: createSpan() };
  const usages: ResearchStats["usages"] = [];
  let pickMs = 0;
  let queuedMs = 0;
  let searches = 0;
  let searchesFailed = 0;
  let pagesTried = 0;
  let modelCalls = 0;
  let modelFailed = 0;

  /** 排队时表会停：停了多久就是排了多久 */
  async function queued<T>(work: () => Promise<T>): Promise<T> {
    const watch = createStopwatch();
    try {
      return await timedBy(watch, work);
    } finally {
      queuedMs += watch.heldMs();
    }
  }

  return {
    model: (client) => ({
      ...(client.requestBytes === undefined ? {} : { requestBytes: client.requestBytes.bind(client) }),
      async complete(request) {
        modelCalls += 1;
        try {
          const response = await spans.model.run(() => queued(() => client.complete(request)));
          if (response.answers === undefined) usages.push({ ...response.usage });
          else usages.push(...response.answers.map((answer) => ({ ...answer.usage, provider: answer.provider })));
          return response;
        } catch (error) {
          modelFailed += 1;
          throw error;
        }
      },
    }),
    search: (provider) => ({
      async search(query, options) {
        searches += 1;
        try {
          return await spans.search.run(() => queued(() => provider.search(query, options)));
        } catch (error) {
          searchesFailed += 1;
          throw error;
        }
      },
    }),
    read(run) {
      pagesTried += 1;
      return spans.read.run(run);
    },
    pick(run) {
      const from = performance.now();
      try {
        return run();
      } finally {
        pickMs += performance.now() - from;
      }
    },
    finish: ({ task, method, ok, rounds = 1, pagesRead }) => ({
      task, method, ok, rounds, searches, searchesFailed, pagesTried, pagesRead, modelCalls, modelFailed,
      ms: {
        total: Math.round(performance.now() - started),
        search: Math.round(spans.search.ms()),
        read: Math.round(spans.read.ms()),
        pick: Math.round(pickMs),
        model: Math.round(spans.model.ms()),
        queued: Math.round(queuedMs),
      },
      usages: [...usages],
    }),
  };
}
