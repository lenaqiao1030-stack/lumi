import { describe, expect, it } from "vitest";
import { CloudDbError, createMemoryDb, createSupabaseDb, type MemorySignals } from "../../src/cloud/db.js";
import { createSignals } from "../../src/cloud/signals.js";
import { CODE, formOf, NOW, pendingCard, withCloud, type CloudClient } from "../helpers/cloud-harness.js";

const kept = (): MemorySignals => ({ days: new Map(), feedback: new Map() });
const dbWith = (signals: MemorySignals, now = (): Date => NOW) => createMemoryDb([{ code: CODE, maxVisitors: 5, messagesPerVisitor: 9 }], now, signals);
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
const wrongOf = (html: string): string => /<div class="wrong[\s\S]*?<\/div>(?:<\/details><\/div>)?/.exec(html)?.[0] ?? "";
const actionOf = (html: string, kind: "send" | "undo"): string => new RegExp(`action="(/feedback/c_[a-z0-9]{12}/${kind})"`).exec(html)?.[1] ?? "";

async function talked(visitor: CloudClient): Promise<string> {
  await visitor.join();
  await visitor.say("周六去看牙，周五提醒我");
  return visitor.waitChat(/class="wrong"/);
}

describe("P-75 每天那几个数", () => {
  it("AC-6: 自己打开才算来过；页面自己来问的不算；会话收起时算好，重算不翻倍", async () => {
    const signals = kept();
    let now = NOW;
    await withCloud(async ({ visitor, handler, round }) => {
      const me = visitor();
      const page = await talked(me);
      const card = pendingCard(page);
      await me.post(card, formOf(page, card));
      const seen = /name="lumi-seen" content="([^"]+)"/.exec((await me.get("/chat")).body)?.[1] ?? "";
      const [key = ""] = signals.days.keys();
      expect(signals.days.get(key)).toMatchObject({ day: "2026-12-22", opened: true, cardsGiven: 0 });

      now = new Date(NOW.getTime() + 24 * 60 * 60_000);
      await me.get("/chat", { "x-lumi-seen": seen });
      await settle();
      expect(signals.days.size).toBe(1);

      now = new Date(now.getTime() + 60 * 60_000);
      await handler.sweep();
      await settle();
      const first = signals.days.get(key);
      expect(first).toMatchObject({ opened: true, cardsAccepted: 1, turnsClear: 1, turnsRephrased: 0 });
      await round.tick();
      expect(signals.days.get(key)).toEqual(first);
    }, { db: dbWith(signals, () => now), now: () => now });
  });

  it("AC-7: 等了多久只收合理的毫秒数，别的网站发来的不收", async () => {
    const signals = kept();
    await withCloud(async ({ visitor }) => {
      const me = visitor();
      await me.join();
      expect((await me.post("/took", { ms: "2300" })).status).toBe(204);
      for (const ms of ["0", "-5", "1.5", "x", "", "600001"]) await me.post("/took", { ms });
      expect((await me.post("/took", { ms: "10" }, "https://other.example")).status).toBe(403);
      await settle();
      expect([...signals.days.values()].map((item) => item.tookMs)).toEqual([[2300]]);
    }, { db: dbWith(signals) });
  });

  it("AC-8: 数据库记不上，页面和说话都照常；日志里没有编号和正文", async () => {
    const db = createMemoryDb([{ code: CODE, maxVisitors: 5, messagesPerVisitor: 9 }], () => NOW);
    const broken = async (): Promise<never> => { throw new CloudDbError("记", 404); };
    Object.assign(db, { saveVisitorDays: broken, noteVisitorDay: broken });
    const lines: string[] = [];
    await withCloud(async ({ visitor, round }) => {
      const me = visitor();
      expect(await talked(me)).toContain("看牙");
      expect((await me.post("/took", { ms: "2300" })).status).toBe(204);
      await round.tick();
      await settle();
    }, { db, log: (text) => lines.push(text) });
    const failed = lines.filter((text) => text.includes("online_metrics_failed"));
    expect(new Set(failed)).toEqual(new Set(["opened", "took", "tally"].map((step) => JSON.stringify({ event: "online_metrics_failed", step, error: "CloudDbError", status: 404 }))));
  });

  it("AC-6: 同一天只写一次「来过」；没写上的过一会儿再试", async () => {
    let now = NOW;
    let fail = true;
    let wrote = 0;
    const signals = createSignals({ now: () => now, log: () => {}, db: {
      loadVersionedFiles: async () => ({ files: new Map(), versions: new Map() }),
      saveVisitorDays: async () => {},
      noteVisitorDay: async () => { wrote += 1; if (fail) throw new CloudDbError("记", 0); },
    } });
    signals.opened("a");
    await settle();
    signals.opened("a");
    expect(wrote).toBe(1);
    fail = false;
    now = new Date(NOW.getTime() + 11 * 60_000);
    signals.opened("a");
    await settle();
    signals.opened("a");
    expect(wrote).toBe(2);
  });
});

