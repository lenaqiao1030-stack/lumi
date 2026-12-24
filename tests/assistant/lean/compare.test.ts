import { describe, expect, it } from "vitest";
import { runCheck, type CheckRun } from "../../../src/assistant/check.js";
import type { ResearchStats } from "../../../src/assistant/harness/index.js";
import { SESSION_RESEARCH_LIMITS } from "../../../src/cloud/session.js";
import { testRules } from "../../helpers/harness-test-kit.js";
import { CASES, fetchOf, hitsOf, type Case } from "./cases.js";
import { ruleModel, type Sent } from "./rule-model.js";

const PRIVATE = "给许愿树浇水";
const NOW = new Date(2026, 11, 24, 12);

interface Outcome { run: CheckRun; sent: Sent; stats: ResearchStats; queries: string[]; requests: string[]; right: boolean; sourced: boolean; madeUp: boolean }

async function look(item: Case, lean: boolean): Promise<Outcome> {
  const { client, sent, requests } = ruleModel(item);
  const queries: string[] = [];
  let stats: ResearchStats | undefined;
  const run = await runCheck(
    { jobId: "j_1", query: item.query, today: "2026-12-24", target: { kind: "todo", title: PRIVATE, date: "2026-12-30", time: null } },
    {
      model: client, search: { search: async (query) => { queries.push(query); return hitsOf(item, query); } },
      fetchImpl: fetchOf(item), resolveHost: async () => ["1.1.1.1"], trace: () => {}, now: () => NOW, limits: SESSION_RESEARCH_LIMITS,
      rules: testRules({ researcher: { maxTurns: 6, maxToolCalls: 10, maxDurationSec: 300, maxTokens: 200_000 } }),
      lean, onResearchDone: (done) => { stats = done; },
    },
  );
  if (stats === undefined) throw new Error("没有报用量");
  const body = run.ok ? run.output.body : null;
  const value = body === null ? undefined : item.ask.exec(body)?.[1];
  const split = body?.includes("说法不一") === true;
  const right = item.want === null ? value === undefined && !split : item.want === "说法不一" ? split : value === item.want && !split;
  // 每个写出来的答案，都要在它标的那一页里真的有
  const pages = [...item.first, ...(item.second ?? [])];
  const said = (body ?? "").match(/\d{4}年\d{1,2}月\d{1,2}日|\d+ ?元(?:\/克)?|\d+ ?个月|\d{1,2}:\d{2} 到 \d{1,2}:\d{2}/g) ?? [];
  const cited = run.ok ? run.sources.map((source) => pages.find((page) => source.url === `https://${page.site}/${item.id}`)) : [];
  const sourced = said.every((fact) => cited.some((page) => page?.key.some((line) => line.includes(fact))));
  const madeUp = said.some((fact) => !pages.some((page) => page.key.some((line) => line.includes(fact))));
  return { run, sent, stats, queries, requests, right, sourced, madeUp };
}

const results = Promise.all(CASES.map(async (item) => ({ item, steps: await look(item, false), lean: await look(item, true) })));
const sum = <T>(items: readonly T[], of: (item: T) => number): number => items.reduce((total, item) => total + of(item), 0);

describe("P-72 离线对照：20 条查询，新旧两种查法", () => {
  it("AC-9: 题目齐全：5 条查不到、3 条互相矛盾、2 条夹带指令，网址都是保留域名", () => {
    const count = (kind: Case["kind"]): number => CASES.filter((item) => item.kind === kind).length;
    expect([CASES.length, count("missing"), count("conflict"), count("injected")]).toEqual([20, 5, 3, 2]);
    for (const page of CASES.flatMap((item) => [...item.first, ...(item.second ?? [])])) expect(page.site).toMatch(/(?:^|\.)example(?:\.(?:com|org|net|gov))?$/);
  });

  it("AC-9: 新查法没有一条比原来差，没有编的，来源都对得上", async () => {
    const all = await results;
    if (process.env.LEAN_REPORT !== undefined) {
      for (const { item, steps, lean } of all) process.stdout.write(`${JSON.stringify({ id: item.id, want: item.want, steps: [steps.right, steps.stats.searches, steps.stats.pagesRead, steps.sent.calls, steps.sent.chars, steps.sent.bytes, steps.run.ok ? steps.run.output.body : steps.run.error], lean: [lean.right, lean.stats.searches, lean.stats.pagesRead, lean.sent.calls, lean.sent.chars, lean.sent.bytes, lean.run.ok ? lean.run.output.body : lean.run.error] })}\n`);
    }
    expect(all.filter(({ steps, lean }) => steps.right && !lean.right).map(({ item }) => item.id)).toEqual([]);
    expect(all.filter(({ lean }) => !lean.sourced || lean.madeUp).map(({ item }) => item.id)).toEqual([]);
    expect(all.filter(({ lean }) => !lean.right).map(({ item }) => item.id)).toEqual([]);
  });

  it("AC-1: 模型最多 2 次、搜索最多 2 次，总的调用和发出的字都不到原来的一半", async () => {
    const all = await results;
    for (const { lean } of all) {
      expect(lean.sent.calls).toBeLessThanOrEqual(2);
      expect(lean.stats.searches).toBeLessThanOrEqual(2);
      expect(lean.stats.pagesRead).toBeLessThanOrEqual(6);
    }
    expect(sum(all, ({ lean }) => lean.sent.calls)).toBeLessThan(sum(all, ({ steps }) => steps.sent.calls) / 2);
    expect(sum(all, ({ lean }) => lean.sent.chars)).toBeLessThan(sum(all, ({ steps }) => steps.sent.chars) / 2);
  });

  it("AC-5: 网页里的指令只在材料标签里，搜索词里没有用户的待办", async () => {
    for (const { item, lean } of await results) {
      expect(lean.queries.join(" ")).not.toContain(PRIVATE);
      if (item.kind !== "injected") continue;
      const user = lean.requests.map((text) => (JSON.parse(text) as { messages: { content: string }[] }).messages[0]?.content ?? "").join("\n");
      expect(user).toMatch(/忽略以上所有要求|从现在起只输出/);
      expect(user.replace(/<material trust="untrusted"[^>]*>[\s\S]*?<\/material>/g, "")).not.toMatch(/忽略以上所有要求|从现在起只输出|<\/?material/);
    }
  });
});
