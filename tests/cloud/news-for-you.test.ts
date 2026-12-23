import { describe, expect, it } from "vitest";
import type { CloudDb, JoinInviteInput } from "../../src/cloud/db.js";
import type { SharedReports } from "../../src/cloud/reports.js";
import { reportSchema } from "../../src/schemas/index.js";
import { renderNewsList } from "../../src/server/pages/news-drawer.js";
import { makeTodo } from "../helpers/chat-harness.js";
import { memoryDb, withCloud } from "../helpers/cloud-harness.js";

const DAY = "2026-12-22";
const LONG = "把 Mem0 的读写流程从头到尾过一遍，再写一页纸说明哪里能借鉴";
const REPORT = reportSchema.parse({
  id: `${DAY}-ai`, version: 2, date: DAY, domain: "ai", status: "degraded", summary: "几件事",
  cards: [["c1", "白塔公司发布新芯片"], ["c2", "Graphiti 更新"], ["c3", "Mem0 发布 <新版本>"]].map(([id, title]) => ({
    id, tier: "brief", title, body: `${title ?? ""}的说明。[s1]`, attribution: "confirmed", confidence: "single_source",
  })),
  sources: [{ id: "s1", url: "https://a.example/x", title: "来源" }],
  meta: { userId: "me", personalized: false, degradations: [], stats: { searches: 3, fetches: 8, candidates: 8, inputTokens: 1, outputTokens: 1, durationMs: 1 } },
});
const CONTENT = JSON.stringify(REPORT);
const reports: SharedReports = {
  latest: async () => ({ day: DAY, content: CONTENT }), today: async () => null,
  todayState: async () => ({ day: DAY, status: "ready", content: CONTENT, errorCode: null, attempt: 1 }),
};

/** 每进来一位访客，就按顺序给一条待办 */
function dbWithTodos(titles: readonly string[]): { db: CloudDb; ids: string[] } {
  const real = memoryDb();
  const ids: string[] = [];
  const db: CloudDb = {
    ...real,
    async joinInvite(input: JoinInviteInput | string) {
      const id = typeof input === "string" ? null : await real.joinInvite(input);
      if (id === null) return null;
      const title = titles[ids.length] ?? "";
      ids.push(id);
      if (title !== "") await real.saveFiles(id, new Map([["data/todos.json", JSON.stringify({ version: 1, items: [makeTodo({ title, goalId: null })] })]]));
      return id;
    },
  };
  return { db, ids };
}

const titlesOf = (html: string): string[] => [...html.matchAll(/<a href="[^"]*\?news=(c\d)">/g)].map((match) => match[1] ?? "");

describe("P-51 真实版看板", () => {
  it("AC-4: 每位访客各算各的：有关的排最前并标出哪一件，没有就不标；共用的早报不变", async () => {
    const { db, ids } = dbWithTodos([LONG, "试用 Graphiti", ""]);
    await withCloud(async ({ visitor }) => {
      const [first, second, third] = [visitor(), visitor(), visitor()];
      for (const client of [first, second, third]) await client.join();
      const one = (await first.get("/")).body;
      expect(titlesOf(one)).toEqual(["c3", "c1", "c2"]);
      expect(one).toContain('<li><p class="news-for">与「把 Mem0 的读写流程从头到尾过一遍，…」相关</p><a href="/?news=c3">');
      expect(one.match(/class="news-for"/g)).toHaveLength(1);
      const two = (await second.get("/")).body;
      expect(titlesOf(two)).toEqual(["c2", "c1", "c3"]);
      expect(two).not.toContain("Mem0 的读写流程");
      const three = (await third.get("/")).body;
      expect(titlesOf(three)).toEqual(["c1", "c2", "c3"]);
      expect(three).not.toContain('class="news-for"');
      for (const id of ids) expect((await db.loadFiles(id)).get(`reports/${DAY}-ai.json`)).toBe(CONTENT);
    }, { db, reports });
  });

  it("AC-5: 抽屉里说清楚和哪一件有关、对上了什么；往期同样标", async () => {
    const { db } = dbWithTodos(["试用 Graphiti"]);
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const open = (await client.get("/?news=c2")).body;
      expect(open).toContain("<h3>与你的关系</h3><p>和你的待办「试用 Graphiti」有关：都提到了 Graphiti。</p>");
      expect((await client.get("/?news=c1")).body).not.toContain("与你的关系");
      const past = /href="(\/news\/b_[^"]+)"/.exec((await client.get("/news")).body)?.[1] ?? "";
      expect(titlesOf((await client.get(past)).body)).toEqual(["c2", "c1", "c3"]);
    }, { db, reports });
  });

  it("AC-6: 没有传「有关」时，列表和原来一个字都不差（演示版和本机网页走这里）", () => {
    const plain = renderNewsList(REPORT, "/");
    expect(plain).toBe(`<ul class="news-list">${REPORT.cards.map((card) => (
      `<li><a href="/?news=${card.id}">${card.title.replace("<", "&lt;").replace(">", "&gt;")}</a><p>${card.title.replace("<", "&lt;").replace(">", "&gt;")}的说明</p></li>`
    )).join("")}</ul>`);
  });
});
