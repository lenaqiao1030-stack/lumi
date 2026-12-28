import { describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { beijingDate } from "../../src/pa/clock.js";
import { createSharedReports } from "../../src/cloud/reports.js";
import { startBriefingTimer } from "../../src/cloud/briefing-schedule.js";
import { answer, draft, hit, materialUrls, pages, TOPICS } from "../helpers/briefing-kit.js";
import { memoryDb, MODEL_ENV, withCloud } from "../helpers/cloud-harness.js";

function fixture() {
  let time = new Date("2027-01-01T06:45:00+08:00");
  const now = () => time;
  const db = memoryDb(5, 5, now);
  const search = vi.fn(async () => TOPICS.map((_, i) => hit(i, { publishedAt: "2027-01-01" })));
  const complete = vi.fn<ModelClient["complete"]>(async (request) =>
    answer(draft(materialUrls(String(request.messages[0]?.content)), { cards: 4 })
      .replaceAll("第1条新闻", beijingDate(time) === "2026-12-31" ? "上期独有标题" : "新年独有标题")));
  const start = (overrides: Partial<Parameters<typeof createSharedReports>[0]> = {}) =>
    createSharedReports({
      db, publishUtcHour: 23, model: { complete }, search: { search }, secrets: [],
      deps: {
        env: MODEL_ENV, stdout: () => {}, stderr: () => {}, writeTrace: () => {}, now,
        fetchImpl: pages().fetchImpl, resolveHost: async () => ["93.184.216.34"], signal: new AbortController().signal,
      },
      ...overrides,
    });
  return { db, start, now, search, complete, at(date: string) { time = new Date(`${date}+08:00`); } };
}

describe("全站早报的备稿和发布", () => {
  it("AC-3: 在领取前最后一次读库时停止调度，不能开始付费调用", async () => {
    const { start, db, now, complete, search } = fixture();
    const reports = start();
    let stop = (): void => {};
    const claimed = vi.spyOn(db, "claimReport");
    const read = vi.spyOn(db, "recentReports").mockImplementation(async () => { stop(); return []; });
    stop = startBriefingTimer({ utcHour: 23, reports, now });
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    expect(claimed).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it("AC-2: 已打开过失败日的访客，次日发布前也能看到上期成稿，往期保留失败记录", async () => {
    const { db, start, now, at } = fixture();
    const { boardNewsReport } = await import("../helpers/news-off-kit.js");
    await db.saveReport(boardNewsReport("2026-12-27"));
    await db.claimReport("2026-12-31", "2026-12-31T23:00:00Z");
    await db.finishReport("2026-12-31", "failed", "", "monthly_budget_pricing");
    at("2026-12-31T22:00:00");
    const reports = start();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      expect((await client.get("/news")).body).toContain("b_2026-12-31_");
      at("2027-01-01T06:45:00");
      await reports.today();
      const before = await client.get("/");
      expect(before.body).toContain("白塔公司发布新芯片");
      expect(before.body).not.toContain("新年独有标题");
      expect((await client.get("/news")).body).toContain("b_2026-12-31_");
      at("2027-01-01T07:00:00");
      expect((await client.get("/")).body).toContain("新年独有标题");
    }, { db, reports, now, morningBriefing: true });
  });

  it("AC-5: 冷会话到点只读成稿；不唤起待办、个人补查、登录统计或保存，往期链接可打开", async () => {
    const { db, start, at, now, search, complete } = fixture();
    const reports = start();
    await reports.today();
    const read = { "x-lumi-briefing": "1" };
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const touched = vi.spyOn(db, "touchVisitor");
      const saved = vi.spyOn(db, "saveVersionedFiles");
      const opened = vi.spyOn(db, "noteVisitorDay");
      const loaded = vi.spyOn(db, "loadVersionedFiles");
      expect((await client.get("/", read)).status).toBe(204);
      at("2027-01-01T07:00:00");
      expect((await visitor().get("/", read)).status).toBe(204);
      const board = await client.get("/", read);
      expect(board.body).toContain("新年独有标题");
      expect(board.body).not.toContain("<form");
      const list = await client.get("/news", read);
      const path = /href="(\/news\/b_2027-01-01_\w+)"/.exec(list.body)?.[1];
      expect(path).toBeDefined();
      expect(touched).not.toHaveBeenCalled();
      expect(opened).not.toHaveBeenCalled();
      expect(saved).not.toHaveBeenCalled();
      expect(loaded.mock.calls.map((args) => args[1])).toEqual([
        ["data/goals.json", "data/todos.json", "data/watches.json"], ["data/briefings.json"],
      ]);
      expect((await client.get(path ?? "/missing")).body).toContain("新年独有标题");
    }, { db, reports, now, morningBriefing: true });
    expect(search).toHaveBeenCalledTimes(3);
    expect(complete).toHaveBeenCalledOnce();
  });

  it("AC-2: 跨年后只展示上期，元旦 07:00 同一访客才能在看板和往期看到新稿", async () => {
    const { db, start, at, now, complete } = fixture();
    at("2026-12-31T07:00:00");
    const yesterday = await start().today();
    expect(yesterday?.day).toBe("2026-12-31");
    at("2027-01-01T06:45:00");
    const writer = start();
    const next = await writer.today();
    expect(next?.day).toBe("2027-01-01");
    expect(await writer.latest()).toEqual(yesterday);
    expect(await writer.todayState()).toBeNull();
    expect(await writer.preparationState()).toMatchObject({ status: "ready", content: next?.content });
    const reports = start();
    expect(await reports.latest()).toEqual(yesterday);
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      at("2027-01-01T06:59:59.999");
      const before = (await client.get("/")).body;
      expect(before).toContain("上期独有标题");
      expect(before).not.toContain("新年独有标题");
      expect((await client.get("/news")).body).toContain("b_2026-12-31_");
      expect((await client.get("/news")).body).not.toContain("b_2027-01-01_");
      at("2027-01-01T07:00:00");
      expect((await client.get("/")).body).toContain("新年独有标题");
      expect((await client.get("/news")).body).toContain("b_2027-01-01_");
      expect(await reports.latest()).toEqual(next);
      expect(await reports.todayState()).toMatchObject({ status: "ready" });
    }, { db, reports, now });
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it("AC-2: 其他实例在发布前落库，07:00 不沿用此前的空结果和生成中缓存", async () => {
    const { db, start, at } = fixture();
    const reader = start();
    at("2027-01-01T06:59:59");
    expect(await reader.latest()).toBeNull();
    expect(await reader.preparationState()).toBeNull();
    const report = await start().today();
    expect(report).not.toBeNull();
    expect(await reader.latest()).toBeNull();
    expect(await reader.todayState()).toBeNull();
    at("2027-01-01T07:00:00");
    expect(await reader.latest()).toEqual(report);
    expect(await reader.todayState()).toEqual(await db.reportState("2027-01-01"));
  });

  it("AC-3: 两实例并发、重启和内部读稿只花一次，07:00 前缓存和库均不泄露内容", async () => {
    const { start, complete, search } = fixture();
    const writer = start();
    await Promise.all([writer.today(), writer.today(), start().today()]);
    const restarted = start();
    const stored = await restarted.today();
    expect(stored?.day).toBe("2027-01-01");
    expect(await writer.today()).toEqual(stored);
    for (const reports of [writer, restarted]) {
      expect(await reports.latest()).toBeNull();
      expect(await reports.todayState()).toBeNull();
      expect((await reports.preparationState())?.content).toBe(stored?.content);
    }
    expect(complete).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledTimes(3);
  });

  it("AC-3: 未到点不显示生成中或预算拒绝，失败后不再触发搜索", async () => {
    const { start, db, at, search, complete } = fixture();
    const beforeRun = vi.fn(async () => {
      const reader = start();
      expect(await reader.todayState()).toBeNull();
      expect((await reader.preparationState())?.status).toBe("generating");
      return { allowed: false, reason: "pricing", remainingMicros: 0 };
    });
    const reports = start({ monthlyBudget: { beforeRun } });
    await reports.today();
    expect(await reports.todayState()).toBeNull();
    expect(await reports.preparationState()).toMatchObject({ status: "failed", errorCode: "monthly_budget_pricing" });
    await start({ monthlyBudget: { beforeRun } }).today();
    at("2027-01-01T07:00:00");
    expect(await reports.todayState()).toEqual(await db.reportState("2027-01-01"));
    expect(await reports.latest()).toBeNull();
    expect(beforeRun).toHaveBeenCalledTimes(1);
    expect(search).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it("AC-2: 跨年备稿后读取失败仍回退上期，发布时直接展示内存中的新稿", async () => {
    const { db, start, at } = fixture();
    const reports = start({ askAgainMs: 0 });
    at("2026-12-31T07:00:00");
    const prior = await reports.today();
    at("2027-01-01T06:45:00");
    const prepared = await reports.today();
    expect(prepared?.day).toBe("2027-01-01");
    vi.spyOn(db, "recentReports").mockRejectedValue(new Error("offline"));
    expect(await reports.latest()).toEqual(prior);
    at("2027-01-01T07:00:00");
    expect(await reports.latest()).toEqual(prepared);
  });

  it("AC-4: 未配置发布时间时仍然写好即展示", async () => {
    const reports = fixture().start({ publishUtcHour: undefined });
    const result = await reports.today();
    expect(result).not.toBeNull();
    expect(await reports.latest()).toEqual(result);
    expect((await reports.todayState())?.status).toBe("ready");
  });
});

describe("最近一期可见早报", () => {
  it("AC-2: 四天预算拒绝未挤掉上期，元旦提前成稿后重启仍可读取 12 月 27 日", async () => {
    const { start, db, at, search, complete } = fixture();
    const { boardNewsReport } = await import("../helpers/news-off-kit.js");
    const prior = boardNewsReport("2026-12-27");
    await db.saveReport(prior);
    for (const day of ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"]) {
      await db.claimReport(day, "2026-12-31T23:00:00Z");
      await db.finishReport(day, "failed", "", "monthly_budget_pricing");
    }
    expect(await start().latest()).toEqual(prior);
    const prepared = await start().today();
    expect(prepared?.day).toBe("2027-01-01");
    expect((await db.recentReports()).map((row) => row.day)).toEqual([
      "2027-01-01", "2026-12-31", "2026-12-30", "2026-12-29", "2026-12-28",
    ]);
    at("2027-01-01T06:47:00");
    const fresh = start();
    expect((await fresh.latest())?.day).toBe(prior.day);
    expect(await fresh.todayState()).toBeNull();
    expect(await fresh.today()).toEqual(prepared);
    at("2027-01-01T07:00:00");
    expect(await fresh.latest()).toEqual(prepared);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledTimes(3);
  });

  it("AC-2/4: Supabase 在截断前只查已可见的 ready，关闭时保持原单次查询", async () => {
    const { start, now, at } = fixture();
    const { createSupabaseDb } = await import("../../src/cloud/db.js");
    const requests: URLSearchParams[] = [];
    const db = createSupabaseDb({
      url: "https://db.example", secretKey: "test", now,
      fetchImpl: async (url) => {
        requests.push(new URL(String(url)).searchParams);
        return Response.json([]);
      },
    });
    const reader = start({ db });
    await reader.latest();
    await reader.latest();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.get("day")).toBe("lte.2026-12-31");
    expect(requests[0]?.get("status")).toBe("eq.ready");
    expect(requests[0]?.get("order")).toBe("day.desc");
    at("2027-01-01T07:00:00");
    await reader.latest();
    expect(requests[1]?.get("day")).toBe("lte.2027-01-01");
    expect(requests[1]?.get("status")).toBe("eq.ready");
    const off = start({ db, publishUtcHour: undefined });
    await off.latest();
    await off.latest();
    expect(requests).toHaveLength(3);
    expect(requests[2]?.has("day")).toBe(false);
    expect(requests[2]?.has("status")).toBe(false);
  });
});

