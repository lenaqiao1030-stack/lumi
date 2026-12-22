import type { ModelClient } from "../agent/index.js";
import { localDate } from "../pa/clock.js";
import type { SearchProvider } from "../tools/index.js";
import type { CloudDb } from "./db.js";

/** 全站每天的模型用量上限。到了上限就不再调用模型，第二天自动恢复。 */

/** 搜索接口不返回用量，按一次固定数目估 */
export const SEARCH_TOKENS = 5_000;

export class BudgetError extends Error {
  constructor() {
    super("今天的体验额度用完了");
    this.name = "BudgetError";
  }
}

export interface Budget {
  open(): Promise<boolean>;
  wrapModel(model: ModelClient): ModelClient;
  wrapSearch(search: SearchProvider): SearchProvider;
}

export function createBudget(options: { db: Pick<CloudDb, "addUsage">; dailyTokens: number; now: () => Date }): Budget {
  let day = "";
  let spent = 0;
  let unsaved = 0;
  /** 今天的总数有没有从数据库读到过；没读到之前不放行 */
  let known = false;
  let reading: Promise<void> | null = null;

  function roll(): void {
    const today = localDate(options.now());
    if (today === day) return;
    day = today;
    spent = 0;
    unsaved = 0;
    known = false;
  }

  /** 把没存上的用量补存，并换回全站当天的总数。存不上时按本机已知的数算，不放行超额。 */
  async function sync(): Promise<void> {
    roll();
    const current = day;
    const sending = unsaved;
    unsaved = 0;
    try {
      const total = await options.db.addUsage(current, sending);
      if (current === day) {
        spent = Math.max(spent, total + unsaved);
        known = true;
      }
    } catch {
      if (current === day) unsaved += sending;
    }
  }

  function charge(tokens: number): void {
    roll();
    spent += tokens;
    unsaved += tokens;
    void sync();
  }

  /** 服务刚启动或刚过零点时，先从数据库读回今天已经用了多少；读不到就当作不能用 */
  async function allowed(): Promise<boolean> {
    roll();
    if (!known) {
      reading ??= sync().finally(() => {
        reading = null;
      });
      await reading;
    }
    return known && spent < options.dailyTokens;
  }

  async function check(): Promise<void> {
    if (!(await allowed())) throw new BudgetError();
  }

  return {
    open: allowed,
    wrapModel(model) {
      return {
        async complete(request) {
          await check();
          const response = await model.complete(request);
          charge(response.usage.inputTokens + response.usage.outputTokens);
          return response;
        },
      };
    },
    wrapSearch(search) {
      return {
        async search(query, opts) {
          await check();
          charge(SEARCH_TOKENS);
          return search.search(query, opts);
        },
      };
    },
  };
}
