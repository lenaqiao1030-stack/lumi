import { describe, expect, it } from "vitest";
import { runResearcher } from "../../../src/assistant/harness/researcher.js";
import { FakeModelClient } from "../../helpers/fake-model.js";
import {
  FIXED_TODAY,
  baseResearchDeps,
  fetchTool,
  searchTool,
  testRules,
  textStep,
} from "../../helpers/harness-test-kit.js";

const URL_A = "https://official.example/jobs/42";
const URL_B = "https://news.example/jobs/42";
const QUERY = "Northwind 产品经理岗位截止日期";

function body(label: string, date: string): string {
  const early = Array.from({ length: 45 }, (_, index) => `${label} 通用介绍 ${String.fromCharCode(65 + (index % 20))}，与岗位变化无关。`).join("\n\n");
  const late = `${label} 最新岗位变化：Northwind 产品经理仍开放，截止日期为 ${date}。`;
  const tail = Array.from({ length: 30 }, (_, index) => `${label} 页尾导航 ${String.fromCharCode(65 + (index % 20))}。`).join("\n\n");
  return `${early}\n\n${late}\n\n${tail}`;
}

function scriptedModel(): FakeModelClient {
  return new FakeModelClient([
    searchTool("q1", QUERY),
    fetchTool("f1", URL_A),
    searchTool("q2", `${QUERY} 交叉来源`),
    fetchTool("f2", URL_B),
    textStep("两个来源已读完"),
  ]);
}

function requestBytes(model: FakeModelClient): number {
  return model.requests.reduce((sum, request) => sum + Buffer.byteLength(JSON.stringify(request.messages), "utf8"), 0);
}

describe("P-48 研究员的上下文", () => {
  it("AC-18: 多轮真实请求序列只压缩已消费网页，调用数不变且保留后段日期和冲突", async () => {
    const hits = [
      { title: "官方岗位", url: URL_A, snippet: "官方" },
      { title: "交叉来源", url: URL_B, snippet: "新闻" },
    ];
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      const text = url === URL_A ? body("官方", "2026-12-30") : body("冲突来源", "2027-01-05");
      return new Response(text, { status: 200, headers: { "content-type": "text/plain" } });
    };
    const plainModel = scriptedModel();
    const compactModel = scriptedModel();
    const rules = testRules({ researcher: { maxTurns: 8, maxToolCalls: 8, maxDurationSec: 180, maxTokens: 200000 } });
    const plain = await runResearcher(
      { query: QUERY, today: FIXED_TODAY },
      baseResearchDeps({ model: plainModel, rules, hits, fetchImpl }),
    );
    const compact = await runResearcher(
      { query: QUERY, today: FIXED_TODAY },
      baseResearchDeps({
        model: compactModel,
        rules,
        hits,
        fetchImpl,
        contextCompaction: { enabled: true, maxChars: 1400, minSavingsRatio: 0.2 },
      }),
    );
    expect(plain.ok).toBe(true);
    expect(compact.ok).toBe(true);
    expect(compactModel.requests).toHaveLength(plainModel.requests.length);
    expect(compact.pages).toEqual(plain.pages);
    expect(requestBytes(compactModel)).toBeLessThan(requestBytes(plainModel));
    expect(compact.contextStats.savedBytes).toBeGreaterThan(0);
    expect(compact.contextStats.compactedMessages).toBeGreaterThanOrEqual(2);

    const laterRequests = compactModel.requests.slice(3).map((request) => JSON.stringify(request.messages)).join("\n");
    expect(laterRequests).toContain("2026-12-30");
    expect(laterRequests).toContain("2027-01-05");
    expect(laterRequests).toContain("冲突来源");
  });

  it("AC-19: 原始页面仍进入 Research.pages，资料命中与未命中接口不受压缩开关影响", async () => {
    const long = `${"背景段落。".repeat(300)}\n\nNorthwind 产品经理截止日期为 2026-12-30。`;
    const model = new FakeModelClient([fetchTool("f1", URL_A), textStep("完成")]);
    const result = await runResearcher(
      { query: QUERY, today: FIXED_TODAY },
      baseResearchDeps({
        model,
        fetchImpl: async () => new Response(long, { status: 200, headers: { "content-type": "text/plain" } }),
        contextCompaction: { enabled: true, maxChars: 800, minSavingsRatio: 0.2 },
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]?.text).toContain("背景段落");
    expect(result.pages[0]?.url).toBe(URL_A);
  });
});
