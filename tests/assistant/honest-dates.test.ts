import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { runChat } from "../../src/assistant/chat.js";
import { runCheck } from "../../src/assistant/check.js";
import { runBrief, runList } from "../../src/assistant/material.js";
import { todayLine } from "../../src/assistant/today.js";
import { ModelHttpError } from "../../src/model/openai-compatible.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { BRIEF_URL, validBriefJson } from "../helpers/brief-harness.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { baseResearchDeps, fetchTool, textStep } from "../helpers/harness-test-kit.js";
import { kit, MOVED, PAGE } from "../helpers/recheck-kit.js";

/** 任务里的今天，和测试时钟（12月11日）故意不同 */
const TODAY = "2026-12-24";
const LINE = "今天是 2026-12-24(星期四)。";
const RULES = ["先拿查到的日期和今天比", "写明是哪一年、已经结束", "没有就写还没公布", "不是今年的日期一律带年份"];

/** 研究员读一页，再由写作模型写；返回写作模型收到的请求 */
async function written(answer: string, run: (deps: ReturnType<typeof baseResearchDeps>) => Promise<{ ok: boolean }>) {
  const model = new FakeModelClient([fetchTool("f1", BRIEF_URL), textStep("读完了"), textStep(answer)]);
  expect((await run(baseResearchDeps({ model }))).ok).toBe(true);
  const request = model.requests[2];
  return { system: request?.system ?? "", user: String(request?.messages[0]?.content) };
}

const check = () => written('{"outcome":"no_change","timeChange":null,"body":null}', (deps) => runCheck({ jobId: "j_a", query: "电影节开票时间", today: TODAY, target: null }, deps));
const brief = () => written(validBriefJson(), (deps) => runBrief({ jobId: "j_b", query: "电影节", today: TODAY, todo: { title: "看电影节", date: "2027-04-10", time: null }, goalContext: [] }, deps));
const list = () => written('{"items":[]}', (deps) => runList({ jobId: "j_c", query: "电影节", today: TODAY, goal: { title: "看十部电影", deadline: null }, goalContext: [] }, deps));

describe("P-59 过去的事不写成将要发生", () => {
  it("AC-1: 星期从日期算，不看服务器时钟", () => {
    expect([todayLine(TODAY), todayLine("2026-12-27"), todayLine("2027-01-01")]).toEqual([LINE, "今天是 2026-12-27(星期日)。", "今天是 2027-01-01(星期五)。"]);
  });

  it.each([["追踪结论", check], ["事前资料", brief], ["目标清单", list]])("AC-1: %s写的时候知道今天几号，也有过去日期的规则", async (_name, run) => {
    const { system, user } = await run();
    expect(user).toContain(LINE);
    for (const rule of RULES) expect(system).toContain(rule);
  });

  it("AC-1: 网页变化后的复查用同样的日期和规则，请求仍在上限以内", async () => {
    const live = kit();
    await live.run(0);
    live.pages.set(PAGE, MOVED);
    await live.run(4);
    const [request] = live.asked();
    expect(String(request?.messages[0]?.content)).toContain(LINE);
    for (const rule of RULES) expect(request?.system).toContain(rule);
    expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThan(8_192);
  });

  it("AC-1: 一句话先写结论、40 字以内，不写次要条件；最近两周从今天算，没有就直说", async () => {
    const { system } = await check();
    expect(system).toContain("先写结论，40 字以内");
    expect(system).toContain("怎么登记、在哪买这类次要条件不写");
    expect(system).toContain("第十六届已在2026年4月办完[s1]，第十七届开票时间还没公布[s2]。");
    expect(system).toContain("新日期已经过去的不填");
    const about = (await brief()).system;
    expect(about).toContain("从今天往前数 14 天，更早的不放");
    expect(about).toContain("最近两周没有查到新动态");
  });
});

const input: Parameters<typeof runChat>[0] = {
  jobId: "j_d", today: TODAY, weekday: "周四", text: "帮我盯着国内油价下一次什么时候调整", aboutYou: "", memory: [], history: [], goals: [], todos: [], entry: null,
};
const deps = (model: ModelClient) => ({ model, rules: DEFAULT_RULES, trace: () => {}, now: () => new Date(2026, 11, 24, 9) });

describe("P-59 用户要求盯的不挑话题", () => {
  it("AC-4: 提示词写清：限制只管 Lumi 自己加的，用户开口的照常给追踪卡，不给建议", async () => {
    const model = new FakeModelClient([textStep('{"reply":"好","intent":"answer","card":null}')]);
    await runChat(input, deps(model));
    const system = model.requests[0]?.system ?? "";
    expect(system).toContain("用户自己开口要盯的不挑话题：油价、金价、机票降价、某个药的进展都照常给追踪卡");
    expect(system).toContain("不给买卖、投资、用药的建议");
    expect(system).toContain("用户没说要盯时，健康、钱、感情相关的不写进 watchQuery 和 withGoalWatch");
    expect(system).toContain("和健康、钱、感情有关的不填 autoWatch，改给追踪卡");
    expect(system).not.toContain("健康、钱、感情相关不写。");
    expect((await check()).system).toContain("不给买卖、投资、用药的建议");
  });
});

describe("P-59 模型那边太忙", () => {
  it.each([
    ["429", new ModelHttpError("x", 429, "engine_overloaded_error"), true],
    ["503", new ModelHttpError("x", 503), true],
    ["账户没钱的 429", new ModelHttpError("x", 429, "exceeded_current_quota_error"), undefined],
    ["500", new ModelHttpError("x", 500), undefined],
    ["文字里写着 429 的别的错误", new Error("模型接口返回 429"), undefined],
  ])("AC-10: %s 按错误类型判断", async (_name, error, busy) => {
    const run = await runChat(input, deps({ complete: async () => { throw error; } }));
    expect(run).toMatchObject({ ok: false });
    expect("busy" in run ? run.busy : undefined).toBe(busy);
  });
});