describe("P-75 「不对」", () => {
  it("AC-9: 只在最近一条回复下面；选了才发，只存这一句、这条回答和原因；能撤回", async () => {
    const signals = kept();
    await withCloud(async ({ visitor }) => {
      const me = visitor();
      const page = await talked(me);
      expect(page.match(/class="wrong"/g)).toHaveLength(1);
      expect(page.lastIndexOf("</article>")).toBeLessThan(page.indexOf('class="wrong"'));
      for (const text of ["不对", "没听懂", "记错了", "没办成", "其他", "这一句和 Lumi 的回答会发给开发者，用来改进"]) expect(page).toContain(text);
      expect(signals.feedback.size).toBe(0);

      const send = actionOf(page, "send");
      const fields = { ...formOf(page, send), reason: "misheard", ret: "/chat" };
      expect((await me.post(send, { ...fields, reason: "nope" })).status).toBe(400);
      const sent = await me.post(send, fields);
      expect([sent.status, sent.headers.get("location")]).toEqual([303, "/chat"]);
      await me.post(send, { ...fields, reason: "other" });
      const [saved] = signals.feedback.values();
      expect(signals.feedback.size).toBe(1);
      expect(Object.keys(saved ?? {}).sort()).toEqual(["answered", "reason", "replyId", "said"]);
      expect(saved).toMatchObject({ reason: "misheard", said: "周六去看牙，周五提醒我" });
      expect(saved?.answered).toContain("看牙");

      const told = (await me.get("/chat")).body;
      expect(wrongOf(told)).toContain("已收到");
      expect(told).not.toContain("没听懂");
      const undo = actionOf(told, "undo");
      expect((await me.post(undo, { ...formOf(told, undo), ret: "/chat" })).status).toBe(303);
      expect(signals.feedback.size).toBe(0);
      expect((await me.get("/chat")).body).toContain("没听懂");
    }, { db: dbWith(signals) });
  });

  it("AC-10: 没存进去就不说「已收到」", async () => {
    const db = dbWith(kept());
    await withCloud(async ({ visitor }) => {
      const me = visitor();
      const page = await talked(me);
      const send = actionOf(page, "send");
      db.saveFeedback = async () => { throw new CloudDbError("收反馈", 500); };
      const failed = await me.post(send, { ...formOf(page, send), reason: "other", ret: "/chat" });
      expect(failed.status).toBe(503);
      expect(failed.body).toContain("没发出去");
      expect((await me.get("/chat")).body).not.toContain("已收到");
    }, { db });
  });

  it("AC-11: 不调用模型、不算句数；删除全部数据时，数字和反馈一起删", async () => {
    const signals = kept();
    let asked = 0;
    await withCloud(async ({ visitor }) => {
      const me = visitor();
      const page = await talked(me);
      const before = asked;
      const left = /还能说\s*(\d+)|剩\s*(\d+)/.exec(page)?.[0];
      const send = actionOf(page, "send");
      await me.post(send, { ...formOf(page, send), reason: "undone", ret: "/chat" });
      const after = (await me.get("/chat")).body;
      expect(asked).toBe(before);
      expect(/还能说\s*(\d+)|剩\s*(\d+)/.exec(after)?.[0]).toBe(left);
      expect([signals.days.size, signals.feedback.size]).toEqual([1, 1]);
      await me.post("/my-data/delete");
      await settle();
      expect([signals.days.size, signals.feedback.size]).toEqual([0, 0]);
    }, { db: dbWith(signals), onModelTask: () => { asked += 1; } });
  });

  it("AC-12: 关于 Lumi 说清楚记哪些数字、不记说过的话", async () => {
    await withCloud(async ({ visitor }) => {
      const me = visitor();
      await me.join();
      const about = (await me.get("/about")).body;
      expect(about).toContain("每天只记几个数字");
      expect(about).toContain("不记你说过的话");
    });
  });
});

it("AC-13: 发给数据库的只有约好的几列；同一条回复再发不会改", async () => {
  const calls: { url: string; method: string; prefer: string | null; body: unknown }[] = [];
  const db = createSupabaseDb({
    url: "https://db.example", secretKey: "sb_secret_for_tests_only", now: () => NOW,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url).replace("https://db.example/rest/v1/", ""), method: init?.method ?? "", prefer: new Headers(init?.headers).get("prefer"), body: init?.body === undefined ? null : JSON.parse(String(init.body)) });
      return new Response("");
    },
  });
  await db.saveVisitorDays("v", [{ day: "2026-12-22", cardsGiven: 1, cardsAccepted: 1, turnsClear: 2, turnsRephrased: 0, asksTotal: 3, asksWanted: 1, asksUnwanted: 1 }]);
  await db.noteVisitorDay("v", "2026-12-22", null);
  await db.saveFeedback("v", { replyId: "c_aaaaaaaaaaaa", reason: "other", said: "甲", answered: "乙" });
  await db.removeFeedback("v", "c_aaaaaaaaaaaa");
  expect(calls).toEqual([
    { url: "rpc/save_visitor_days", method: "POST", prefer: null, body: { p_visitor: "v", p_rows: [{ day: "2026-12-22", cards_given: 1, cards_accepted: 1, turns_clear: 2, turns_rephrased: 0, asks_total: 3, asks_wanted: 1, asks_unwanted: 1 }] } },
    { url: "rpc/note_visitor_day", method: "POST", prefer: null, body: { p_visitor: "v", p_day: "2026-12-22", p_took_ms: null } },
    { url: "reply_feedback?on_conflict=visitor_id,reply_id", method: "POST", prefer: "resolution=ignore-duplicates,return=minimal", body: { visitor_id: "v", reply_id: "c_aaaaaaaaaaaa", reason: "other", said: "甲", answered: "乙" } },
    { url: "reply_feedback?visitor_id=eq.v&reply_id=eq.c_aaaaaaaaaaaa", method: "DELETE", prefer: "return=minimal", body: null },
  ]);
});
