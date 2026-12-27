import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { markCallRejected } from "../../src/billing/call-boundary.js";
import { actualModelMicros, ceilingModelMicros, validateMoneyCostPolicy } from "../../src/billing/cost.js";
import { TOTAL_MS, writeBriefing, type BriefingPrice } from "../../src/cloud/briefing.js";
import { createBriefingSchedule, dueAt } from "../../src/cloud/briefing-schedule.js";
import { BudgetError, createBudget } from "../../src/cloud/budget.js";
import { createSharedReports } from "../../src/cloud/reports.js";
import { FIRST_REQUEST_BYTES, MAX_REQUEST_BYTES } from "../../src/daily/lean-writer.js";
import { ModelHttpError } from "../../src/model/index.js";
import type { SearchHit } from "../../src/tools/index.js";
import { answer, draft, hit, materialUrls, pages, TOPICS } from "../helpers/briefing-kit.js";
import { memoryDb, MODEL_ENV, withCloud } from "../helpers/cloud-harness.js";

/** 2026-12-23 的价格：元 / 百万 token 换成微元 */
const POLICY = validateMoneyCostPolicy({
  id: "test-2026-12-23",
  models: { original: { modelId: "m", cacheTtl: "5m", inputMicrosPerMillion: 13_000_000, outputMicrosPerMillion: 68_000_000, cachedInputMicrosPerMillion: 1_300_000, cacheWriteMicrosPerMillion: 13_000_000 } },
  searchMaxMicros: 30_000,
});
const PRICE: BriefingPrice = {
  actual: (response) => actualModelMicros(POLICY, "original", "m", "5m", response),
  upperBound: (bytes, output) => ceilingModelMicros(POLICY, "original", "m", "5m", bytes, output),
  searchMicros: POLICY.searchMaxMicros,
};
const HITS = TOPICS.map((_, index) => hit(index));
const beijing = (text: string): Date => new Date(`${text}+08:00`);

const good: ModelClient["complete"] = async (request) => answer(draft(materialUrls(String(request.messages[0]?.content)), { cards: 4 }));

function reportsWith(options: {
  db?: ReturnType<typeof memoryDb>; now: () => Date; complete?: ModelClient["complete"]; hits?: SearchHit[];
  search?: (query: string, options: { maxResults: number; signal: AbortSignal; auditTaskId?: string }) => Promise<SearchHit[]>;
  log?: (text: string) => void; price?: typeof PRICE;
  monthlyBudget?: { beforeRun(day: string): Promise<{ allowed: boolean; reason: string | null; remainingMicros: number }> };
}) {
  return createSharedReports({
    db: options.db ?? memoryDb(), model: { complete: options.complete ?? good }, search: { search: options.search ?? (async () => options.hits ?? HITS) },
    secrets: ["secret-key-1"], price: options.price ?? PRICE, log: options.log,
    ...(options.monthlyBudget === undefined ? {} : { monthlyBudget: options.monthlyBudget }),
    deps: { env: MODEL_ENV, stdout: () => {}, stderr: () => {}, writeTrace: () => {}, fetchImpl: pages().fetchImpl, resolveHost: async () => ["93.184.216.34"], signal: new AbortController().signal, now: options.now },
  });
}

