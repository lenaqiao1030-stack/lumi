import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { demoSteps } from "../../src/demo/bar.js";
import { PAGES, URLS } from "../../src/demo/web.js";
import { confirmPendingCard, csrfFrom, type DemoSiteClient, freshNonce, postChatLine, postClock, withDemoSite } from "../helpers/demo-site-client.js";

// 演示从 2026-12-21 开始，报名截止在 9 天后
const GOAL = "想在下个月底前给我的 AI 助手加上记忆功能，用户最担心它记错了改不掉";
const WATCH = "Anthropic 有关于记忆的新论文就告诉我";
const SIGNUP = "12月30日前要报名 AI 开发者大会";

/** 说明条里也写着步骤原文，断言只看产品自己的内容 */
function main(html: string): string {
  return html.slice(html.indexOf("<main"), html.indexOf("</main>"));
}

async function say(client: DemoSiteClient, line: string): Promise<string> {
  await postChatLine(client, line);
  return (await confirmPendingCard(client)).body;
}

async function until(client: DemoSiteClient, done: (body: string) => boolean): Promise<string> {
  for (let step = 0; step < 24; step += 1) {
    const board = await postClock(client, "next_due");
    if (done(main(board.body))) return main(board.body);
  }
  throw new Error("快进后没有等到");
}

describe("P-42 演示讲三种提醒", () => {
  it("AC-1: 演示步骤和自动演示里没有面试、offer 和发邮件", () => {
    const guide = readFileSync(join(process.cwd(), "public/demo-guide.js"), "utf8");
    for (const content of [guide, demoSteps("2026-12-21").join("\n")]) {
      expect(content).not.toMatch(/面试|offer|HR|邮件/);
      for (const line of [GOAL, WATCH]) expect(content).toContain(line);
    }
  });

  it("AC-2: 目标卡记下期限和用户的担心，论文追踪马上查到真实来源", async () => {
    await withDemoSite(async ({ client }) => {
      const goal = await postChatLine(client, GOAL);
      expect(goal.body).toContain("给 AI 助手加上记忆功能");
      expect(goal.body).toContain("2027-01-31");
      expect(goal.body).toContain("它记错了改不掉");
      await confirmPendingCard(client);
      const watch = await say(client, WATCH);
      expect(watch).toContain("Anthropic 关于记忆的新论文");
      expect(watch).toContain("智能体记忆的组成");
    });
  });

  it("AC-3: 论文清单安静地挂在目标下，三条都有原文链接", async () => {
    await withDemoSite(async ({ client }) => {
      await say(client, GOAL);
      const board = await until(client, (body) => body.includes("已备好 · 清单"));
      expect(board).not.toContain("待确认");
      const goalPath = /href="(\/goals\/g_[a-z0-9]+)"/.exec(board)?.[1] ?? "";
      const goal = await client.get(goalPath);
      for (const url of [URLS.agentMemory, URLS.longMemEval, URLS.memGpt]) expect(goal.body).toContain(url);
    });
  }, 60_000);

  it("AC-4: 没有新论文的日子只留追踪记录，看板不出卡片", async () => {
    await withDemoSite(async ({ client }) => {
      await say(client, WATCH);
      let board = "";
      for (let day = 0; day < 3; day += 1) board = main((await postClock(client, "plus_day")).body);
      expect(board).not.toContain("待确认");
      expect(board).not.toContain("已备好");
      expect((await client.get("/watches")).body.match(/无更新/g)?.length).toBeGreaterThanOrEqual(2);
    });
  }, 60_000);

  it("AC-5: 早报的一条新闻经用户开口、确认后变成待办", async () => {
    await withDemoSite(async ({ client }) => {
      await say(client, GOAL);
      const chatPage = await client.get("/chat");
      await client.postForm("/briefings/generate", { csrf: csrfFrom(chatPage.body), nonce: freshNonce() });
      const board = main((await client.get("/")).body);
      const news = /href="([^"]*news=[^"]+)"/.exec(board)?.[1]?.replace(/&amp;/g, "&") ?? "";
      const drawer = (await client.get(news.startsWith("?") ? `/${news}` : news)).body;
      const ctx = /\/chat\?ctx=(news[^"&]+)/.exec(drawer)?.[1] ?? "";
      expect(ctx).not.toBe("");
      const chat = await client.get(`/chat?ctx=${ctx}`);
      await client.postForm("/chat", {
        text: "这条能用到我的产品里吗？能的话记一件待办",
        ctx: decodeURIComponent(ctx),
        csrf: csrfFrom(chat.body),
        nonce: freshNonce(),
      });
      expect(main((await client.get("/")).body)).not.toContain("让用户看得见、改得掉每条记忆");
      await confirmPendingCard(client);
      expect(main((await client.get("/")).body)).toContain("让用户看得见、改得掉每条记忆");
    });
  }, 60_000);

  it("AC-6: 报名截止提前两天时出待确认，写明是模拟", async () => {
    await withDemoSite(async ({ client }) => {
      await say(client, GOAL);
      await say(client, SIGNUP);
      const board = await until(client, (body) => body.includes("待确认"));
      expect(board).toContain("演示设定（模拟）：报名截止提前两天");
      expect(board).toMatch(/d=2026-12-28/);
      expect(PAGES.find((page) => page.url === URLS.signup)?.title).toContain("不是真实活动");
    });
  }, 60_000);

  it("AC-7: 报名成功后记进目标，并排好参加大会", async () => {
    await withDemoSite(async ({ client }) => {
      await say(client, GOAL);
      await say(client, SIGNUP);
      const done = await say(client, "报名成功，大会1月20日上午 9 点开始");
      expect(done).toContain("已报名 AI 开发者大会");
      expect(main((await client.get("/")).body)).toContain("参加 AI 开发者大会");
    });
  });

  it("AC-8: 快进后人已在目标页面时会刷新，看得到新内容", () => {
    const guide = readFileSync(join(process.cwd(), "public/demo-guide.js"), "utf8");
    expect(guide).toMatch(/if \(ACTIONS\[st\.i\]\?\.go === location\.pathname \+ location\.search\) \{\n\s+location\.reload\(\);/);
  });
});
