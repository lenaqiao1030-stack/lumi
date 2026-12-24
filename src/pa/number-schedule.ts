import type { Run, Watch } from "../schemas/index.js";
import { shiftDate } from "./attention.js";
import { localDate } from "./clock.js";
import { numberRuleOf } from "./number-rule.js";
import type { Rules } from "./rules.js";
import { atLocal } from "./timers.js";

/** 盯数字的几天查一次：记到数以后歇几天，没记到的第二天照样查。纯函数。 */

type Every = Pick<Rules["watch"], "checkAt" | "numberEveryDays">;

const squash = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
const newest = (runs: readonly Run[]): Run | undefined =>
  runs.reduce<Run | undefined>((best, run) => (best === undefined || run.createdAt >= best.createdAt ? run : best), undefined);

/** 「每天」「每三天」 */
export function everyText(days: number): string {
  return `每${["", "", "两", "三", "四", "五", "六", "七"][days] ?? ""}天`;
}

/** 上次记到数以后，歇到什么时候；不用歇就是 null */
export function restUntil(watch: Watch, runs: readonly Run[], every: Every, now: Date): string | null {
  if (every.numberEveryDays <= 1 || watch.number === undefined) return null;
  // 到期的不歇，到点就收；换了盯的东西，原来记的数不算
  if (watch.until !== null && watch.until < localDate(now)) return null;
  if (squash(numberRuleOf(watch.query)?.subject ?? "") !== squash(watch.number.subject)) return null;
  const last = newest(runs.filter((run) => run.watchId === watch.id && run.number !== undefined && run.number.state !== "none"));
  if (last === undefined) return null;
  const day = shiftDate(localDate(new Date(last.createdAt)), every.numberEveryDays);
  const at = day === null ? null : atLocal(day, every.checkAt);
  return at === null || at <= now.getTime() ? null : new Date(at).toISOString();
}

/** 下次哪天查；每天都查的、还没查过的、一会儿就重试的不用说，是 null */
export function nextNumberDay(watch: Watch, runs: readonly Run[], every: Every, now: Date): { day: string; ends: boolean } | null {
  if (every.numberEveryDays <= 1 || watch.status !== "active" || numberRuleOf(watch.query) === null) return null;
  const last = newest(runs.filter((run) => run.watchId === watch.id));
  if (last === undefined || last.status === "failed") return null;
  const today = localDate(now);
  const rest = restUntil(watch, runs, every, now);
  const slot = atLocal(today, every.checkAt);
  const looked = slot !== null && new Date(last.createdAt).getTime() >= slot;
  const day = rest !== null ? localDate(new Date(rest)) : looked ? shiftDate(today, 1) : today;
  if (day === null) return null;
  return watch.until !== null && watch.until < day ? { day: watch.until, ends: true } : { day, ends: false };
}
