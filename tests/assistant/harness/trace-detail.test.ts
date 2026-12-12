import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildContext } from "../../../src/assistant/harness/context.js";
import { runResearchPipeline } from "../../../src/assistant/harness/pipeline.js";
import { cleanDetail } from "../../../src/assistant/harness/trace.js";
import { FakeModelClient } from "../../helpers/fake-model.js";
import {
  captureTrace,
  FIXED_NOW,
  FIXED_TODAY,
  baseResearchDeps,
  searchTool,
  testRules,
} from "../../helpers/harness-test-kit.js";

const URL = "https://jobs.example/northwind";
const probeSchema = z.strictObject({ body: z.string().min(1).max(120) });

function writerContextFromPages(
  pages: { id: string; title: string; url: string; text: string }[],
) {
  return buildContext({
    role: "writer",
    rolePrompt: "写作员",
    aboutYou: null,
    memory: [],
    entry: null,
    goalContext: [],
    history: [],
    research: pages,
    task: "probe",
    now: FIXED_NOW,
    rules: testRules(),
  });
}

function pipelineArgs() {
  return {
    request: { query: "Northwind", today: FIXED_TODAY },
    task: "probe",
    writerContext: writerContextFromPages,
    schema: probeSchema,
    factFields: (value: z.infer<typeof probeSchema>) => ({ facts: [value.body], others: [] }),
  };
}

describe("trace detail (P-16)", () => {
  it('AC-2: 研究员第 2 轮失败时 result 记录 ok 为 false、reason 为 research_failed、detail 含 HTTP 429', async () => {
    const { sink, records } = captureTrace();
    const model = new FakeModelClient([
      searchTool("t1", "Northwind"),
      () => {
        throw new Error("HTTP 429: rate limited");
      },
    ]);
    const deps = baseResearchDeps({
      model,
      hits: [{ title: "Northwind 招聘", url: URL, snippet: "snippet" }],
      trace: sink,
    });
    const result = await runResearchPipeline(pipelineArgs(), deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("research_failed");

    const resultRecord = records.find((row) => row.type === "result");
    expect(resultRecord).toBeDefined();
    expect(resultRecord?.ok).toBe(false);
    expect(resultRecord?.reason).toBe("research_failed");
    expect(String(resultRecord?.detail)).toContain("HTTP 429: rate limited");
  });

  it("AC-4: 含换行且超过 500 字的错误经 cleanDetail 后无换行、长度为 500 字", () => {
    const raw = `${"段落".repeat(120)}\n${"x\r\n".repeat(80)}${"尾".repeat(50)}`;
    const cleaned = cleanDetail(raw);
    expect(cleaned).not.toMatch(/[\n\r]/);
    expect(Array.from(cleaned).length).toBe(500);
  });

  it('AC-7: cleanDetail("") 与 cleanDetail("\\n\\n") 返回 "无详情"', () => {
    expect(cleanDetail("")).toBe("无详情");
    expect(cleanDetail("\n\n")).toBe("无详情");
  });
});