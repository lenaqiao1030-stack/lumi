const WEEK = ["日", "一", "二", "三", "四", "五", "六"] as const;

/** 写结论的模型不知道今天是几号。日期用任务里的,星期从日期算,都不看服务器时钟 */
export function todayLine(today: string): string {
  return `今天是 ${today}(星期${WEEK[new Date(`${today}T00:00:00Z`).getUTCDay()] ?? "日"})。`;
}

/** 追踪结论、复查、资料和清单共用 */
export const DATE_RULE =
  "先拿查到的日期和今天比。已经过去的（上一届、去年的活动）不写成将要发生，写明是哪一年、已经结束；有下一次的消息就写下一次，没有就写还没公布。不是今年的日期一律带年份。";
