import { afterEach, describe, expect, it, vi } from "vitest";
import { startBriefingTimer } from "../../src/cloud/briefing-schedule.js";
import { beijingDate } from "../../src/pa/clock.js";
import { withCloud } from "../helpers/cloud-harness.js";

const bj = (time: string): Date => new Date(time + "+08:00");
const now = (): Date => new Date();

describe("共享早报的备稿时刻", () => {
  afterEach(() => vi.useRealTimers());

  it("AC-1: 06:40:37 醒来，也按北京 06:45 准时领取，跨年重新计算", async () => {
    vi.useFakeTimers({ now: bj("2026-12-31T06:40:37.123") });
    const days: string[] = [];
    const reports = {
      preparationState: vi.fn(async () => days.some((at) => beijingDate(new Date(at)) === beijingDate(now()))
        ? { day: beijingDate(now()), status: "failed" as const, content: "", attempt: 1, errorCode: "monthly_budget_pricing" }
        : null),
      today: vi.fn(async () => { days.push(now().toISOString()); return null; }),
    };
    const stop = startBriefingTimer({ utcHour: 23, reports, now });
    await vi.advanceTimersByTimeAsync(262_876);
    expect(reports.preparationState).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(days).toEqual(["2026-12-30T22:45:00.000Z"]);
    await vi.advanceTimersByTimeAsync(24 * 3600_000);
    expect(days).toEqual(["2026-12-30T22:45:00.000Z", "2026-12-31T22:45:00.000Z"]);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("AC-1: 睡过 06:45 时马上补查，当天已领取就不重写", async () => {
    vi.useFakeTimers({ now: bj("2027-01-01T06:50:00") });
    const reports = {
      preparationState: vi.fn(async () => ({ day: "2027-01-01", status: "generating" as const, content: "", attempt: 1, errorCode: null })),
      today: vi.fn(async () => null),
    };
    const stop = startBriefingTimer({ utcHour: 23, reports, now });
    expect(reports.preparationState).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(reports.today).not.toHaveBeenCalled();
    stop();
  });

  it("AC-3: 查旧日状态跨过午夜，不提前领走新月的第一份", async () => {
    vi.useFakeTimers({ now: bj("2026-12-31T23:59:59.950") });
    const reports = {
      preparationState: async () => { await new Promise((done) => setTimeout(done, 90)); return null; },
      today: vi.fn(async () => null),
    };
    const stop = startBriefingTimer({ utcHour: 23, reports, now });
    await vi.advanceTimersByTimeAsync(100);
    expect(reports.today).not.toHaveBeenCalled();
    stop();
  });

  it("AC-4: 停止时如果正在读状态，完成后也不能再开始新的一份", async () => {
    vi.useFakeTimers({ now: bj("2027-01-01T06:45:00") });
    const reports = { preparationState: async () => null, today: vi.fn(async () => null) };
    startBriefingTimer({ utcHour: 23, reports, now })();
    await vi.advanceTimersByTimeAsync(10);
    expect(reports.today).not.toHaveBeenCalled();
  });

  it("AC-4: 其他配置保持原来的整点门槛，不在提前 15 分钟时写", async () => {
    vi.useFakeTimers({ now: bj("2027-01-01T08:45:00") });
    const reports = { preparationState: async () => null, today: vi.fn(async () => null) };
    const stop = startBriefingTimer({ utcHour: 1, reports, now });
    await vi.advanceTimersByTimeAsync(899_999);
    expect(reports.today).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reports.today).toHaveBeenCalledOnce();
    stop();
  });
});

it.each([true, false])("AC-5: 只有启用提前备稿的真实页面才携带刷新时间，enabled=%s", async (morningBriefing) => {
  const marker = '<meta name="lumi-briefing-utc-hour" content="23">';
  await withCloud(async ({ visitor }) => {
    const client = visitor();
    expect((await client.get("/")).body).not.toContain(marker);
    await client.join();
    for (const path of ["/", "/news"]) {
      const page = await client.get(path);
      expect(page.status).toBe(200);
      expect(page.body.includes(marker)).toBe(morningBriefing);
      expect(page.body.includes('name="lumi-briefing-wait-ms" content="1000"')).toBe(morningBriefing);
    }
  }, { morningBriefing, now: () => bj("2027-01-01T06:59:59") });
});
