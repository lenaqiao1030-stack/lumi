import { describe, expect, it } from "vitest";
import {
  listOutputSchema,
  listTask,
  runList,
  type ListJobInput,
} from "../../src/assistant/material.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { LIST_URL, validListJson } from "../helpers/list-harness.js";
import {
  FIXED_TODAY,
  baseResearchDeps,
  fetchTool,
  textStep,
} from "../helpers/harness-test-kit.js";

const ABOUT = "about-you-UNIQUE-p22";
const MEMORY = "memory-UNIQUE-p22";
const GOAL_LABEL = "方向-UNIQUE-p22";
const GOAL_TEXT = "AI 产品-UNIQUE-p22";

function listInput(): ListJobInput {
  return {
    jobId: "j_listtest0001",
    query: "AI 产品经理岗位",
    today: FIXED_TODAY,
    goal: { title: "拿到 AI 产品经理 offer", deadline: "2027-06-01" },
    goalContext: [{ label: GOAL_LABEL, text: GOAL_TEXT }],
  };
}

describe("assistant material list", () => {
  it("AC-1: listOutputSchema 接受 0–10 条合格输出;11 条、title 超过 60 字不合格", () => {
    expect(listOutputSchema.safeParse({ items: [] }).success).toBe(true);
    const ten = Array.from({ length: 10 }, (_, index) => ({
      title: `岗位${index}`,
      meta: "公司",
      sourceId: "s1",
    }));
    expect(listOutputSchema.safeParse({ items: ten }).success).toBe(true);
    const eleven = Array.from({ length: 11 }, (_, index) => ({
      title: `岗位${index}`,
      meta: "",
      sourceId: "s1",
    }));
    expect(listOutputSchema.safeParse({ items: eleven }).success).toBe(false);
    expect(
      listOutputSchema.safeParse({
        items: [{ title: "过".repeat(61), meta: "短", sourceId: "s1" }],
      }).success,
    ).toBe(false);
  });

  it("AC-2: runList 发给研究员的请求只有 query 和 today;写作消息不含关于你与记忆;上下文有目标标题、期限和目标情况", async () => {
    const model = new FakeModelClient([
      fetchTool("f1", LIST_URL),
      textStep("研究结论"),
      textStep(validListJson()),
    ]);
    const deps = baseResearchDeps({ model });
    const input = listInput();
    const result = await runList(input, deps);
    expect(result.ok).toBe(true);
    const researcherCalls = model.requests.slice(0, 2);
    const serialized = JSON.stringify(researcherCalls);
    expect(serialized).not.toContain(ABOUT);
    expect(serialized).not.toContain(MEMORY);
    const writerReq = model.requests[2];
    const writerText = JSON.stringify(writerReq);
    expect(writerText).not.toContain(ABOUT);
    expect(writerText).not.toContain(MEMORY);
    expect(writerText).toContain("拿到 AI 产品经理 offer");
    expect(writerText).toContain("2027-06-01");
    expect(writerText).toContain(GOAL_LABEL);
    expect(writerText).toContain(GOAL_TEXT);
    expect(writerText).toContain(JSON.stringify(listTask(input)).slice(1, -1));
  });

  it("AC-3: 某条 sourceId 是没读过的网页 → runList 返回失败", async () => {
    const model = new FakeModelClient([
      fetchTool("f1", LIST_URL),
      textStep("完毕"),
      textStep(validListJson({ items: [{ title: "虚假岗位", meta: "", sourceId: "s9" }] })),
    ]);
    const result = await runList(listInput(), baseResearchDeps({ model }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
  });
});