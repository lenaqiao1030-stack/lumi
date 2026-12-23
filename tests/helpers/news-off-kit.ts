import type { SharedReport } from "../../src/cloud/db.js";
import { reportSchema } from "../../src/schemas/index.js";

/** 一份虚构的往期早报 */
export function boardNewsReport(day: string): SharedReport {
  return {
    day,
    content: JSON.stringify(reportSchema.parse({
      id: `${day}-ai`, version: 2, date: day, domain: "ai", status: "degraded", summary: "一件事",
      cards: [{ id: "c1", tier: "brief", title: "白塔公司发布新芯片", body: "说明。[s1]", attribution: "confirmed", confidence: "single_source" }],
      sources: [{ id: "s1", url: "https://a.example/x", title: "来源" }],
      meta: { userId: "me", personalized: false, degradations: [], stats: { searches: 3, fetches: 8, candidates: 8, inputTokens: 1, outputTokens: 1, durationMs: 1 } },
    })),
  };
}
