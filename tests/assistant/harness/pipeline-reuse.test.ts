import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildContext } from "../../../src/assistant/harness/context.js";
import { InMemoryEvidenceStore, type EvidenceReusePolicy } from "../../../src/assistant/harness/evidence.js";
import { runResearchPipeline } from "../../../src/assistant/harness/pipeline.js";
import { FakeModelClient } from "../../helpers/fake-model.js";
import {
  FIXED_NOW,
  FIXED_TODAY,
  baseResearchDeps,
  fetchTool,
  searchTool,
  testRules,
  textStep,
  type ResearchPage,
} from "../../helpers/harness-test-kit.js";

const URL = "https://jobs.example/northwind";
const schema = z.strictObject({ body: z.string().min(1) });

function reuse(overrides: Partial<EvidenceReusePolicy> = {}): EvidenceReusePolicy {
  return {
    scope: { userId: "u1", targetId: "w1", workflowId: "trial" },
    mode: "reuse_if_fresh",
    maxAgeMs: 30 * 60_000,
    minimumSources: 1,
    ...overrides,
  };
}

function input(policy: EvidenceReusePolicy) {
  return {
    request: { query: "Northwind 招聘", today: FIXED_TODAY },
    task: "check",
    reuse: policy,
    writerContext: (pages: ResearchPage[]) =>
      buildContext({
        role: "writer",
        rolePrompt: "只依据材料写事实并标来源。",
        aboutYou: null,
        memory: [],
        entry: null,
        goalContext: [],
        history: [],
        research: pages,
        task: "核对岗位",
        now: FIXED_NOW,
        rules: testRules(),
      }),
    schema,
    factFields: (value: z.infer<typeof schema>) => ({ facts: [value.body], others: [] }),
  };
}

function deps(model: FakeModelClient, store: InMemoryEvidenceStore, now = () => FIXED_NOW) {
  return baseResearchDeps({
    model,
    now,
    hits: [{ title: "岗位原文", url: URL, snippet: "开放" }],
    fetchImpl: async () =>
      new Response("岗位仍开放，截止 2026-12-30。", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    evidenceStore: store,
  });
}

describe("P-48 研究流程里的资料复用", () => {
  it("AC-7: 首次成功只保存真正被引用的页；同范围第二次跳过研究和工具", async () => {
    const store = new InMemoryEvidenceStore();
    const firstModel = new FakeModelClient([
      searchTool("q1", "Northwind 招聘"),
      fetchTool("f1", URL),
      textStep("研究完成"),
      textStep(JSON.stringify({ body: "岗位仍开放[s1]" })),
    ]);
    const firstDeps = deps(firstModel, store);
    const first = await runResearchPipeline(input(reuse()), firstDeps);
    expect(first.ok).toBe(true);
    expect(firstDeps.search.calls).toHaveLength(1);

    const secondModel = new FakeModelClient([
      textStep(JSON.stringify({ body: "岗位仍开放[s1]" }), { inputTokens: 20, outputTokens: 5 }),
    ]);
    const secondDeps = deps(secondModel, store);
    const second = await runResearchPipeline(input(reuse()), secondDeps);
    expect(second.ok).toBe(true);
    expect(secondDeps.search.calls).toHaveLength(0);
    expect(secondModel.requests).toHaveLength(1);
    if (second.ok) {
      expect(second.research.reused).toBe(true);
      expect(second.research.searches).toBe(0);
      expect(second.usage).toEqual({ inputTokens: 20, outputTokens: 5 });
    }
  });

  it("AC-8: 不同身份、过期、时间敏感或证据不足必须执行实时研究", async () => {
    const store = new InMemoryEvidenceStore();
    const seedModel = new FakeModelClient([
      fetchTool("f1", URL),
      textStep("研究完成"),
      textStep(JSON.stringify({ body: "岗位仍开放[s1]" })),
    ]);
    await runResearchPipeline(input(reuse()), deps(seedModel, store));

    for (const [name, policy, now] of [
      ["other-user", reuse({ scope: { userId: "u2", targetId: "w1", workflowId: "trial" } }), () => FIXED_NOW],
      ["refresh", reuse({ mode: "refresh" }), () => FIXED_NOW],
      ["not-enough", reuse({ minimumSources: 2 }), () => FIXED_NOW],
      ["expired", reuse(), () => new Date(FIXED_NOW.getTime() + 30 * 60_000 + 1)],
    ] as const) {
      const model = new FakeModelClient([
        searchTool(`q-${name}`, "Northwind 招聘"),
        fetchTool(`f-${name}`, URL),
        textStep("刷新完成"),
        textStep(JSON.stringify({ body: "刷新后的岗位[s1]" })),
      ]);
      const nextDeps = deps(model, store, now);
      const result = await runResearchPipeline(input(policy), nextDeps);
      expect(result.ok, name).toBe(true);
      expect(nextDeps.search.calls, name).toHaveLength(1);
      if (result.ok) expect(result.research.reused, name).toBe(false);
    }
  });

  it("AC-9: 来源核验失败不写缓存，下一次仍需重新研究", async () => {
    const store = new InMemoryEvidenceStore();
    const badModel = new FakeModelClient([
      fetchTool("f1", URL),
      textStep("研究完成"),
      textStep(JSON.stringify({ body: "编造[s9]" })),
    ]);
    const bad = await runResearchPipeline(input(reuse()), deps(badModel, store));
    expect(bad.ok).toBe(false);

    const retryModel = new FakeModelClient([
      searchTool("q2", "Northwind 招聘"),
      fetchTool("f2", URL),
      textStep("研究完成"),
      textStep(JSON.stringify({ body: "岗位仍开放[s1]" })),
    ]);
    const retryDeps = deps(retryModel, store);
    const retried = await runResearchPipeline(input(reuse()), retryDeps);
    expect(retried.ok).toBe(true);
    expect(retryDeps.search.calls).toHaveLength(1);
  });

  it("AC-10: writer 的静态 system 前缀不随任务和资料变化", () => {
    const make = (task: string, text: string) =>
      buildContext({
        role: "writer",
        rolePrompt: "稳定角色说明",
        aboutYou: null,
        memory: [],
        entry: null,
        goalContext: [],
        history: [],
        research: [{ id: "s1", title: "来源", url: URL, text }],
        task,
        now: FIXED_NOW,
        rules: testRules(),
      });
    const first = make("任务甲", "资料甲");
    const second = make("任务乙", "资料乙");
    expect(first.system).toBe(second.system);
    expect(first.user).not.toBe(second.user);
  });
});
