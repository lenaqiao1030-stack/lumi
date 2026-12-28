import { beijingDate } from "../pa/clock.js";
import type { SharedReports } from "./reports.js";

/** 发布按北京时间归日。只有早 7 点这一档需要提前备稿。 */

const HOUR = 60 * 60 * 1000;
const CHECK_MS = 5 * 60_000;
export const MORNING_UTC_HOUR = 23;
export const PREPARE_MINUTES = 15;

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
  leadMs?: number;
  stopped?: () => boolean;
}): { tick(): Promise<void> } {
  let settledDay = "";
  let running = false;
  return {
    async tick() {
      const now = options.now();
      const day = beijingDate(now);
      if (running || settledDay === day || now.getTime() < dueAt(now, options.utcHour).getTime() - (options.leadMs ?? 0)) return;
      running = true;
      try {
        // 今天有记录（写着、写好、没写成）就不再试；重启前花过的钱也算。是不是真能写，由数据库领取决定
        if ((await options.reports.todayState()) !== null) {
          settledDay = day;
          return;
        }
        // 等数据库时可能已停机或跨了北京午夜，不能替次日提前领走额度。
        const mayStart = (): boolean => {
          const checked = options.now();
          return !options.stopped?.() && beijingDate(checked) === day &&
            checked.getTime() >= dueAt(now, options.utcHour).getTime() - (options.leadMs ?? 0);
        };
        if (mayStart()) await options.reports.today(mayStart);
      } catch {
        // 数据库暂时不通：下次再看，不写也不花钱
      } finally {
        running = false;
      }
    },
  };
}

/** 冷启动后先检查一次。临近备稿时间时缩短下一次等待，避免每五分钟轮询带来的整点偏差。 */
export function startBriefingTimer(options: {
  utcHour: number;
  now: () => Date;
  reports: Pick<SharedReports, "today"> & { preparationState: SharedReports["todayState"] };
}): () => void {
  const leadMs = options.utcHour === MORNING_UTC_HOUR ? PREPARE_MINUTES * 60_000 : 0;
  let stopped = false;
  const schedule = createBriefingSchedule({
    utcHour: options.utcHour, now: options.now, leadMs, stopped: () => stopped,
    reports: { today: options.reports.today, todayState: options.reports.preparationState },
  });
  let timer: NodeJS.Timeout;
  function check(): void {
    const now = options.now();
    const untilStart = dueAt(now, options.utcHour).getTime() - leadMs - now.getTime();
    timer = setTimeout(check, untilStart > 0 ? Math.min(CHECK_MS, untilStart) : CHECK_MS).unref();
    void schedule.tick();
  }
  check();
  return () => { stopped = true; clearTimeout(timer); };
}