it("AC-2: 重启后调度读过成稿，七点遇到数据库故障也能准时发布", async () => {
  const { start, at, db, search, complete } = fixture();
  const report = await start().today();
  const reader = start();
  expect((await reader.preparationState())?.status).toBe("ready");
  expect(await reader.latest()).toBeNull();
  expect(await reader.todayState()).toBeNull();
  vi.spyOn(db, "recentReports").mockRejectedValue(new Error("offline"));
  vi.spyOn(db, "reportState").mockRejectedValue(new Error("offline"));
  at("2027-01-01T07:00:00");
  expect(await reader.latest()).toEqual(report);
  expect((await reader.todayState())?.status).toBe("ready");
  expect(search).toHaveBeenCalledTimes(3);
  expect(complete).toHaveBeenCalledOnce();
});

it("AC-2/3: 不识过滤条件的旧存储不提前泄露成稿，失败标记仍阻止重复生成", async () => {
  const { start, search, complete, at } = fixture();
  const { boardNewsReport } = await import("../helpers/news-off-kit.js");
  const prior = boardNewsReport("2026-12-27");
  const current = boardNewsReport("2027-01-01");
  const saveReport = vi.fn(async () => {});
  const saved = [current, prior];
  const db = { recentReports: async () => saved, saveReport };
  expect(await start({ db }).latest()).toEqual(prior);
  saved[0] = { day: current.day, content: JSON.stringify({ tried: true }) };
  const restarted = start({ db });
  expect(await restarted.today()).toBeNull();
  expect(await restarted.todayState()).toBeNull();
  at("2027-01-01T07:00:00");
  expect((await restarted.todayState())?.status).toBe("failed");
  expect(await restarted.latest()).toEqual(prior);
  expect(saveReport).not.toHaveBeenCalled();
  expect(search).not.toHaveBeenCalled();
  expect(complete).not.toHaveBeenCalled();
});
