import { describe, expect, it } from "vitest";
import { runCheck } from "../../src/assistant/check.js";
import { runBrief, runList } from "../../src/assistant/material.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { baseResearchDeps, fetchTool, FIXED_TODAY, searchTool, textStep } from "../helpers/harness-test-kit.js";

const URL_A = "https://news.example/a";
const page: typeof fetch = async () => new Response("报名还没开始，和上次一样。", { status: 200, headers: { "content-type": "text/plain" } });
const quiet = textStep(JSON.stringify({ outcome: "no_change", timeChange: null, body: null }));
const input = { jobId: "j_nothing00001", query: "开发者大会 报名时间", today: FIXED_TODAY };
const check = { ...input, target: null, lastRun: null } as unknown as Parameters<typeof runCheck>[0];

describe("P-63 没查成就说没查成", () => {
  it("AC-9: 搜索全失败或一个网页都没读到，不叫模型写结论；检查、资料、清单都一样；检查没有网页可读不算失败（P-78）", async () => {
    const steps = () => [searchTool("s1", "报名"), textStep("没找到")];
    const jobs = [
      (deps: Parameters<typeof runCheck>[1]) => runCheck(check, deps),
      (deps: Parameters<typeof runCheck>[1]) => runBrief({ ...input, todo: { title: "去大会", date: "2026-12-16", time: null }, goalContext: [] }, deps),
      (deps: Parameters<typeof runCheck>[1]) => runList({ ...input, goal: { title: "参加大会", deadline: null }, goalContext: [] }, deps),
    ];
    for (const run of jobs) {
      for (const broken of [true, false]) {
        const model = new FakeModelClient(steps());
        const deps = baseResearchDeps({ model, hits: [{ title: "甲", url: URL_A, snippet: "" }], fetchImpl: page });
        if (broken) deps.search.search = async () => { throw new Error("搜索 500"); };
        const nothing = run === jobs[0] && !broken ? { ok: true, empty: true, output: { outcome: "no_change", body: null } } : { ok: false, error: broken ? "搜索都没有成功" : "一个网页都没有读到" };
        expect(await run(deps)).toMatchObject(nothing);
        expect(model.requests).toHaveLength(2);
      }
    }
  });

  it("AC-9: 搜索都失败时，凭猜的网址读到了网页也算没查成", async () => {
    const deps = baseResearchDeps({ model: new FakeModelClient([searchTool("s1", "报名"), fetchTool("f1", URL_A), textStep("读了")]), fetchImpl: page });
    deps.search.search = async () => { throw new Error("搜索 500"); };
    expect(await runCheck(check, deps)).toMatchObject({ ok: false, error: "搜索都没有成功" });
  });

  it("AC-9: 搜索成功、读到网页、确实没有新消息，照旧", async () => {
    const model = new FakeModelClient([searchTool("s1", "报名"), fetchTool("f1", URL_A), textStep("没有变化"), quiet]);
    const run = await runCheck(check, baseResearchDeps({ model, hits: [{ title: "甲", url: URL_A, snippet: "" }], fetchImpl: page }));
    expect(run).toMatchObject({ ok: true, output: { outcome: "no_change" } });
  });
});
