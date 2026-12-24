import { describe, expect, it } from "vitest";
import { CHECK_ROLE, runCheck } from "../../src/assistant/check.js";
import { NUMBER_ROLE, runNumberCheck } from "../../src/assistant/number-check.js";
import { runBrief, runList } from "../../src/assistant/material.js";
import { numberRuleOf } from "../../src/pa/number-rule.js";
import type { PipelineDeps } from "../../src/assistant/harness/index.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { testRules, textStep } from "../helpers/harness-test-kit.js";

const TODAY = "2026-12-24";
function deps(answer: unknown, lean = true): PipelineDeps & { model: FakeModelClient } {
  const hits = ["a", "b"].map((site) => ({ title: "云桥画展", url: `https://${site}.example/a`, snippet: "云桥画展" }));
  return {
    model: new FakeModelClient([textStep(JSON.stringify(lean ? { answer, enough: true, nextQuery: null } : answer))]), lean, rules: testRules(), trace: () => {}, now: () => new Date(2026, 11, 24, 12),
    resolveHost: async () => ["1.1.1.1"], search: { search: async () => hits },
    fetchImpl: async (url) => new Response(`云桥画展在东馆，${String(url)}。${"云桥画展从早到晚都开放，凑够字数。".repeat(4)}`, { headers: { "content-type": "text/plain" } }),
  };
}
const check = async (body: string) => {
  const run = await runCheck({ jobId: "j_1", query: "云桥画展的地点", today: TODAY, target: null }, deps({ outcome: "weak", timeChange: null, body }));
  return run.ok ? [run.output.body, run.sources.map((item) => item.id)] : "没查成";
};

describe("P-70 来源编号", () => {
  it("AC-12: 规则里要编号的，例子也带编号", () => {
    expect(CHECK_ROLE).toContain("办完[s1]，第十七届开票时间还没公布[s2]。");
    expect(NUMBER_ROLE).toContain("例如 s1");
  });

  it("AC-12: 编号写得不标准的改好再核对；对不上的、没写的照旧不通过", async () => {
    for (const mark of ["[1]", "【s1】", "[S1]", "(s1)"]) expect([mark, await check(`在东馆${mark}`)]).toEqual([mark, ["在东馆[s1]", ["s1"]]]);
    expect(await check("在东馆[s1, s2]")).toEqual(["在东馆[s1][s2]", ["s1", "s2"]]);
    expect(await check("在东馆[9]")).toBe("没查成");
    expect(await check("在东馆")).toBe("没查成");
  });

  it("AC-12: 资料和清单的编号也一样，提示词里有写法的例子", async () => {
    const brief = { jobId: "j_1", query: "云桥画展的地点", today: TODAY, todo: { title: "看画展", date: "2026-12-27", time: null }, goalContext: [] };
    const recent = (sourceIds: string[], text = "在东馆") => ({ recent: [{ text, sourceIds, needsDecision: false }], questions: [] });
    const good = deps(recent(["[S1]", "2"], "在东馆[1]"));
    const run = await runBrief(brief, good);
    expect(run.ok && run.output.recent[0]).toMatchObject({ text: "在东馆[s1]", sourceIds: ["s1", "s2"] });
    expect(good.model.requests[0]?.system).toContain('例如 ["s1"]');
    expect((await runBrief(brief, deps(recent(["来源一"])))).ok).toBe(false);
    const list = { jobId: "j_1", query: "云桥画展的地点", today: TODAY, goal: { title: "看展", deadline: null }, goalContext: [] };
    const listed = deps({ items: [{ title: "东馆", meta: "", sourceId: "[1]" }] });
    const found = await runList(list, listed);
    expect(found.ok && found.output.items[0]?.sourceId).toBe("s1");
    expect(listed.model.requests[0]?.system).toContain("例如 sourceId 填 s1");
    expect((await runList(list, deps({ items: [{ title: "东馆", meta: "", sourceId: "9" }] }))).ok).toBe(false);
  });

  it("AC-12: 先问便宜的那次：写成 [1] 的不换大模型重答，没写编号的才换；盯数字的一条都对不上原文才换", async () => {
    const problems = async (run: (deps: PipelineDeps) => Promise<unknown>, answers: unknown[], enough = true): Promise<(string | null | undefined)[]> => {
      const base = deps(null);
      const seen: (string | null | undefined)[] = [];
      const wrap = (answer: unknown): string => JSON.stringify({ answer, enough, nextQuery: null });
      await run({ ...base, model: { complete(request) {
        const judge = (text: string) => request.check?.({ text, toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } });
        for (const answer of answers) seen.push(judge(wrap(answer)));
        return Promise.resolve({ text: wrap(answers[0]), toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } });
      } } });
      return seen;
    };
    const said = (body: string) => ({ outcome: "weak", timeChange: null, body });
    const input = { jobId: "j_1", query: "云桥画展的地点", today: TODAY, target: null };
    expect(await problems((one) => runCheck(input, one), [said("在东馆[1]"), said("在东馆"), said("在东馆[9]")])).toEqual([null, "source_mismatch", "source_mismatch"]);
    const rule = numberRuleOf("云桥画展门票价格，下跌");
    if (rule === null) throw new Error("没认出来");
    const read = (value: string) => ({ readings: [{ value, unit: "元", basis: "票价", date: null, sourceId: "1" }] });
    const priced = (one: PipelineDeps) => runNumberCheck({ ...input, number: { rule, known: [] } }, { ...one, fetchImpl: async () => new Response(`云桥画展门票价格 80 元。${"云桥画展从早到晚都开放，凑够字数。".repeat(4)}`, { headers: { "content-type": "text/plain" } }) });
    expect(await problems(priced, [read("80"), read("75"), { readings: [] }])).toEqual([null, "source_mismatch", null]);
  });
});
