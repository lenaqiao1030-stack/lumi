import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { CloudClient, memoryDb, withCloud } from "../helpers/cloud-harness.js";
import { makeActiveWatch } from "../helpers/watch-check-harness.js";
import { withoutMore } from "../helpers/without-more.js";

/**
 * 开关关着时（LUMI_NUMBER_EVERY_DAYS 不填），搜几次、问几次、提示词和没有 P-70 时一样。
 * BEFORE 是同一份测试在 P-70 之前的提交（part-37）上跑出来的。
 */
const BEFORE = {
  // 每天 [搜几次, 问几次]：第一天查；网页没变不问；变了问一次
  gold: { days: [[1, 1], [0, 0], [0, 1]], prompts: "b212981eb48365e8cb551b7ab4f22745" },
  fare: { days: [[1, 1], [0, 0], [0, 0]], prompts: "839034851362bd67fcb49231b7b9a0ab" },
  // 模型说不够、又没给下一句
  unsure: { days: [[1, 1], [0, 0], [0, 0]], prompts: "839034851362bd67fcb49231b7b9a0ab" },
  chat: { calls: 1, prompts: "8a24c5bfa91ed161231ccd60730ab628" },
};

const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);
/** 关着也一直有的几样：发布日期、材料旧了怎么写、来源编号的例子；P-78 的「不止一处改期」。去掉它们再比 */
const plain = (text: string): string => withoutMore(text)
  .replace(/\n每份材料第一行是网页的发布日期[^\n]*/g, "")
  .replace(/\n用户问的是现在怎么样[^\n]*\n[^\n]*\n[^\n]*/g, "")
  .replace(/发布日期：[^\n]*\n/g, "")
  .replace("办完[s1]，第十七届开票时间还没公布[s2]。", "办完，第十七届开票时间还没公布。");

interface Look { query: string; page: (day: number) => string; published: string; enough: boolean }

async function watch({ query, page, published, enough }: Look, numberEveryDays?: number): Promise<{ days: number[][]; prompts: string }> {
  let now = new Date(2026, 11, 21, 10);
  let searches = 0;
  const prompts: string[] = [];
  const model: ModelClient = { async complete(request) {
    const user = request.messages.map((message) => message.content).join("\n");
    prompts.push(plain(`${request.system}\n${user}`));
    const answer = request.system.includes('"readings"') ? { readings: [] } : { outcome: "relevant", timeChange: null, body: "查到一条说法[s1]" };
    return { text: JSON.stringify(request.system.includes('"nextQuery"') ? { answer, enough, nextQuery: null } : answer), toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
  } };
  const db = memoryDb(5, 5, () => now);
  const days: number[][] = [];
  await withCloud(async (fixture) => {
    await new CloudClient(fixture.port).join();
    const [id = ""] = await db.recentVisitors("");
    const item = makeActiveWatch({ query, createdAt: new Date(2026, 11, 20, 10).toISOString() });
    await db.saveFiles(id, new Map([["data/watches.json", JSON.stringify({ version: 1, items: [item] })]]));
    for (const day of [22, 23, 24]) {
      now = new Date(2026, 11, day, 9, 5);
      const before = [searches, prompts.length];
      await fixture.round.tick();
      days.push([searches - (before[0] ?? 0), prompts.length - (before[1] ?? 0)]);
    }
  }, {
    db, model, now: () => now, leanResearch: true, numberEveryDays,
    recheck: { searchEveryDays: 3, outOfBudget: () => false },
    search: { search: async () => {
      searches += 1;
      return [1, searches + 1].map((n) => ({ title: `${query} 公告`, url: `https://demo.example/page-${String(n)}`, snippet: query, publishedAt: published }));
    } },
    fetchImpl: async () => new Response(`${page(now.getDate())}\n${"这里是一段和别的事有关的介绍，凑够字数。".repeat(3)}`, { headers: { "content-type": "text/plain" } }),
  });
  return { days, prompts: hash(prompts.join("\n\n")) };
}

const GOLD: Look = { query: "国际金价，下跌", published: "2026-12-10", enough: true, page: (day) => `国际金价今日报 ${day < 24 ? "1012" : "998"} 元/克。` };
const FARE: Look = { query: "云桥地铁票价有没有调整", published: "2026-08-01", enough: true, page: () => "云桥地铁票价调整方案还在征求意见。" };

async function say(numberEveryDays?: number): Promise<{ calls: number; prompts: string }> {
  const prompts: string[] = [];
  await withCloud(async ({ visitor }) => {
    const client = visitor();
    await client.join();
    await client.say("金价跌了告诉我");
    await client.waitChat(/确认后就盯/);
  }, { numberEveryDays, model: { async complete(request) {
    prompts.push(`${request.system}\n${request.messages.map((message) => message.content).join("\n")}`);
    return { text: JSON.stringify({ reply: "确认后就盯。", intent: "answer", card: null }), toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
  } } });
  return { calls: prompts.length, prompts: hash(prompts.join("\n\n")) };
}

describe("P-70 开关关着时", () => {
  it("AC-15: 盯金价、问有没有调整、说一句话：搜几次、问几次、提示词都和没有 P-70 时一样", async () => {
    const [gold, fare, unsure, chat] = await Promise.all([watch(GOLD), watch(FARE), watch({ ...FARE, enough: false }), say()]);
    expect({ gold, fare, unsure, chat }).toEqual(BEFORE);
  });

  it("AC-15: 打开以后才多：金价每天重搜，材料太旧再查一轮，提示词多一行", async () => {
    const [gold, fare, chat] = await Promise.all([watch(GOLD, 1), watch(FARE, 1), say(1)]);
    expect(gold.days.every(([searches = 0, calls = 0]) => searches > 0 && calls > 0)).toBe(true);
    expect(fare.days[0]).toEqual([2, 2]);
    expect(chat.prompts).not.toBe(BEFORE.chat.prompts);
  });
});
