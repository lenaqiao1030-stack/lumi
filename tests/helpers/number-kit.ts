import type { ModelClient } from "../../src/agent/index.js";
import type { CheckJobInput, CheckRun } from "../../src/assistant/check.js";
import { runNumberCheck } from "../../src/assistant/number-check.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import type { SearchHit } from "../../src/tools/index.js";

/** 盯数字：假搜索、假网页，模型照给的来抄。网站和数都是编的。 */

export interface FakePage { site: string; title: string; text: string; date?: string }
export interface Copied { value: string; unit: string; basis: string; date: string | null; sourceId: string }

export const goldPage = (value: string, day: number, site = "gold.example"): FakePage => ({
  site, title: "国际金价 每日行情", date: `2026-12-${String(day)}`,
  text: `12月${String(day)}日，上金所 Au99.99 收盘价 ${value} 元/克。成交平稳。`,
});
export const copied = (value: string, day: number, more: Partial<Copied> = {}): Copied => ({
  value, unit: "元/克", basis: "上金所 Au99.99 收盘价", date: `2026-12-${String(day)}`, sourceId: "s1", ...more,
});

export function numberKit() {
  const self = {
    pages: [] as FakePage[],
    readings: [] as Copied[],
    now: new Date(2026, 11, 24, 12),
    searches: [] as string[],
    calls: [] as { system: string; user: string }[],
    async run(input: Pick<CheckJobInput, "query" | "today" | "number"> & Partial<CheckJobInput>): Promise<CheckRun> {
      if (input.number === undefined) throw new Error("不是盯数字的");
      const model: ModelClient = {
        async complete(request) {
          self.calls.push({ system: request.system, user: request.messages.map((message) => message.content).join("\n") });
          const answer = { readings: self.readings };
          const lean = request.system.includes("nextQuery");
          return { text: JSON.stringify(lean ? { answer, enough: true, nextQuery: null } : answer), toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
        },
      };
      const hits = (): SearchHit[] => self.pages.map((page) => ({ title: page.title, url: `https://${page.site}/a`, snippet: page.text, ...(page.date === undefined ? {} : { publishedAt: page.date }) }));
      return runNumberCheck({ jobId: "j_number00001", target: null, ...input, number: input.number }, {
        model, lean: true, rules: { ...DEFAULT_RULES, watch: { ...DEFAULT_RULES.watch, numberEveryDays: 1 } }, trace: () => {}, now: () => self.now, resolveHost: async () => ["1.1.1.1"],
        search: { search: async (query) => { self.searches.push(query); return hits(); } },
        fetchImpl: async (url) => new Response(`${self.pages.find((page) => `https://${page.site}/a` === String(url))?.text ?? ""}\n${"这里是一段和别的事有关的介绍，凑够字数。".repeat(3)}`, { headers: { "content-type": "text/plain" } }),
      });
    },
  };
  return self;
}
