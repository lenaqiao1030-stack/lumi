import { describe, expect, it, vi } from "vitest";
import { CloudDbError, createMemoryDb, type CloudDb, type UsageAudit, type UsageReservationRequest } from "../../src/cloud/db.js";
import { createSteadyDb } from "../../src/cloud/steady-db.js";

const CODE = "s".repeat(32);
const FAST = { retryMs: [5], graceMs: 5, reserveWaitsMs: [1, 1] };
const INPUT: UsageReservationRequest = {
  day: "2026-12-24", idempotencyKey: "one", visitorId: null, scope: "interactive", kind: "model", taskKey: "t", reservedTokens: 10,
  globalLimit: 1_000, visitorLimit: 1_000, backgroundLimit: 1_000, expiresAt: "2027-01-01T00:00:00Z",
};
const AUDIT: UsageAudit = {
  actualTokens: 3, providerInputTokens: 2, providerOutputTokens: 1, providerCachedInputTokens: null, searchRequests: 0, resultCount: 0,
  requestBytes: 1, responseBytes: 1, basis: "provider_usage",
};
const offline = (): CloudDbError => new CloudDbError("x", 0);

/** 前 times 次出错；after 是数据库做完了、只是回话丢了 */
function flaky<Args extends unknown[], T>(real: (...args: Args) => Promise<T>, times: number, after = false) {
  let count = 0;
  return vi.fn(async (...args: Args): Promise<T> => {
    count += 1;
    if (count > times) return real(...args);
    if (after) await real(...args);
    throw offline();
  });
}

async function setup() {
  const real = createMemoryDb([{ code: CODE, maxVisitors: 1, messagesPerVisitor: 5 }]);
  const id = (await real.joinInvite({ code: CODE, tokenHash: "t", recoveryHash: "r", claimHash: "c" })) ?? "";
  const left = async (): Promise<number> => (await real.usageStatus("2026-12-24", null, 1_000, 1_000, 1_000)).globalRemaining;
  return { real, id, left, used: async () => (await real.findVisitor("t"))?.messagesUsed };
}

describe("P-61 记账不挡回答，也不丢", () => {
  it("AC-5: 确认句数、结算时数据库断了：调用的人不等也不出错，后台重试到成功，只算一次", async () => {
    const { real, id, left, used } = await setup();
    const lines: string[] = [];
    const db = createSteadyDb({ ...real, commitMessage: flaky(real.commitMessage, 4, true), settleUsage: flaky(real.settleUsage, 4, true) }, { ...FAST, log: (line) => lines.push(line) });
    await db.reserveMessage(id, "chat:1", INPUT.expiresAt);
    const held = await db.reserveUsage(INPUT);
    await db.commitMessage(id, "chat:1");
    await db.settleUsage(held.reservationId ?? "", AUDIT);
    expect(await db.settled(2_000)).toBe(true);
    expect([await used(), await left()]).toEqual([1, 997]);
    expect(lines).toContain('{"event":"bookkeeping_delayed","action":"settle_usage","status":0}');
    expect(lines).toContain('{"event":"bookkeeping_recovered","action":"settle_usage","tries":5}');
  });

  it("AC-5: 确认还没写进去时又来释放：按先后写，已经答了的那句不会被还回去", async () => {
    const { real, id, used } = await setup();
    const db = createSteadyDb({ ...real, commitMessage: flaky(real.commitMessage, 3) }, FAST);
    await db.reserveMessage(id, "chat:1", INPUT.expiresAt);
    await db.commitMessage(id, "chat:1");
    await db.releaseMessage(id, "chat:1");
    await db.settled(2_000);
    expect(await used()).toBe(1);
  });

  it("AC-5: 占钱成功但回话丢了：同一个编号再问，只占一笔", async () => {
    const { real, left } = await setup();
    const reserveUsage = flaky(real.reserveUsage, 1, true);
    const found = await createSteadyDb({ ...real, reserveUsage }, FAST).reserveUsage(INPUT);
    expect(found.state).toBe("reserved");
    expect(reserveUsage).toHaveBeenCalledTimes(2);
    expect(await left()).toBe(990);
  });

  it("AC-5: 占钱一直连不上就报错；可能占上的那笔，数据库好了以后退掉", async () => {
    const { real, left } = await setup();
    const db = createSteadyDb({ ...real, reserveUsage: flaky(real.reserveUsage, 4, true) }, FAST);
    await expect(db.reserveUsage(INPUT)).rejects.toBeInstanceOf(CloudDbError);
    expect(await left()).toBe(990);
    expect(await db.settled(2_000)).toBe(true);
    expect(await left()).toBe(1_000);
  });

  it("AC-5: 数据库明确说不行的不会一直试；没写完时如实返回 false", async () => {
    const { real } = await setup();
    const refused = vi.fn<CloudDb["settleUsage"]>(async () => { throw new CloudDbError("x", 400); });
    const db = createSteadyDb({ ...real, settleUsage: refused }, { ...FAST, retryMs: [1] });
    await db.settleUsage("a", AUDIT);
    expect(await db.settled(2_000)).toBe(true);
    expect(refused).toHaveBeenCalledTimes(10);
    const down = createSteadyDb({ ...real, settleUsage: async () => { throw offline(); } }, FAST);
    await down.settleUsage("a", AUDIT);
    expect(await down.settled(30)).toBe(false);
  });
});
