import { describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import type { ResearchStats } from "../../src/assistant/harness/index.js";
import { createDemoModel } from "../../src/demo/model.js";
import { localDate } from "../../src/pa/clock.js";
import { formOf, NOW, pendingCard, withCloud } from "../helpers/cloud-harness.js";

/** 演示的假模型不会写「够不够」，这里替它补上 */
function judging(): ModelClient {
  const demo = createDemoModel({ today: () => localDate(NOW) });
  return {
    async complete(request) {
      const response = await demo.complete(request);
      if (!request.system.includes('"nextQuery"')) return response;
      return { ...response, text: JSON.stringify({ answer: JSON.parse(response.text) as unknown, enough: true, nextQuery: null }) };
    },
  };
}

async function firstCheck(leanResearch: boolean): Promise<{ done: ResearchStats[]; page: string }> {
  const done: ResearchStats[] = [];
  let page = "";
  await withCloud(async ({ visitor }) => {
    const client = visitor();
    await client.join();
    await client.say("12月30日前报名开发者大会");
    const chat = await client.waitChat(/\/cards\/c_[a-z0-9]{12}\/confirm/);
    await client.post(pendingCard(chat), formOf(chat, pendingCard(chat)));
    await vi.waitFor(() => expect(done.some((stats) => stats.task === "check")).toBe(true), 5_000);
    page = await client.waitChat(/查过 \d+ 个网页|看了 \d+ 个网页|\d+ 个网页/);
  }, { model: judging(), leanResearch, onResearchDone: (stats) => done.push(stats) });
  return { done, page };
}

describe("P-72 真实版入口", () => {
  it("AC-1: 对话里确认以后第一次查，只问一次模型、搜一次，页面照旧写看了几个网页", async () => {
    const { done, page } = await firstCheck(true);
    expect(done.find((stats) => stats.task === "check")).toMatchObject({ method: "lean", ok: true, rounds: 1, searches: 1, modelCalls: 1 });
    expect(page).not.toContain("没查成");
  });

  it("AC-6: 关掉以后同一件事照原来的一步步查", async () => {
    const { done } = await firstCheck(false);
    const check = done.find((stats) => stats.task === "check");
    expect(check).toMatchObject({ method: "steps", ok: true });
    expect(check?.modelCalls).toBeGreaterThan(1);
  });
});
