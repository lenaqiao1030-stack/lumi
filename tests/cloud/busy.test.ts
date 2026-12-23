import { describe, expect, it } from "vitest";
import { markIfRejected } from "../../src/billing/call-boundary.js";
import { ModelHttpError } from "../../src/model/openai-compatible.js";
import { NOW, memoryDb, withCloud } from "../helpers/cloud-harness.js";
import type { CloudDb, UsageStatus } from "../../src/cloud/db.js";

const BUSY = "现在人有点多，我没排上。过一会儿再说一遍就好。";
const STUCK = "这句我没想明白，卡住了。";
const TRIAL = "这次试用聊到这里了。看板上的待办和资料照常能看、能改。";
const TODAY = "今天先聊到这里，明天可以接着说。看板上的待办和资料照常能看、能改。";

describe("P-59 模型那边太忙", () => {
  it.each([[429, BUSY, 5], [503, BUSY, 5], [500, STUCK, 4]])("AC-10: %i 用完重试后说「%s」，之后还能说 %i 句", async (status, text, left) => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("帮我盯着大会报名");
      const page = await client.waitChat(new RegExp(text));
      expect(page).not.toContain(text === BUSY ? STUCK : BUSY);
      await client.waitChat(new RegExp(`还能说 ${String(left)} 句`));
    }, { model: { complete: async () => { throw markIfRejected(new ModelHttpError("对方的原话", status)); } } });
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
