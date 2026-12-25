import { localDate } from "../../pa/clock.js";
import { escapeHtml } from "../../page/render.js";
import { COPY } from "../copy.js";

/** 全站的「改日期」都是这一个链接:有脚本时就地打开日期选择,没有脚本时打开改日期弹窗 */
export function renderDateLink(input: {
  todo: { id: string; title: string; date: string | null };
  /** 打开时已经选好的日期和时间 */
  date: string | null;
  time: string | null;
  now: Date;
  csrf: string;
  ret: string;
  className?: string;
  cardId?: string;
  /** 一张卡里列了几个新时间时，链接上直接写那个时间 */
  label?: string;
  /** 同一件待办的几个新时间：日期选择里的快捷选项换成它们 */
  times?: readonly { text: string; date: string; time: string | null }[];
}): string {
  const { todo, date, time } = input;
  const query = [`dialog=date:${todo.id}`, ...(date === null ? [] : [`d=${date}`]), ...(time === null || time === "" ? [] : [`t=${time}`])].join("&");
  const data: Record<string, string> = {
    pick: todo.id,
    title: todo.title,
    old: todo.date ?? "",
    date: date ?? "",
    time: time ?? "",
    today: localDate(input.now),
    csrf: input.csrf,
    ret: input.ret,
    card: input.cardId ?? "",
    ...(input.times === undefined ? {} : { times: JSON.stringify(input.times.map((one) => [one.text, one.date, one.time ?? ""])) }),
  };
  const attrs = Object.entries(data).map(([name, value]) => ` data-${name}="${escapeHtml(value)}"`).join("");
  const cls = input.className === undefined ? "" : ` class="${input.className}"`;
  return `<a${cls} href="${escapeHtml(`${input.ret}?${query}`)}"${attrs}>${escapeHtml(input.label ?? COPY.suggestChangeDate)}</a>`;
}
