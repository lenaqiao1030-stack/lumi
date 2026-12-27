import { beijingDate } from "../pa/clock.js";
import type { SharedReports } from "./reports.js";

/** 什么时候写今天的早报：过了钟点、今天还没试过，就写一次。服务睡过了头，醒来补当天的。 */

const HOUR = 60 * 60 * 1000;

/** 当地这一天里，UTC 钟点等于 utcHour 的那一刻 */
export function dueAt(now: Date, utcHour: number): Date {
  const [year, month, day] = beijingDate(now).split("-").map(Number) as [number, number, number];
  const beijingMidnightUtc = Date.UTC(year, month - 1, day) - 8 * HOUR;
  let due = Date.UTC(year, month - 1, day, utcHour);
  while (due < beijingMidnightUtc) due += 24 * HOUR;
  while (due >= beijingMidnightUtc + 24 * HOUR) due -= 24 * HOUR;
  return new Date(due);
}

export function createBriefingSchedule(options: {
  utcHour: number;
  now: () => Date;
  reports: Pick<SharedReports, "today" | "todayState">;
}): { tick(): Promise<void> } {
  let settledDay = "";
  let running = false;
  return {
    async tick() {
      const now = options.now();
      const day = beijingDate(now);
      if (running || settledDay === day || now.getTime() < dueAt(now, options.utcHour).getTime()) return;
      running = true;
      try {
        // 今天有记录（写着、写好、没写成）就不再试；重启前花过的钱也算。是不是真能写，由数据库领取决定
        if ((await options.reports.todayState()) === null) await options.reports.today();
        else settledDay = day;
      } catch {
        // 数据库暂时不通：下次再看，不写也不花钱
      } finally {
        running = false;
      }
    },
  };
}
