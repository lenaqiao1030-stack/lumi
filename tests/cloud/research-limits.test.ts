import { describe, expect, it } from "vitest";
import { researcherPrompt, runResearcher } from "../../src/assistant/harness/researcher.js";
import { SESSION_RESEARCH_LIMITS, SESSION_RULES } from "../../src/cloud/session.js";
import { parseRules } from "../../src/pa/rules.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { FIXED_TODAY, baseResearchDeps, fetchTool, searchTool, testRules, textStep } from "../helpers/harness-test-kit.js";

const LONG = "长".repeat(15_000);
const rules = testRules({ researcher: { maxTurns: 10, maxToolCalls: 10, maxDurationSec: 180, maxTokens: 200_000 } });

function run(limited: boolean) {
  const model = new FakeModelClient([
    ...[1, 2, 3, 4, 5].map((n) => searchTool(`q${String(n)}`, `查询 ${String(n)}`)),
    fetchTool("f1", "https://news.example/a"),
    textStep("完成"),
  ]);
  const deps = baseResearchDeps({
    model,
    rules,
    hits: [{ title: "标题", url: "https://news.example/a", snippet: "摘要" }],
    fetchImpl: async () => new Response(LONG, { status: 200, headers: { "content-type": "text/plain" } }),
  });
  const done = runResearcher({ query: "查一件事", today: FIXED_TODAY }, { ...deps, ...(limited ? { limits: SESSION_RESEARCH_LIMITS } : {}) });
  return done.then((result) => ({ result, searches: deps.search.calls.length, last: model.requests.at(-1) }));
}

describe("P-57 一次研究少花一点", () => {
  it("AC-7: 真实版第 5 次搜索不再发出去，告诉模型用已经找到的回答，研究照常完成", async () => {
    const { result, searches, last } = await run(true);
    expect(searches).toBe(4);
    expect(result).toMatchObject({ ok: true, status: "completed", searches: 4 });
    const told = last?.messages.filter((message) => message.role === "tool" && message.content.includes("搜索次数到了，用已经找到的回答"));
    expect(told).toHaveLength(1);
    expect(JSON.stringify(told)).not.toContain('"isError":true');
  });

  it("AC-7: 真实版每个网页最多 8,000 字进上下文；不传限制时次数、字数和提示都不变", async () => {
    const chars = (text: string): number => text.split("长").length - 1;
    const limited = await run(true);
    expect(chars(JSON.stringify(limited.last?.messages))).toBe(8_000);
    expect(JSON.stringify(limited.last?.messages)).toContain("已截断");
    const plain = await run(false);
    expect(plain.searches).toBe(5);
    expect(chars(JSON.stringify(plain.last?.messages))).toBe(15_000);
    expect(plain.last?.system).toBe(researcherPrompt("查一件事", FIXED_TODAY));
    expect(plain.last?.system).not.toContain("一般搜");
    expect(limited.last?.system).toContain("一般搜 1 到 3 次、读 2 到 4 个网页就够;最多搜 4 次。");
  });

  it("AC-7: 真实版最多 6 轮、10 次工具调用", () => {
    expect(parseRules(SESSION_RULES).rules.researcher).toMatchObject({ maxTurns: 6, maxToolCalls: 10, maxDurationSec: 300 });
  });
});
