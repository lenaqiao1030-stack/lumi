import { describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { invitePage } from "../../src/cloud/pages.js";
import type { SharedReports } from "../../src/cloud/reports.js";
import { openCloudSession } from "../../src/cloud/session.js";
import { createDemoModel } from "../../src/demo/model.js";
import { createDemoFetch, createDemoSearch, resolveDemoHost } from "../../src/demo/web.js";
import { boardNewsReport } from "../helpers/news-off-kit.js";
import { CloudClient, MODEL_ENV, NO_REPORTS, NOW, formOf, memoryDb, pendingCard, withCloud } from "../helpers/cloud-harness.js";

const QUERY = "AI 开发者大会 报名时间";

/** 对话那次直接加一条自动追踪，其余照演示的假模型 */
function autoWatchModel(): { model: ModelClient; asked: () => number } {
  const demo = createDemoModel({ today: () => "2026-12-22" });
  let asked = 0;
  const reply = { reply: "好，我帮你盯着。", intent: "answer", card: null, autoWatch: { query: QUERY, reason: "你要去", todoId: null, goalId: null, category: "other" } };
  return {
    asked: () => asked,
    model: {
      async complete(request) {
        if (request.system.includes("用户的私人助理")) return { text: JSON.stringify(reply), toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
        asked += 1;
        return demo.complete(request);
      },
    },
  };
}

async function board(newsOff: boolean | undefined, reports: SharedReports): Promise<string> {
  const session = await openCloudSession({
    visitorId: "3f1c2b6a-9d4e-4f7a-8b1c-2d3e4f5a6b70", quiet: true, db: memoryDb(), env: MODEL_ENV, newsOff, reports,
    model: createDemoModel({ today: () => "2026-12-22" }), search: createDemoSearch(), fetchImpl: createDemoFetch(),
    resolveHost: resolveDemoHost, readAsset: () => null, now: () => NOW,
  });
  try {
    return (await session.handle({ method: "GET", path: "/", headers: { host: "127.0.0.1:4173" }, body: "" })).body;
  } finally {
    await session.close();
  }
}

async function watchesWhen(client: CloudClient, done: (body: string) => boolean): Promise<string> {
  let body = "";
  await vi.waitFor(async () => {
    body = (await client.get("/watches")).body;
    expect(done(body)).toBe(true);
  }, 5_000);
  return body;
}

describe("P-56 第一次用的头几分钟", () => {
  it("AC-1: 说完一句就加上追踪，不用等 09:00，追踪页马上有结果", async () => {
    const { model } = autoWatchModel();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("是 AI 开发者大会");
      const page = await watchesWhen(client, (body) => body.includes(QUERY) && !body.includes("正在查…") && !body.includes("还没查过"));
      expect(page).toContain("今天 10:00 查过");
    }, { model });
  });

  it("AC-2: 查到一半点「移除」，之后不再问模型，也不读新网页", async () => {
    const { model, asked } = autoWatchModel();
    let open = (): void => {};
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const page = createDemoFetch();
    let reading = 0;
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("是 AI 开发者大会");
      await vi.waitFor(() => expect(reading).toBeGreaterThan(0), 5_000);
      const chat = (await client.get("/chat")).body;
      const action = /action="(\/watches\/w_[a-z0-9]+\/remove)"/.exec(chat)?.[1] ?? "";
      const before = { asked: asked(), reading };
      expect((await client.post(action, { ...formOf(chat, action), ret: "/chat" })).status).toBe(303);
      open();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect({ asked: asked(), reading }).toEqual(before);
      expect((await client.get("/watches")).body).not.toContain("查过：");
    }, {
      model,
      fetchImpl: async (...args) => {
        reading += 1;
        await gate;
        return page(...args);
      },
    });
  });

  it("AC-3: 刚记下第一件待办，看板说「都记下了，有变化我来找你。」", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("明天交周报");
      const chat = await client.waitChat(/\/cards\/c_[a-z0-9]{12}\/confirm/);
      const action = pendingCard(chat);
      await client.post(action, { ...formOf(chat, action), ret: "/chat" });
      const body = (await client.get("/")).body;
      expect(body).toContain('<p class="board-status">都记下了，有变化我来找你。</p>');
    });
  });

  it("AC-5: 邀请页写的是现在的快慢", () => {
    expect(invitePage()).toContain("答一句话大约十秒，第一次查资料不到一分钟。");
  });

  it("AC-6: 早报没开就没有这张卡；有往期时只留标题和入口；开了和原来一样", async () => {
    const off = await board(true, NO_REPORTS);
    expect(off).not.toMatch(/AI 早报|还没生成|新建订阅|href="\/news"/);

    const past: SharedReports = { ...NO_REPORTS, latest: async () => boardNewsReport("2026-12-21") };
    const kept = await board(true, past);
    expect(kept).toContain('<h2>AI 早报</h2><a href="/news">往期 →</a>');
    expect(kept).not.toMatch(/还没生成|新建订阅|class="news-list"/);

    for (const newsOff of [false, undefined]) {
      expect(await board(newsOff, NO_REPORTS)).toMatch(/今天的早报还没生成。.*新建订阅/);
      expect(await board(newsOff, past)).toMatch(/class="news-list".*新建订阅/);
    }
  });
});
