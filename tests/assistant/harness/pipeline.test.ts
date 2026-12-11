import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ResearchPage } from "../../helpers/harness-test-kit.js";
import { buildContext } from "../../../src/assistant/harness/context.js";
import { runResearchPipeline } from "../../../src/assistant/harness/pipeline.js";
import { createJsonlTraceSink } from "../../../src/assistant/harness/trace.js";
import { FakeModelClient } from "../../helpers/fake-model.js";
import {
  FIXED_NOW,
  FIXED_TODAY,
  baseResearchDeps,
  captureTrace,
  fetchTool,
  searchTool,
  testRules,
  textStep,
} from "../../helpers/harness-test-kit.js";

const ABOUT = "about-you-UNIQUE-p08";
const MEMORY = "memory-UNIQUE-p08";
const GOAL = "goal-context-UNIQUE-p08";
const TODO = "todo-UNIQUE-p08";
const PAGE_BODY = "page-body-UNIQUE-p08";
const URL = "https://jobs.example/northwind";
const URL2 = "https://jobs.example/second";

const probeSchema = z.strictObject({ body: z.string().min(1).max(120) });

function writerContextFromPages(pages: ResearchPage[]) {
  return buildContext({
    role: "writer",
    rolePrompt: "写作员",
    aboutYou: ABOUT,
    memory: [{ text: MEMORY, updatedAt: "2026-12-01" }],
    entry: { label: "待办", text: TODO, untrusted: true },
    goalContext: [{ label: "目标", text: GOAL }],
    history: [{ role: "user", text: "历史不应泄漏" }],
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

function defaultDeps(model: FakeModelClient) {
  return baseResearchDeps({
    model,
    hits: [
      { title: "Northwind 招聘", url: URL, snippet: "snippet" },
      { title: "第二页", url: URL2, snippet: "snippet2" },
    ],
    fetchImpl: async () =>
      new Response(PAGE_BODY, { status: 200, headers: { "content-type": "text/plain" } }),
  });
}

describe("harness pipeline", () => {
  it("AC-15: 研究员请求与搜索抓取不含致命四要素,写作含目标情况", async () => {
    const model = new FakeModelClient([
      searchTool("t1", "Northwind"),
      fetchTool("f1", URL),
      textStep("研究结论"),
      textStep(JSON.stringify({ body: "招聘近况[s1]" })),
    ]);
    const deps = defaultDeps(model);
    const result = await runResearchPipeline(pipelineArgs(), deps);
    expect(result.ok).toBe(true);
    const researcherCalls = model.requests.slice(0, 3);
    const serialized = JSON.stringify({ requests: researcherCalls, search: deps.search.calls });
    expect(serialized).not.toContain(ABOUT);
    expect(serialized).not.toContain(MEMORY);
    expect(serialized).not.toContain(GOAL);
    expect(serialized).not.toContain(TODO);
    const writerReq = model.requests[3];
    expect(JSON.stringify(writerReq)).toContain(GOAL);
  });

  it("AC-22: 正常时 onProgress 顺序为 search(每页)、write、verify", async () => {
    const model = new FakeModelClient([
      fetchTool("f1", URL),
      fetchTool("f2", URL2),
      textStep("完毕"),
      textStep(JSON.stringify({ body: "双来源[s1][s2]" })),
    ]);
    const deps = defaultDeps(model);
    const stages: string[] = [];
    const result = await runResearchPipeline(pipelineArgs(), {
      ...deps,
      onProgress: (p: { stage: string; pagesRead: number }) => {
        stages.push(`${p.stage}:${p.pagesRead}`);
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.sources.length).toBeGreaterThan(0);
    expect(stages.filter((s) => s.startsWith("search:"))).toEqual(["search:1", "search:2"]);
    expect(stages).toContain("write:2");
    expect(stages).toContain("verify:2");
    const writeIndex = stages.indexOf("write:2");
    const verifyIndex = stages.indexOf("verify:2");
    expect(writeIndex).toBeGreaterThan(stages.lastIndexOf("search:2"));
    expect(verifyIndex).toBeGreaterThan(writeIndex);
  });

  it("AC-23: 研究失败、写作失败、来源不匹配三种返回", async () => {
    const researchFailModel = new FakeModelClient([
      () => {
        throw new Error("research boom");
      },
    ]);
    const failDeps = defaultDeps(researchFailModel);
    const researchOnly = await runResearchPipeline(pipelineArgs(), failDeps);
    expect(researchOnly.ok).toBe(false);
    if (!researchOnly.ok) expect(researchOnly.reason).toBe("research_failed");
    expect(researchFailModel.requests).toHaveLength(1);

    const invalidModel = new FakeModelClient([
      searchTool("t1", "Northwind"),
      fetchTool("f1", URL),
      textStep("研究结论"),
      textStep(JSON.stringify({ body: "" })),
      textStep(JSON.stringify({ body: "" })),
    ]);
    const invalid = await runResearchPipeline(pipelineArgs(), defaultDeps(invalidModel));
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.reason).toBe("invalid_output");

    const mismatchModel = new FakeModelClient([
      searchTool("t1", "Northwind"),
      fetchTool("f1", URL),
      textStep("研究结论"),
      textStep(JSON.stringify({ body: "胡编[s9]" })),
    ]);
    const sourceBad = await runResearchPipeline(pipelineArgs(), defaultDeps(mismatchModel));
    expect(sourceBad.ok).toBe(false);
    if (!sourceBad.ok) expect(sourceBad.reason).toBe("source_mismatch");
  });

  it("AC-24: trace 含 agent、context、model_call、validation、source_check、result 且带 ts", async () => {
    const { sink, records } = captureTrace();
    const model = new FakeModelClient([
      searchTool("t1", "Northwind"),
      fetchTool("f1", URL),
      textStep("研究结论"),
      textStep(JSON.stringify({ body: "招聘近况[s1]" })),
    ]);
    const deps = defaultDeps(model);
    await runResearchPipeline(pipelineArgs(), { ...deps, trace: sink });
    const types = records.map((row) => (row as { type: string }).type);
    for (const kind of ["agent", "context", "model_call", "validation", "source_check", "result"] as const) {
      expect(types).toContain(kind);
    }
    for (const row of records) {
      expect((row as { ts?: string }).ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }
    const contextRecord = records.find((row) => (row as { type: string }).type === "context") as
      | { blocks: { name: string; chars: number }[] }
      | undefined;
    const built = writerContextFromPages([{ id: "s1", title: "Northwind 招聘", url: URL, text: PAGE_BODY }]);
    expect(contextRecord?.blocks).toEqual(built.blocks);
  });

  it("AC-25: trace 全文不含四要素与网页正文", async () => {
    const lines: string[] = [];
    const sink = createJsonlTraceSink((line: string) => {
      lines.push(line);
    });
    const model = new FakeModelClient([
      searchTool("t1", "Northwind"),
      fetchTool("f1", URL),
      textStep("研究结论"),
      textStep(JSON.stringify({ body: "招聘近况[s1]" })),
    ]);
    await runResearchPipeline(pipelineArgs(), { ...defaultDeps(model), trace: sink });
    const blob = lines.join("\n");
    for (const needle of [ABOUT, MEMORY, GOAL, TODO, PAGE_BODY]) {
      expect(blob).not.toContain(needle);
    }
  });

  it("AC-26: trace 写入异常时 pipeline 仍完成", async () => {
    const model = new FakeModelClient([
      searchTool("t1", "Northwind"),
      fetchTool("f1", URL),
      textStep("研究结论"),
      textStep(JSON.stringify({ body: "招聘近况[s1]" })),
    ]);
    const sink = () => {
      throw new Error("disk full");
    };
    const result = await runResearchPipeline(pipelineArgs(), { ...defaultDeps(model), trace: sink });
    expect(result.ok).toBe(true);
  });
});