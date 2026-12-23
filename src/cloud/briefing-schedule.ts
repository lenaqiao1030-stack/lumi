import { localDate } from "../pa/clock.js";
import type { SharedReports } from "./reports.js";

/** 什么时候写今天的早报：过了钟点、今天还没试过，就写一次。服务睡过了头，醒来补当天的。 */

const HOUR = 60 * 60 * 1000;

/** 当地这一天里，UTC 钟点等于 utcHour 的那一刻 */
export function dueAt(now: Date, utcHour: number): Date {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const due = new Date(midnight);
  due.setUTCHours(utcHour, 0, 0, 0);
  if (due.getTime() < midnight.getTime()) return new Date(due.getTime() + 24 * HOUR);
  if (due.getTime() >= midnight.getTime() + 24 * HOUR) return new Date(due.getTime() - 24 * HOUR);
  return due;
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
      const day = localDate(now);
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
