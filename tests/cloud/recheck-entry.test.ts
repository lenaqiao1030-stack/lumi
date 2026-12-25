import { describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { createBudget } from "../../src/cloud/budget.js";
import { createMemoryDb, type CloudDb, type JoinInviteInput, type UsageReservationRequest } from "../../src/cloud/db.js";
import { PAGE_ADDED, PAGE_CHANGED } from "../../src/assistant/recheck/index.js";
import { listWatchRecords } from "../../src/pa/watch-view.js";
import { formOf, memoryDb, NOW, pendingCard, withCloud, type CloudFixture } from "../helpers/cloud-harness.js";
import { makeActiveWatch, makeFailedRun } from "../helpers/watch-check-harness.js";

const NOTES = "data/pages.json";

function watched(): { db: CloudDb; files: () => Promise<Map<string, string>> } {
  const db = memoryDb();
  let id = "";
  const join = db.joinInvite.bind(db) as (input: JoinInviteInput) => Promise<string | null>;
  db.joinInvite = async (input: JoinInviteInput | string) => {
    id = (await join(input as JoinInviteInput)) ?? "";
    return id;
  };
  return { db, files: () => db.loadFiles(id) };
}

async function track({ visitor }: CloudFixture, files: () => Promise<Map<string, string>>): Promise<ReturnType<CloudFixture["visitor"]>> {
  const client = visitor();
  await client.join();
  await client.say("12月30日前报名开发者大会");
  const page = await client.waitChat(/\/cards\/c_[a-z0-9]{12}\/confirm/);
  await client.post(pendingCard(page), formOf(page, pendingCard(page)));
  await vi.waitFor(async () => expect((await files()).get("data/runs.json")).toContain('"status": "ok"'), 5_000);
  return client;
}

describe("P-52 真实入口", () => {
  it("AC-9: 第一次查完，网页记录存进这位访客自己的数据；停止追踪后一起删掉", async () => {
    const own = watched();
    await withCloud(async (fixture) => {
      const client = await track(fixture, own.files);
      await fixture.handler.close();
      const saved = (await own.files()).get(NOTES) ?? "";
      expect(saved).toContain('"digest"');
      const watches = await client.get("/watches");
      const action = /action="(\/watches\/w_[a-z0-9]{12}\/(?:stop|remove))"/.exec(watches.body)?.[1] ?? "";
      expect((await client.post(action, { ...formOf(watches.body, action), ret: "/watches" })).status).toBe(303);
      await fixture.handler.close();
      expect((await own.files()).get(NOTES)).not.toContain('"digest"');
    }, { db: own.db, recheck: { outOfBudget: () => false } });
  });

  it("AC-7: 只比对过、没有判断过的，记录上写「有变化」，不写相关还是不相关", () => {
    const watch = makeActiveWatch();
    const run = { ...makeFailedRun(watch.id), status: "ok" as const, outcome: "weak" as const };
    const tag = (body: string): string | undefined => listWatchRecords([watch], [{ ...run, body }])[0]?.tag;
    expect([tag(`${PAGE_CHANGED}[s1]`), tag(`${PAGE_ADDED}[s1]`), tag("场地加了指示牌[s1]")]).toEqual(["有变化", "有变化", "可能有关"]);
  });

  it("AC-10: 没打开这条路时（演示版、本地版）不存网页记录，照旧完整研究", async () => {
    const own = watched();
    await withCloud(async (fixture) => {
      await track(fixture, own.files);
      await fixture.handler.close();
      const files = await own.files();
      expect(files.get("data/runs.json")).toContain('"status": "ok"');
      expect(files.has(NOTES)).toBe(false);
    }, { db: own.db });
  });

  it("AC-4: 说好了更小的输出上限，就只按这么多预留和放行；没说的照旧", async () => {
    const db = createMemoryDb([]);
    const held: UsageReservationRequest[] = [];
    const reserve = db.reserveUsage.bind(db);
    db.reserveUsage = async (input) => {
      held.push(input);
      return reserve(input);
    };
    const rate = { modelId: "m", cacheTtl: null, inputMicrosPerMillion: 13_000_000, outputMicrosPerMillion: 68_000_000, cachedInputMicrosPerMillion: 1_300_000, cacheWriteMicrosPerMillion: 13_000_000 };
    const budget = createBudget({ db, dailyTokens: 1_000_000, modelMaxOutputTokens: 8_192, moneyCostPolicy: { id: "test-price", models: { original: rate }, searchMaxMicros: 30_000 }, now: () => NOW });
    const caps: (number | undefined)[] = [];
    const raw: ModelClient = {
      requestBytes: () => 7_000,
      async complete(request) {
        caps.push(request.maxOutputTokens);
        return { text: "好", toolCalls: [], usage: { inputTokens: 3_000, outputTokens: 200 } };
      },
    };
    const model = budget.wrapModelAttempt("6b5bd1b4-0000-4000-8000-000000000001", "interactive", "original", raw, { modelId: "m" });
    const request = { system: "", messages: [], tools: [], signal: new AbortController().signal };
    await model.complete({ ...request, maxOutputTokens: 2_000 });
    await model.complete({ ...request, maxOutputTokens: 99_999 });
    await model.complete(request);
    expect(caps).toEqual([2_000, 8_192, 8_192]);
    expect(held.map((item) => item.reservedTokens)).toEqual([5_500, 24_577, 24_577]);
    expect(held.map((item) => item.reservedCostMicros)).toEqual([181_500, 602_556, 602_556]);
  });
});
