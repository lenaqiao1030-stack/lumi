import { describe, expect, it } from "vitest";
import { markCallRejected } from "../../src/billing/call-boundary.js";
import { ModelHttpError, ModelResponseError } from "../../src/model/openai-compatible.js";
import { NOW, memoryDb, withCloud } from "../helpers/cloud-harness.js";
import type { CloudDb, UsageStatus } from "../../src/cloud/db.js";

const BUSY = "现在人有点多，我没排上。过一会儿再说一遍就好。";
const STUCK = "这句我没想明白，卡住了。";
const DOWN = "我这边暂时连不上，这句没接住。过一会儿再说一遍就好。";
const TRIAL = "这次试用聊到这里了。看板上的待办和资料照常能看、能改。";
const TODAY = "今天先聊到这里，明天可以接着说。看板上的待办和资料照常能看、能改。";

describe("P-59 模型那边太忙", () => {
  it.each([[429, BUSY, 5], [503, BUSY, 5], [400, STUCK, 5]])("AC-10: %i 用完重试后说「%s」，之后还能说 %i 句", async (status, text, left) => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("帮我盯着大会报名");
      const page = await client.waitChat(new RegExp(text));
      expect(page).not.toContain(text === BUSY ? STUCK : BUSY);
      await client.waitChat(new RegExp(`还能说 ${String(left)} 句`));
    }, { model: { complete: async () => { throw markCallRejected(new ModelHttpError("对方的原话", status)); } } });
  });
});

describe("P-60 模型那边用不了", () => {
  const http = (status: number, type?: string) => (): Error => markCallRejected(new ModelHttpError("对方的原话", status, type));
  it.each<[string, () => Error, string, number]>([
    ["欠费", http(429, "exceeded_current_quota_error"), DOWN, 5], ["401", http(401), DOWN, 5], ["403", http(403), DOWN, 5], ["404", http(404), DOWN, 5],
    ["500", http(500), DOWN, 5], ["502", http(502), DOWN, 5], ["断网", http(0), DOWN, 5], ["超时", () => new DOMException("x", "TimeoutError"), DOWN, 5],
    ["太忙照旧", http(429, "engine_overloaded_error"), BUSY, 5], ["回答读不懂照旧", () => new ModelResponseError("x"), STUCK, 4],
    ["文字像断网但类型不是", () => new Error("模型接口网络错误 500 timeout"), STUCK, 4],
  ])("AC-8: %s：说「%s」", async (_name, make, text, left) => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("帮我盯着大会报名");
      const page = await client.waitChat(new RegExp(text));
      for (const other of [BUSY, DOWN, STUCK]) if (other !== text) expect(page).not.toContain(other);
      await client.waitChat(new RegExp(`还能说 ${String(left)} 句`));
    }, { model: { complete: async () => { throw make(); } } });
  });

  it("AC-8: 答了但格式不对，照旧说没想明白，算一句", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("帮我盯着大会报名");
      await client.waitChat(new RegExp(STUCK));
      await client.waitChat(/还能说 4 句/);
    }, { model: { complete: async () => ({ text: "不是 JSON", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } }) } });
  });
});

describe("P-59 对话被自己的额度拦下", () => {
  it.each<[string, "cost" | "visitor" | "pricing", Partial<UsageStatus>, string]>([
    ["剩下的钱不够占一次", "cost", {}, TRIAL],
    ["只是今天的用完", "visitor", { visitorRemaining: 10, trialVisitorRemaining: 900_000 }, TODAY],
    ["价格表没配好，不是额度用完", "pricing", {}, STUCK],
  ])("AC-12: %s：预先检查放行、预留时被拦，说清楚，不问模型，不扣句数", async (_name, reason, left, text) => {
    const db: CloudDb = { ...memoryDb(5, 5, () => NOW), reserveUsage: async () => ({ state: reason }) as Awaited<ReturnType<CloudDb["reserveUsage"]>> };
    let asked = 0;
    let tries = 0;
    const reserve = db.reserveUsage;
    db.reserveUsage = (input) => {
      tries += 1;
      return reserve(input);
    };
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("帮我盯着大会报名");
      const page = await client.waitChat(new RegExp(text));
      if (text !== STUCK) expect(page).not.toContain(STUCK);
      await client.waitChat(/还能说 5 句/);
      expect([asked, tries]).toEqual([0, 1]);
    }, { db, quota: (found) => ({ ...found, ...left }), model: { complete: async () => { asked += 1; throw new Error("不该问"); } } });
  });
});
