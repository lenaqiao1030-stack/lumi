import { describe, expect, it } from "vitest";
import { briefOutputSchema, runBrief, type BriefJobInput } from "../../src/assistant/material.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import {
  BRIEF_URL,
  validBriefJson,
} from "../helpers/brief-harness.js";
import {
  FIXED_TODAY,
  baseResearchDeps,
  captureTrace,
  fetchTool,
  searchTool,
  textStep,
} from "../helpers/harness-test-kit.js";

const ABOUT = "about-you-UNIQUE-p12";
const MEMORY = "memory-UNIQUE-p12";
const GOAL_LABEL = "方向-UNIQUE-p12";
const GOAL_TEXT = "AI 产品-UNIQUE-p12";

function briefInput(): BriefJobInput {
  return {
    jobId: "j_brieftest001",
    query: "Anthropic 产品经理岗位",
    today: FIXED_TODAY,
    todo: { title: "Anthropic 面试", date: "2026-12-16", time: "10:00" },
    goalContext: [{ label: GOAL_LABEL, text: GOAL_TEXT }],
  };
}

describe("assistant material brief", () => {
  it("AC-1: briefOutputSchema 接受合格输出;recent 为空、某条没有 sourceIds、text 超过 60 字都不合格", () => {
    expect(
      briefOutputSchema.safeParse({
        recent: [{ text: "有进展[s1]", sourceIds: ["s1"], needsDecision: false }],
        questions: [{ text: "准备案例" }],
      }).success,
    ).toBe(true);

    expect(
      briefOutputSchema.safeParse({
        recent: [],
        questions: [],
      }).success,
    ).toBe(false);
    expect(
      briefOutputSchema.safeParse({
        recent: [{ text: "缺来源", sourceIds: [], needsDecision: false }],
        questions: [],
      }).success,
    ).toBe(false);
    expect(
      briefOutputSchema.safeParse({
        recent: [{ text: "过".repeat(61), sourceIds: ["s1"], needsDecision: false }],
        questions: [],
      }).success,
    ).toBe(false);
  });

  it("AC-2: runBrief 发给研究员的请求只有 query 和 today;写作消息不含关于你与记忆;上下文有待办标题日期和目标情况", async () => {
    const model = new FakeModelClient([
      searchTool("t1", "Anthropic PM"),
      fetchTool("f1", BRIEF_URL),
      textStep("研究结论"),
      textStep(validBriefJson()),
    ]);
    const deps = baseResearchDeps({ model });
    const result = await runBrief(briefInput(), deps);
    expect(result.ok).toBe(true);
    const researcherCalls = model.requests.slice(0, 3);
    const serialized = JSON.stringify({ requests: researcherCalls, search: deps.search.calls });
    expect(serialized).not.toContain(ABOUT);
    expect(serialized).not.toContain(MEMORY);
    const writerReq = model.requests[3];
    const writerText = JSON.stringify(writerReq);
    expect(writerText).not.toContain(ABOUT);
    expect(writerText).not.toContain(MEMORY);
    expect(writerText).toContain("Anthropic 面试");
    expect(writerText).toContain("2026-12-16");
    expect(writerText).toContain(GOAL_LABEL);
    expect(writerText).toContain(GOAL_TEXT);
  });

  it("AC-3: recent 引用了没读过的 s9 → runBrief 返回失败", async () => {
    const model = new FakeModelClient([
      fetchTool("f1", BRIEF_URL),
      textStep("完毕"),
      textStep(validBriefJson({ recent: [{ text: "虚假[s9]", sourceIds: ["s9"], needsDecision: false }] })),
    ]);
    const result = await runBrief(briefInput(), baseResearchDeps({ model }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
  });

  it("AC-4: 成功时 sources 只含 recent 引用到的、读过的网页", async () => {
    const otherUrl = "https://jobs.example/other";
    const model = new FakeModelClient([
      fetchTool("f1", BRIEF_URL),
      fetchTool("f2", otherUrl),
      textStep("双页"),
      textStep(validBriefJson()),
    ]);
    const { sink, records } = captureTrace();
    const result = await runBrief(briefInput(), baseResearchDeps({ model, trace: sink }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sources.map((item: { id: string }) => item.id)).toEqual(["s1"]);
      expect(result.sources[0]?.url).toBe(BRIEF_URL);
    }
    expect(records.some((row) => row.type === "result")).toBe(true);
  });
});