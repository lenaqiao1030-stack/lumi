import { REMINDS, type Remind } from "../schemas/chat.js";
import type { Todo } from "../schemas/index.js";

/** 提醒的几档怎么选、算出来是几点。都是纯函数。 */

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /^(\d{2}):(\d{2})$/;
const MINUTE = 60_000;

/** 按钟点算的几档：提前多少分钟 */
const LEAD: Partial<Record<Remind, number>> = { at_time: 0, before_10: 10, before_30: 30, hour_before: 60 };
const DAY_MINUTES = 24 * 60;

export interface When {
  date: string | null;
  time: string | null;
}

/** 认不出来的（以后的版本写的）当作不提醒 */
export function knownRemind(value: string): Remind {
  return REMINDS.find((item) => item === value) ?? "none";
}

function at(date: string, time: string, plusDays = 0): number | null {
  const day = DATE.exec(date);
  const clock = CLOCK.exec(time);
  if (day === null || clock === null) return null;
  return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + plusDays, Number(clock[1]), Number(clock[2]), 0, 0).getTime();
}

/** 这一档落在什么时刻；不提醒是 null。没有钟点时，按钟点算的几档都当作当天 08:00 */
export function remindMs(when: When, value: string): number | null {
  const remind = knownRemind(value);
  if (when.date === null || remind === "none") return null;
  if (remind === "prev_day_2000") return at(when.date, "20:00", -1);
  const lead = LEAD[remind];
  if (lead === undefined || when.time === null) return at(when.date, "08:00");
  const ms = at(when.date, when.time);
  return ms === null ? null : ms - lead * MINUTE;
}

export function todoRemindMs(todo: Todo): number | null {
  return todo.status === "open" && todo.kind === "once" ? remindMs(todo, todo.remind) : null;
}

/** 这件事还能选的几档，从早到晚；事情开始以后的不算 */
function choices(when: When): { remind: Remind; ms: number }[] {
  const start = when.date === null || when.time === null ? null : at(when.date, when.time);
  const usable = REMINDS.filter((remind) => when.time !== null || LEAD[remind] === undefined);
  return usable
    .flatMap((remind) => {
      const ms = remindMs(when, remind);
      return ms === null || (start !== null && ms > start) ? [] : [{ remind, ms }];
    })
    .sort((left, right) => left.ms - right.ms);
}

/** 算出来的时间已经过了：换成后面最近的、还没到的一档；都过了就不提醒 */
export function settleRemind(when: When, value: string, now: Date): Remind {
  const remind = knownRemind(value);
  const ms = remindMs(when, remind);
  if (ms === null) return "none";
  if (ms > now.getTime()) return remind;
  return choices(when).find((item) => item.ms > now.getTime())?.remind ?? "none";
}

/** 「提前 15 分钟」「提前 2 小时」「提前 2 天」 */
function beforeText(minutes: number): string {
  if (minutes % DAY_MINUTES === 0) return `提前 ${String(minutes / DAY_MINUTES)} 天`;
  if (minutes % 60 === 0) return `提前 ${String(minutes / 60)} 小时`;
  return `提前 ${String(minutes)} 分钟`;
}

/** 「提前 N」：有这一档就用，没有就选早一点的；再早也没有了，用最早的 */
function byMinutes(when: When, minutes: number): { remind: Remind; exact: boolean } {
  if (minutes === DAY_MINUTES) return { remind: "prev_day_2000", exact: true };
  if (when.time === null) return { remind: minutes < DAY_MINUTES ? "same_day_0800" : "prev_day_2000", exact: false };
  const leads: readonly Remind[] = ["at_time", "before_10", "before_30", "hour_before"];
  const near = leads.find((remind) => (LEAD[remind] ?? 0) >= minutes);
  if (near !== undefined) return { remind: near, exact: LEAD[near] === minutes };
  const wanted = (at(when.date ?? "", when.time) ?? 0) - minutes * MINUTE;
  const early = choices(when).filter((item) => item.ms <= wanted && LEAD[item.remind] === undefined);
  return { remind: early.at(-1)?.remind ?? "prev_day_2000", exact: early.at(-1)?.ms === wanted };
}

export interface RemindPick {
  remind: Remind;
  /** 和用户要的不一样时，为什么；label 是算出来的时刻 */
  note: ((label: string) => string) | null;
}

/** 用户说的提醒 → 真正设的那一档。没提到时按规则给默认的，不另外说明 */
export function pickRemind(when: When, asked: { remind?: Remind | null; remindBefore?: number | null }, now: Date): RemindPick {
  const before = asked.remindBefore ?? null;
  const said = before !== null || (asked.remind ?? null) !== null;
  if (when.date === null) {
    const wants = before !== null || (said && asked.remind !== "none");
    return { remind: "none", note: wants ? () => "还没说是哪天，先不设提醒。" : null };
  }
  let picked: Remind;
  let note: RemindPick["note"] = null;
  if (before !== null) {
    const { remind, exact } = byMinutes(when, before);
    picked = remind;
    if (!exact) note = (label) => (when.time === null ? `没说几点，提醒先设在 ${label}。` : `没有「${beforeText(before)}」这一档，先设在 ${label} 提醒。`);
  } else {
    picked = asked.remind ?? (when.time === null ? "same_day_0800" : "hour_before");
  }
  if (when.time === null && LEAD[picked] !== undefined) picked = "same_day_0800";
  if (picked === "none") return { remind: "none", note: null };
  const settled = settleRemind(when, picked, now);
  if (settled === picked) return { remind: picked, note };
  if (!said) return { remind: settled, note: null };
  return {
    remind: settled,
    note: settled === "none" ? () => "提醒的时间已经过了，这条不再提醒。" : (label) => `要的提醒时间已经过了，改在 ${label} 提醒。`,
  };
}
