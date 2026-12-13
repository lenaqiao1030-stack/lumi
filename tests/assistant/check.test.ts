import { describe, expect, it } from "vitest";
import {
  checkOutputSchema,
  runCheck,
  type CheckJobInput,
} from "../../src/assistant/check.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import {
  FIXED_TODAY,
  baseResearchDeps,
  captureTrace,
  fetchTool,
  searchTool,
  textStep,
} from "../helpers/harness-test-kit.js";

const ABOUT = "about-you-UNIQUE-p21";
const MEMORY = "memory-UNIQUE-p21";
const GOAL = "goal-context-UNIQUE-p21";
const TODO = "todo-UNIQUE-p21";
const URL = "https://jobs.example/anthropic";

function checkInput(target: CheckJobInput["target"] = null): CheckJobInput {
  return {
    jobId: "j_checktest0001",
    query: "Anthropic 产品经理岗位",
    today: FIXED_TODAY,
    target,
  };
}

function linkedTarget(): NonNullable<CheckJobInput["target"]> {
  return {
    kind: "todo",
    title: "Northwind 面试",
    date: "2026-12-20",
    time: "10:00",
  };
}

function validCheckJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    outcome: "relevant",
    timeChange: null,
    body: "岗位仍在招聘[s1]",
    ...overrides,
  });
}

describe("assistant check", () => {
  it("AC-1: checkOutputSchema 接受三种 outcome 的合格输出;no_change 带 body、weak 不带 body、timeChange 配 weak 都不合格", () => {
    expect(
      checkOutputSchema.safeParse({
        outcome: "no_change",
        timeChange: null,
        body: null,
      }).success,
    ).toBe(true);
    expect(
      checkOutputSchema.safeParse({
        outcome: "weak",
        timeChange: null,
        body: "弱相关[s1]",
      }).success,
    ).toBe(true);
    expect(
      checkOutputSchema.safeParse({
        outcome: "relevant",
        timeChange: { date: "2026-12-20", time: "10:00" },
        body: "面试改期[s1]",
      }).success,
    ).toBe(true);

    expect(
      checkOutputSchema.safeParse({
        outcome: "no_change",
        timeChange: null,
        body: "不应有正文",
      }).success,
    ).toBe(false);
    expect(
      checkOutputSchema.safeParse({
        outcome: "weak",
        timeChange: null,
        body: null,
      }).success,
    ).toBe(false);
    expect(
      checkOutputSchema.safeParse({
        outcome: "weak",
        timeChange: { date: "2026-12-20", time: null },
        body: "弱相关[s1]",
      }).success,
    ).toBe(false);
  });

  it("AC-2: runCheck 研究员请求只有 query 和 today;写作消息不含关于你与记忆", async () => {
    const model = new FakeModelClient([
      searchTool("t1", "Anthropic PM"),
      fetchTool("f1", URL),
      textStep("研究结论"),
      textStep(validCheckJson()),
    ]);
    const deps = baseResearchDeps({ model });
    const result = await runCheck(
      checkInput({ kind: "goal", title: GOAL, date: "2026-12-31", time: null }),
      deps,
    );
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

  it("AC-3: 判断上下文里有关联待办的标题和日期;没有关联时没有这一句", async () => {
    const linkedModel = new FakeModelClient([
      fetchTool("f1", URL),
      textStep("研究完毕"),
      textStep(validCheckJson()),
    ]);
    await runCheck(checkInput(linkedTarget()), baseResearchDeps({ model: linkedModel }));
    expect(JSON.stringify(linkedModel.requests[2])).toContain("Northwind 面试");
    expect(JSON.stringify(linkedModel.requests[2])).toContain("2026-12-20");

    const soloModel = new FakeModelClient([
      fetchTool("f1", URL),
      textStep("研究完毕"),
      textStep(validCheckJson()),
    ]);
    await runCheck(checkInput(null), baseResearchDeps({ model: soloModel }));
    expect(JSON.stringify(soloModel.requests[2])).not.toContain("关联的");
  });

  it("AC-4: body 引用了没读过的 [s9] 时 runCheck 返回失败", async () => {
    const model = new FakeModelClient([
      fetchTool("f1", URL),
      textStep("完毕"),
      textStep(validCheckJson({ body: "虚假引用[s9]" })),
    ]);
    const deps = baseResearchDeps({ model });
    const result = await runCheck(checkInput(), deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
  });

  it("AC-5: 成功时 sources 只含 body 里引用到的、读过的网页", async () => {
    const url2 = "https://jobs.example/other";
    const model = new FakeModelClient([
      fetchTool("f1", URL),
      fetchTool("f2", url2),
      textStep("双页"),
      textStep(validCheckJson({ body: "只看第一页[s1]" })),
    ]);
    const { sink, records } = captureTrace();
    const deps = baseResearchDeps({ model, trace: sink });
    const result = await runCheck(checkInput(linkedTarget()), deps);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sources.map((item: { id: string }) => item.id)).toEqual(["s1"]);
      expect(result.sources[0]?.url).toBe(URL);
    }
    expect(records.some((row) => row.type === "result")).toBe(true);
  });
});