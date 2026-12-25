import { describe, expect, it } from "vitest";
import type { ModelClient, ReplyProblem } from "../../src/agent/index.js";
import { runCheck, type CheckJobInput, type CheckRun } from "../../src/assistant/check.js";
import { testRules } from "../helpers/harness-test-kit.js";
import { html, kit, PAGE, requestSize } from "../helpers/recheck-kit.js";

const URL_A = "https://race.example/a";
const usage = { inputTokens: 1, outputTokens: 1 };
const todo = { kind: "todo" as const, title: "资格赛", date: "2026-12-20", time: "10:00" };
const others = [{ id: "t_final0000001", title: "决赛", date: "2026-12-27", time: "10:00" }];
type Answer = Record<string, unknown>;

/** 依次给出几份回答；代码说对不上就换下一份，和线上先问便宜的那家一样 */
function asking(answers: readonly Answer[], lean: boolean) {
  const problems: (ReplyProblem | null)[] = [];
  const model: ModelClient = {
    async complete(request) {
      const say = (text: string) => ({ text, toolCalls: [], usage });
      if (request.system.includes("研究员")) {
        const read = request.messages.some((message) => message.role === "tool");
        return read ? say("查完了") : { ...say(""), toolCalls: [{ id: "f1", name: "web_fetch", input: { url: URL_A } }] };
      }
      let last = say("");
      for (const answer of answers) {
        last = say(JSON.stringify(lean && request.system.includes("nextQuery") ? { answer, enough: true, nextQuery: null } : answer));
        const problem = request.check?.(last) ?? null;
        problems.push(problem);
        if (problem === null) break;
      }
      return last;
    },
  };
  return { model, problems };
}

async function check(text: string, answers: readonly Answer[], lean = true, input: Partial<CheckJobInput> = {}): Promise<{ run: CheckRun; problems: (ReplyProblem | null)[] }> {
  const { model, problems } = asking(answers, lean);
  const run = await runCheck({ jobId: "j_1", query: "城市杯赛程安排", today: "2026-12-16", target: todo, others, ...input }, {
    model, lean, rules: testRules(), trace: () => {}, now: () => new Date(2026, 11, 16, 9), resolveHost: async () => ["93.184.216.34"],
    search: { search: async () => [{ title: "城市杯赛程安排", url: URL_A, snippet: "城市杯赛程" }] },
    fetchImpl: async () => new Response(`城市杯赛程安排：${text}\n${"现场有存包处，请提前到场。".repeat(8)}`, { headers: { "content-type": "text/plain" } }),
  });
  return { run, problems };
}
const moved = (date: string, more: { todo: number; date: string }[] = []): Answer => ({
  outcome: "relevant", timeChange: { date, time: "15:00" }, body: "两场都改期了[s1]", ...(more.length === 0 ? {} : { moreChanges: more.map((item) => ({ ...item, time: null })) }),
});

