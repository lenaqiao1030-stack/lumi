const WEEK = ["日", "一", "二", "三", "四", "五", "六"] as const;
const DAY_MS = 86_400_000;

/** 今天、明天、后天，这周和下周每一天是几号；这周已经过去的不写。周一是一周的第一天。由代码算好，模型照着抄 */
export function dateTable(today: string): string {
  const start = Date.parse(`${today}T00:00:00Z`);
  const iso = (offset: number): string => new Date(start + offset * DAY_MS).toISOString().slice(0, 10);
  const monday = -((new Date(start).getUTCDay() + 6) % 7);
  const week = (name: string, from: number): string =>
    Array.from({ length: 7 }, (_, index) => (from + index < 0 ? [] : [`${name}${WEEK[(index + 1) % 7] ?? ""} ${iso(from + index)}`])).flat().join("，");
  return [
    "日期对照（这周没写的几天已经过了）：",
    `今天 ${iso(0)}，明天 ${iso(1)}，后天 ${iso(2)}`,
    week("这周", monday),
    week("下周", monday + 7),
  ].join("\n");
}

/** 过了零点还没睡的人说「明早」，多半是指几个小时以后 */
export function lateNight(today: string, clock: string): string {
  const next = new Date(Date.parse(`${today}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  return `现在是 ${clock}，天还没亮。「今晚」「明早」多半指天亮以后，也就是 ${today}；拿不准就先问一句是 ${today} 还是 ${next}，不给卡片。`;
}
