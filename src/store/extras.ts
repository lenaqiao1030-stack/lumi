import type { ExtrasFile } from "../schemas/index.js";

/**
 * 新的提醒（准时、提前 10 / 30 分钟）和指定星期几，以前的版本读不懂，写进 todos.json 会让它整页打不开。
 * 所以原文件里写以前认识的、最接近的那个，真正的值另存一份；读的时候合起来。
 * 盯数字的起点和每次的数（watches、runs 的 number）整个另存，原文件里没有这个字段。
 * 退回旧版本后改过的，两边对不上，以原文件为准。
 */

type Extra = ExtrasFile["items"][number];
type Json = Record<string, unknown>;

const LEGACY_REMINDS = new Set(["same_day_0800", "hour_before", "prev_day_2000", "none"]);
const EARLY = new Set(["at_time", "before_10", "before_30"]);

export const EXTRAS_OF: { readonly [name: string]: "todo_extras" | "event_extras" | "watch_extras" | "run_extras" | undefined } = {
  todos: "todo_extras",
  events: "event_extras",
  watches: "watch_extras",
  runs: "run_extras",
};

function isJson(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function legacyRemind(value: string): string {
  if (LEGACY_REMINDS.has(value)) return value;
  return EARLY.has(value) ? "hour_before" : "none";
}

/** 旧版本只有三种：宁可多提醒几天，也不漏 */
function legacyDays(days: readonly number[]): string {
  if (days.every((day) => day <= 5)) return "weekdays";
  return days.every((day) => day >= 6) ? "weekends" : "everyday";
}

/** 提醒和重复放在哪一层：待办是它自己，编辑事件在 payload.fields 里 */
function holderOf(item: Json): Json | null {
  if (!("payload" in item)) return item;
  const payload = item.payload;
  return item.type === "todo_edit" && isJson(payload) && isJson(payload.fields) ? payload.fields : null;
}

function withHolder(item: Json, holder: Json): Json {
  if (!("payload" in item)) return holder;
  return { ...item, payload: { ...(item.payload as Json), fields: holder } };
}

function itemsOf(file: unknown): Json[] {
  return isJson(file) && Array.isArray(file.items) ? file.items.filter(isJson) : [];
}

export function splitExtras(file: unknown): { file: unknown; extras: ExtrasFile } {
  const extras: Extra[] = [];
  const items = itemsOf(file).map((item) => {
    const holder = holderOf(item);
    if (holder === null || typeof item.id !== "string") return item;
    const { remind, repeat } = holder;
    if ("number" in item) {
      const { number, ...plain } = item;
      if (number === undefined) return item;
      extras.push({ id: item.id, number: number as Extra["number"] });
      return plain;
    }
    const extra: Extra = { id: item.id };
    const next: Json = { ...holder };
    if (typeof remind === "string" && legacyRemind(remind) !== remind) {
      extra.remind = remind;
      next.remind = legacyRemind(remind);
    }
    if (isJson(repeat) && Array.isArray(repeat.days)) {
      extra.days = repeat.days as number[];
      next.repeat = { ...repeat, days: legacyDays(extra.days) };
    }
    if (extra.remind === undefined && extra.days === undefined) return item;
    extras.push(extra);
    return withHolder(item, next);
  });
  return { file: extras.length === 0 ? file : { ...(file as Json), items }, extras: { version: 1, items: extras } };
}

export function mergeExtras(file: unknown, extras: ExtrasFile): unknown {
  if (extras.items.length === 0 || !isJson(file) || !Array.isArray(file.items)) return file;
  const byId = new Map(extras.items.map((extra) => [extra.id, extra]));
  const items = file.items.map((item: unknown) => {
    if (!isJson(item) || typeof item.id !== "string") return item;
    const extra = byId.get(item.id);
    const holder = holderOf(item);
    if (extra === undefined || holder === null) return item;
    if (extra.number !== undefined) return { ...item, number: extra.number };
    const next: Json = { ...holder };
    if (extra.remind !== undefined && holder.remind === legacyRemind(extra.remind)) next.remind = extra.remind;
    if (extra.days !== undefined && isJson(holder.repeat) && holder.repeat.days === legacyDays(extra.days)) {
      next.repeat = { ...holder.repeat, days: extra.days };
    }
    return withHolder(item, next);
  });
  return { ...file, items };
}