describe("P-78 提议的新日期要在网页里找得到", () => {
  it.each([["线上的查法", true], ["一步步查", false]])("AC-18: %s：第一次的日期原文里没有，换一家重答；重答的对了就用它", async (_name, lean) => {
    const { run, problems } = await check("资格赛改到12月22日", [moved("2026-12-23"), moved("2026-12-22")], lean);
    expect(problems).toEqual(["source_mismatch", null]);
    expect(run).toMatchObject({ ok: true, output: { timeChange: { date: "2026-12-22", time: "15:00" } } });
  });

  it.each([["线上的查法", true], ["一步步查", false]])("AC-18: %s：最后还是找不到，只去掉那一处，结论和别的改期照留", async (_name, lean) => {
    const text = "资格赛改到12月22日，决赛改到30日";
    const first = await check(text, [moved("2026-12-23", [{ todo: 1, date: "2026-12-30" }])], lean);
    expect(first.run).toMatchObject({ ok: true, output: { outcome: "relevant", timeChange: null, body: expect.stringContaining("两场都改期了"), moreChanges: [{ todo: 1, date: "2026-12-30" }] }, sources: [{ id: "s1" }] });
    const second = await check(text, [moved("2026-12-22", [{ todo: 1, date: "2026-12-31" }, { todo: 1, date: "2026-12-30" }])], lean);
    expect(second.run).toMatchObject({ ok: true, output: { timeChange: { date: "2026-12-22" }, moreChanges: [{ todo: 1, date: "2026-12-30" }] } });
  });

  it("AC-18: 找得到就不多问；几点对不上不管；只写了「下周一」的当没找到", async () => {
    const right = await check("资格赛改到12月22日10:00", [moved("2026-12-22")]);
    expect(right.problems).toEqual([null]);
    expect(right.run).toMatchObject({ output: { timeChange: { date: "2026-12-22", time: "15:00" } } });
    expect((await check("资格赛改到下周一", [moved("2026-12-21")])).run).toMatchObject({ ok: true, output: { timeChange: null, body: "两场都改期了[s1]" } });
  });

  it("AC-18: 网页变了、复查比对的那条路也一样", async () => {
    const own = kit();
    await own.run(0);
    own.pages.set(PAGE, html("时间：2027年1月10日 19:30", "地点：滨江公园东门"));
    const said = (date: string): string => JSON.stringify({ outcome: "relevant", timeChange: { date, time: "19:30" }, body: "夜骑改期了[s1]", moreChanges: [{ todo: 1, date: "2027-01-10", time: null }] });
    own.answer = () => said("2027-01-12");
    expect(await own.run(1)).toMatchObject({ ok: true, output: { outcome: "relevant", timeChange: null, body: "夜骑改期了[s1]", moreChanges: [{ todo: 1, date: "2027-01-10" }] }, sources: [{ url: PAGE }] });
    const [request] = own.asked();
    const reply = (date: string) => request?.check?.({ text: said(date), toolCalls: [], usage });
    expect([reply("2027-01-12"), reply("2027-01-10")]).toEqual(["source_mismatch", null]);
    // 去掉了提议也算查成：同样的变化第二天不再问
    await own.run(2);
    expect(own.asked()).toHaveLength(1);
  });
});

describe("P-78 复查时能带的原文", () => {
  /** 每页前后都大改时，那次请求里每页每边放了多少字 */
  async function room(pages: number, siblings = 0): Promise<number> {
    const own = kit();
    const urls = Array.from({ length: pages }, (_, index) => `https://ride.example.com/night-${String(index)}`);
    const body = (month: number): string => html(...Array.from({ length: 80 }, (_, index) => `第 ${String(index)} 场夜骑改到 ${String(month)}月${String((index % 28) + 1)}日，地点在城市东门的${"长".repeat(60)}`));
    own.pages = new Map(urls.map((url) => [url, body(1)]));
    await own.run(0);
    for (const url of urls) own.pages.set(url, body(2));
    await own.run(1, siblings === 0 ? {} : { others: Array.from({ length: siblings }, (_, index) => ({ id: `t_other00000${String(index)}`, title: `去城市夜骑第${String(index + 2)}站集合`, date: "2027-01-12", time: "19:30" })) });
    const [request] = own.asked();
    if (request === undefined) throw new Error("没有问模型");
    expect(requestSize(request)).toBeLessThanOrEqual(9_216);
    return Math.max(...[...String(request.messages[0]?.content).matchAll(/现在：\n([\s\S]*?)<\/material>/g)].map((match) => (match[1] ?? "").replace(/\n/g, "").length));
  }

  it("AC-20: 提示词长了以后，每页前后各能放的字数不比原来少", async () => {
    const got = [await room(1), await room(2), await room(3), await room(5), await room(3, 4)];
    const [one = 0, two = 0, three = 0, five = 0, busy = 0] = got;
    expect(one).toBeGreaterThanOrEqual(614);
    expect(two).toBeGreaterThanOrEqual(313);
    expect(three).toBeGreaterThanOrEqual(200);
    expect(five).toBeGreaterThanOrEqual(102);
    expect(busy).toBeGreaterThanOrEqual(160);
  });
});
