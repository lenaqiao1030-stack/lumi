import type { ModelClient } from "../../src/agent/index.js";
import type { CheckJobInput, CheckRun } from "../../src/assistant/check.js";
import { createRecheckNotes, runRecheck, type RecheckNotes, type RecheckOptions } from "../../src/assistant/recheck/index.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { createMemoryStore, type Store } from "../../src/store/index.js";
import type { SearchHit } from "../../src/tools/index.js";
import { formatInstruction } from "../../src/assistant/harness/call.js";
import { checkOutputSchema } from "../../src/assistant/check.js";

export const PAGE = "https://ride.example.com/night";
export const OTHER = "https://ride.example.com/other";
export const QUERY = "城市夜骑活动的时间地点";
export const WATCH = "w_ride00000001";
type Request = Parameters<ModelClient["complete"]>[0];

export class NoMoney extends Error {}

export function html(...lines: string[]): string {
  return `<html><body><main><h1>城市夜骑活动</h1>${lines.map((line) => `<p>${line}</p>`).join("")}<p>集合后由领队带队，请自备头盔。</p></main></body></html>`;
}

export const FIRST = html("时间：2027年1月9日 19:30", "地点：滨江公园东门");
export const MOVED = html("时间：2027年1月10日 19:30", "地点：滨江公园东门");

export interface Kit {
  pages: Map<string, string>;
  hits: SearchHit[];
  requests: Request[];
  searches: string[];
  results: { path: string; ok: boolean; unpaid: boolean }[];
  store: Store;
  notes: RecheckNotes;
  /** 复查时模型怎么答；默认说改期了 */
  answer: () => string;
  paid: boolean;
  day: number;
  run(day: number, input?: Partial<CheckJobInput>, options?: Partial<RecheckOptions>): Promise<CheckRun>;
  asked(): Request[];
}

export const MOVED_ANSWER = JSON.stringify({ outcome: "relevant", timeChange: { date: "2027-01-10", time: "19:30" }, body: "改到 1 月 10 日 19:30[s1]" });
export const usage = { inputTokens: 1_000, outputTokens: 100 };

export function kit(): Kit {
  const store = createMemoryStore();
  const say = (text: string) => ({ text, toolCalls: [], usage });
  const self: Kit = {
    pages: new Map([[PAGE, FIRST]]),
    hits: [{ title: "城市夜骑活动", url: PAGE, snippet: "城市夜骑" }],
    requests: [], searches: [], results: [], store,
    notes: createRecheckNotes(store),
    answer: () => MOVED_ANSWER,
    paid: true,
    day: 0,
    asked: () => self.requests.filter((request) => request.system.includes("同一个网页前后两次")),
    async run(day, input = {}, options = {}) {
      self.day = day;
      const now = new Date(2026, 11, 20 + day, 9, 0, 0);
      const today = `2026-12-${String(20 + day)}`;
      const model: ModelClient = {
        async complete(request) {
          if (!self.paid) throw new NoMoney("额度用完了");
          self.requests.push({ ...request, messages: structuredClone(request.messages) });
          if (request.system.includes("同一个网页前后两次")) return say(self.answer());
          if (request.system.includes("研究员")) {
            const tools = request.messages.filter((message) => message.role === "tool").length;
            if (tools === 0) return { ...say(""), toolCalls: [{ id: "c1", name: "web_search", input: { query: QUERY } }] };
            if (tools === 1) return { ...say(""), toolCalls: [...self.pages.keys()].map((url, index) => ({ id: `f${String(index)}`, name: "web_fetch", input: { url } })) };
            return say("查完了");
          }
          return say(JSON.stringify({ outcome: "relevant", timeChange: null, body: "1 月 9 日 19:30 出发[s1]" }));
        },
      };
      return runRecheck(
        { jobId: `j_ride${String(day).padStart(8, "0")}`, watchId: WATCH, query: QUERY, today, target: { kind: "todo", title: "去夜骑", date: "2027-01-09", time: "19:30" }, ...input },
        {
          model,
          search: { async search(query) { if (!self.paid) throw new NoMoney("额度用完了"); self.searches.push(query); return self.hits; } },
          fetchImpl: async (url) => {
            const body = self.pages.get(String(url));
            return body === undefined ? new Response("", { status: 500 }) : new Response(body, { headers: { "content-type": "text/html" } });
          },
          resolveHost: async () => ["93.184.216.34"],
          rules: DEFAULT_RULES,
          trace: () => {},
          now: () => now,
        },
        self.notes,
        { outOfBudget: (error) => error instanceof NoMoney, onResult: (result) => self.results.push(result), ...options },
      );
    },
  };
  return self;
}

/** 真正发出去的那一份有多大：系统提示、格式说明、材料都算上 */
export const requestSize = (request: Request): number => Buffer.byteLength(JSON.stringify({ model: "test-model", messages: [{ role: "system", content: request.system }, ...request.messages] }));
export const FORMAT = formatInstruction(checkOutputSchema) ?? "";