describe("P-50 线上早报", () => {
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "Asia/Shanghai";
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("AC-8: 按价格表，正常一次不到 0.8 元，最坏一天不到 1.7 元；1 字节按 1 个 token 算", () => {
    const search = 3 * PRICE.searchMicros;
    const first = PRICE.upperBound(FIRST_REQUEST_BYTES, 6000) ?? Infinity;
    const second = PRICE.upperBound(MAX_REQUEST_BYTES, 6000) ?? Infinity;
    expect(search + first).toBe(797_000);
    expect(search + first + second).toBe(1_523_500);
  });

  it.each(["UTC", "America/Los_Angeles"])("%s 进程时区下，北京元旦 07:00 仍只领取 2027-01-01 一次", async (zone) => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      const db = memoryDb();
      const complete = vi.fn(good);
      const now = () => new Date("2026-12-31T23:00:00.000Z");
      await Promise.all([
        reportsWith({ db, now, complete }).today(),
        reportsWith({ db, now, complete }).today(),
      ]);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(await db.reportState("2027-01-01")).toMatchObject({ status: "ready" });
      expect(await db.reportState("2026-12-31")).toBeNull();
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it("月预算不足或历史无法核清时，在第一笔搜索前失败并留下明确原因", async () => {
    const db = memoryDb();
    const search = vi.fn(async () => HITS);
    const complete = vi.fn(good);
    const lines: string[] = [];
    await reportsWith({
      db,
      now: () => beijing("2026-12-23T09:00:00"),
      search,
      complete,
      log: (line) => void lines.push(line),
      monthlyBudget: { beforeRun: async () => ({ allowed: false, reason: "pricing", remainingMicros: 0 }) },
    }).today();
    expect(search).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(await db.reportState("2026-12-23")).toMatchObject({ status: "failed", errorCode: "monthly_budget_pricing" });
    expect(lines).toEqual(["早报没有开始：月度费用保护（pricing），剩余 0.000 元"]);
  });

  it("中途月预算被并发占走时不调用模型、不发布前面搜到的残缺材料", async () => {
    const db = memoryDb();
    const complete = vi.fn(good);
    let searches = 0;
    await reportsWith({
      db,
      now: () => beijing("2026-12-23T09:00:00"),
      complete,
      search: async () => {
        searches += 1;
        if (searches === 1) return HITS;
        throw new BudgetError("cost");
      },
    }).today();
    expect(searches).toBe(3);
    expect(complete).not.toHaveBeenCalled();
    expect(await db.reportState("2026-12-23")).toMatchObject({ status: "failed", errorCode: "budget_cost" });
  });

  it("AC-9: 过了钟点就写，按北京时间算当天，跨 UTC 零点前后都对", () => {
    // UTC 23 点是北京次日 7 点；UTC 1 点是北京 9 点
    expect(dueAt(beijing("2026-12-23T06:59:00"), 23)).toEqual(beijing("2026-12-23T07:00:00"));
    expect(dueAt(beijing("2026-12-23T23:30:00"), 23)).toEqual(beijing("2026-12-23T07:00:00"));
    expect(dueAt(beijing("2026-12-23T00:10:00"), 1)).toEqual(beijing("2026-12-23T09:00:00"));
    expect(dueAt(beijing("2026-12-23T08:10:00"), 0)).toEqual(beijing("2026-12-23T08:00:00"));
    expect(dueAt(beijing("2027-01-01T07:30:00"), 16)).toEqual(beijing("2027-01-01T00:00:00"));
    expect(dueAt(beijing("2026-12-23T10:00:00"), 15)).toEqual(beijing("2026-12-23T23:00:00"));
  });

  it("AC-9: 没到点不写；睡过了头醒来补当天的，不补前几天；写过就不再试", async () => {
    const db = memoryDb();
    let now = beijing("2026-12-20T06:50:00");
    const complete = vi.fn(good);
    const reports = reportsWith({ db, now: () => now, complete });
    const schedule = createBriefingSchedule({ utcHour: 23, now: () => now, reports });
    await schedule.tick();
    expect(complete).not.toHaveBeenCalled();
    // 睡到 23 号下午才醒
    now = beijing("2026-12-23T15:20:00");
    await schedule.tick();
    await schedule.tick();
    await schedule.tick();
    expect(complete).toHaveBeenCalledTimes(1);
    expect((await db.recentReports()).map((report) => report.day)).toEqual(["2026-12-23"]);
    // 北京零点过了、还没到 7 点：不写；UTC 日期没变也不混淆
    now = beijing("2026-12-24T00:30:00");
    await schedule.tick();
    expect(complete).toHaveBeenCalledTimes(1);
    now = beijing("2026-12-24T07:00:00");
    await schedule.tick();
    expect(complete).toHaveBeenCalledTimes(2);
    expect((await db.recentReports())[0]?.day).toBe("2026-12-24");
  });

  it("AC-10: 两个实例同时醒来、失败后重启、写到一半断掉，当天都不会再花钱", async () => {
    const db = memoryDb();
    let now = beijing("2026-12-23T09:00:00");
    const failing = vi.fn(async (): Promise<never> => {
      throw new Error("down");
    });
    const start = () => createBriefingSchedule({ utcHour: 23, now: () => now, reports: reportsWith({ db, now: () => now, complete: failing }) });
    await Promise.all([start().tick(), start().tick()]);
    expect(failing).toHaveBeenCalledTimes(1);
    await start().tick();
    expect(failing).toHaveBeenCalledTimes(1);

    now = beijing("2026-12-24T09:00:00");
    expect(await db.claimReport("2026-12-24", beijing("2026-12-24T09:10:00").toISOString())).toBe(true);
    now = beijing("2026-12-24T12:00:00");
    await start().tick();
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("AC-10: 数据库不通时不花钱，通了再写", async () => {
    const db = memoryDb();
    let down = true;
    const flaky = { ...db, reportState: async (day: string) => (down ? Promise.reject(new Error("down")) : db.reportState(day)) };
    const complete = vi.fn(good);
    const now = () => beijing("2026-12-23T09:00:00");
    const schedule = createBriefingSchedule({ utcHour: 23, now, reports: reportsWith({ db: flaky, now, complete }) });
    await schedule.tick();
    expect(complete).not.toHaveBeenCalled();
    down = false;
    await schedule.tick();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("AC-10: 写好的早报第一次没存上会再试", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const db = memoryDb();
      let tries = 0;
      const finishReport: typeof db.finishReport = async (...args) => {
        tries += 1;
        if (tries === 1) throw new Error("down");
        return db.finishReport(...args);
      };
      const pending = reportsWith({ db: { ...db, finishReport }, now: () => beijing("2026-12-23T09:00:00") }).today();
      while (tries < 2) await vi.advanceTimersByTimeAsync(500);
      expect((await pending)?.day).toBe("2026-12-23");
      expect(await db.reportState("2026-12-23")).toMatchObject({ status: "ready" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("AC-11: 最长 7 分半，离 10 分钟的领取期限还有两分半；每次模型调用都带时间上限", async () => {
    expect(TOTAL_MS).toBeLessThanOrEqual(450_000);
    const limits: number[] = [];
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      limits.push(ms);
      return new AbortController().signal;
    });
    try {
      await writeBriefing({
        model: { complete: async () => answer("不是 JSON") }, search: { search: async () => HITS }, fetchImpl: pages().fetchImpl,
        resolveHost: async () => ["93.184.216.34"], now: () => beijing("2026-12-23T09:00:00"), signal: new AbortController().signal,
      });
    } finally {
      timeout.mockRestore();
    }
    expect(limits).toEqual([450_000, 50_000, 12_000, 12_000, 12_000, 270_000, 270_000]);
  });

  it("AC-12: 正在写时说清楚，同时继续显示最近一份；写好就换成今天的；没写成照原来的说法", async () => {
    const db = memoryDb();
    let now = beijing("2026-12-22T09:00:00");
    expect(await reportsWith({ db, now: () => now }).today()).not.toBeNull();
    now = beijing("2026-12-23T07:01:00");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fail = false;
    const complete: ModelClient["complete"] = async (request) => {
      await gate;
      if (fail) throw new Error("down");
      return good(request);
    };
    const reports = reportsWith({ db, now: () => now, complete });
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      expect((await client.get("/")).body).not.toContain("正在写");
      const writing = reports.today();
      await vi.waitFor(async () => expect((await reports.todayState())?.status).toBe("generating"));
      const during = (await client.get("/")).body;
      expect(during).toContain("今天的早报正在写，过几分钟再来看。先看 12月22日的。");
      expect(during).toContain("第1条新闻");
      expect(during).not.toMatch(/生成中|任务|模型|token|重试/);
      expect((await client.get("/?news=c1")).body).toContain('class="drawer"');
      release();
      await writing;
      const after = (await client.get("/")).body;
      expect(after).not.toContain("正在写");
      expect(after).toContain("第1条新闻");
      fail = true;
      now = beijing("2026-12-24T07:01:00");
      await reports.today();
      expect((await client.get("/")).body).toContain("今天的早报没写成，明天再来看。");
    }, { db, reports, now: () => now });
  });

  it("AC-12: 一份都没有过时，只说正在写", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const page = (await client.get("/")).body;
      expect(page).toContain("<p>今天的早报正在写，过几分钟再来看。</p>");
      expect(page).not.toContain("还没生成");
    }, {
      reports: { latest: async () => null, today: async () => null, todayState: async () => ({ day: "2026-12-22", status: "generating", content: "", errorCode: null, attempt: 1 }) },
    });
  });

  it("AC-14: 成功和失败各有一行日志，数字对得上，没有网页正文和密钥", async () => {
    const lines: string[] = [];
    const log = (text: string): void => void lines.push(text);
    const now = () => beijing("2026-12-23T09:00:00");
    await reportsWith({ now, log }).today();
    // 3×0.03 + 6000×13/1e6 + 3000×68/1e6
    expect(lines[0]).toMatch(/^早报已生成：状态 complete，4 条，搜索 3 次（30 条结果），读到 8\/8 页，模型 1 次，输入 6000 token，输出 3000 token，约 0\.372 元，用时 \d+ 秒$/);
    await reportsWith({ now, log, complete: async () => { throw new ModelHttpError("模型接口返回 500: secret-key-1 正文", 500); } }).today();
    expect(lines[1]).toMatch(/^早报没有生成：状态 failed，原因：模型接口返回 500，搜索 3 次.*模型 1 次.*1 次没拿到用量，金额按上限算，约 0\.79\d 元/);
    await reportsWith({ now, log, hits: [] }).today();
    expect(lines[2]).toMatch(/原因：没有找到资料，搜索 3 次（0 条结果），读到 0\/0 页，模型 0 次.*约 0\.090 元/);
    await reportsWith({ now, log, complete: async () => answer("", { truncated: true }) }).today();
    expect(lines[3]).toMatch(/模型 2 次.*2 次输出被截断/);
    // P-57 AC-9: 对方拒绝的那次不花钱，只剩 3 次搜索的钱
    await reportsWith({ now, log, complete: async () => { throw markCallRejected(new ModelHttpError("模型接口返回 429: secret-key-1 正文", 429)); } }).today();
    expect(lines[4]).toMatch(/模型接口返回 429.*模型 1 次，输入 0 token，输出 0 token，约 0\.090 元/);
    expect(lines).toHaveLength(5);
    expect(lines.join("\n")).not.toMatch(/secret-key-1|虚构公司|正文/);
  });

  it("AC-4: 找不到资料时记成失败，不调用模型", async () => {
    const db = memoryDb();
    const complete = vi.fn(good);
    await reportsWith({ db, now: () => beijing("2026-12-23T09:00:00"), complete, hits: [] }).today();
    expect(complete).not.toHaveBeenCalled();
    expect(await db.reportState("2026-12-23")).toMatchObject({ status: "failed", errorCode: "no_material" });
  });

  it("AC-7: 任务可以要求更低的输出上限，不能调高；别的任务不变", async () => {
    const asked: (number | undefined)[] = [];
    const budget = createBudget({ db: memoryDb(), dailyTokens: 1_000_000, modelMaxOutputTokens: 8192, now: () => new Date() });
    const model = budget.wrapModel(null, "background", { complete: async (request) => { asked.push(request.maxOutputTokens); return answer("好"); } });
    const request = { system: "", messages: [], tools: [], signal: new AbortController().signal };
    await model.complete({ ...request, maxOutputTokens: 6000 });
    await model.complete({ ...request, maxOutputTokens: 9000 });
    await model.complete(request);
    expect(asked).toEqual([6000, 8192, 8192]);
  });
});

describe("P-55 早报中途抛错", () => {
  it("AC-6: 异常退出的日志有错误名和用时，不带错误正文；当天记成失败", async () => {
    const lines: string[] = [];
    const db = memoryDb();
    const actual = (): never => {
      throw new TypeError("secret-key-1 正文");
    };
    const now = () => beijing("2026-12-23T09:00:00");
    expect(await reportsWith({ db, now, log: (text) => void lines.push(text), price: { ...PRICE, actual } }).today()).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^早报没有生成：TypeError，用时 \d+ 秒$/);
    expect(await db.reportState("2026-12-23")).toMatchObject({ status: "failed", errorCode: "TypeError" });
  });
});
