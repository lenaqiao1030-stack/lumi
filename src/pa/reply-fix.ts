import { ONLY_ACK } from "./chat-fix.js";
import type { Claim } from "./honest.js";

/** 模型写的回复里，代码能直接改对的几处：照抄材料的日期、已经办成了还说「确认后」的那半句。 */

const LONG = "\\d{4}-\\d{1,2}-\\d{1,2}";
const ANY_DATE = new RegExp(`(?<![\\w/.=+-])(?:${LONG}|\\d{2}-\\d{2})(?![\\w/=+-]|\\.\\d)`, "g");
/** 前面是这些字，后面的数字不是日期 */
const NUMBERED = /(?:电话|手机|编号|单号|订单|号码|尾号|房号|门牌|座位|比分|版本|型号|第)[^，。；,;\n]{0,4}$/;
const UNIT = /^\s*(?:岁|点|时|分|秒|天|周(?![一二三四五六日天])|个|人|位|名|元|块|万|度|℃|%|页|楼|层|号|次|件|条|公里|米|斤|克|小时|月|年|倍|折|集|章|届|期|路|栋|室)/;
const DAY_BEFORE = /(?:今天|明天|后天|昨天|[周期拜][一二三四五六日天])\s?[（(]?$/;
const DAY_AFTER = /^\s?(?:[（(]?(?:周|星期|礼拜)[一二三四五六日天]|截止|之前|以前|前|那天|当天|这天|这一次|开始|出发|到期|为止)/;
const LINK = /^\s?(?:到|至|、|和)\s?$/;

function realDay(year: number, month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 「下周三 12-16 截止」→「下周三 12月16日截止」，不是今年的带年份。known 是这一轮卡片上、看板上有的日期；看不出是日期的不动，引号里是用户的原话也不动 */
export function plainDates(reply: string, today: string, known: readonly string[]): string {
  const quoted = [...reply.matchAll(/「[^」]*」/g)].map((match) => [match.index, match.index + match[0].length] as const);
  const found = [...reply.matchAll(ANY_DATE)].flatMap((match) => {
    const [text, from] = [match[0], match.index];
    const to = from + text.length;
    const [before, after] = [reply.slice(0, from), reply.slice(to)];
    const parts = text.split("-").map(Number);
    const year = parts.length === 3 ? (parts[0] ?? 0) : null;
    const [month = 0, day = 0] = parts.slice(-2);
    // 没写年份的按闰年算，2 月 29 日也认
    if (!realDay(year ?? 2028, month, day)) return [];
    if (NUMBERED.test(before) || UNIT.test(after) || quoted.some(([start, end]) => from > start && to < end)) return [];
    const sure = year !== null || DAY_BEFORE.test(before) || DAY_AFTER.test(after) || known.some((date) => date.slice(5) === text);
    const say = `${year === null || String(year) === today.slice(0, 4) ? "" : `${String(year)}年`}${String(month)}月${String(day)}日`;
    return [{ from, to, sure, say }];
  });
  // 「12-14 到 12-20」：一头是日期，另一头也是
  const linked = (index: number): boolean => [index - 1, index + 1].some((other) => {
    const [one, two] = [found[Math.min(index, other)], found[Math.max(index, other)]];
    return one !== undefined && two !== undefined && found[other]?.sure === true && LINK.test(reply.slice(one.to, two.from));
  });
  let out = "";
  let at = 0;
  for (const [index, { from, to, sure, say }] of found.entries()) {
    if (!sure && !linked(index)) continue;
    out += reply.slice(at, from) + say;
    at = /^ (?!周|星期|礼拜)\p{Script=Han}/u.test(reply.slice(to)) ? to + 1 : to;
  }
  return out + reply.slice(at);
}

const LATER = /确认(?:以后|之后|后|了|一下)|点(?:一下|了)/;
const SETTLED: Partial<Record<Claim, RegExp>> = {
  done: /标(?:记)?(?:成|为|上)?(?:已)?完成|勾掉|划掉|算(?:作|做)?完成/,
  stop: /停(?:掉|止)|不再(?:追踪|盯)|取消追踪/,
};

/** 当场就标完成、停掉了的，不再说「确认后我会标成完成」。目标的达成要确认，说目标的那句不动 */
export function withoutSettled(reply: string, did: ReadonlySet<Claim>, pendingCard: boolean): string {
  const settled = (text: string): boolean => !text.includes("目标") && (["done", "stop"] as const).some((kind) => did.has(kind) && SETTLED[kind]?.test(text) === true);
  let cut = false;
  const kept = (reply.match(/[^。！？!?\n]+[。！？!?\n]*/g) ?? []).map((sentence) => {
    const parts = sentence.match(/[^，,；;]*[，,；;]|[^，,；;]+$/g) ?? [];
    const gone = parts.map((part, index) => settled(part) && LATER.test(parts.slice(0, index + 1).join("")));
    const left = parts.filter((_, index) => gone[index] !== true);
    if (left.length === parts.length) return sentence;
    cut = true;
    // 「确认后」跟着那半句一起去掉了，后面还要确认的补上
    const next = parts.findIndex((_, index) => gone[index] !== true && index > gone.indexOf(true));
    const rest = parts.flatMap((part, index) => {
      if (gone[index] === true) return [];
      if (index !== next) return [part];
      const bare = part.replace(/^(?:并且?|再|然后|同时)/, "");
      return [LATER.test(left.join("")) || !/[记写加存改挪移推调换]|建/.test(bare) ? bare : `确认后${bare}`];
    }).join("").replace(/[，,；;]\s*$/, "。");
    return ONLY_ACK.test(rest.replace(LATER, "").replace(/确认/g, "").replace(/[我就会]/g, "")) ? "" : rest;
  }).join("").trim();
  if (!cut) return reply;
  return kept !== "" ? kept : pendingCard ? "确认后我就记下。" : "好的。";
}

const FORGET = /忘掉|忘了|忘记|(?:别|不要|不用)再?记(?:着|得)?|删掉|删了|删除|去掉/;
const EDGE = /^(?:请|麻烦|帮我|你|把|将|关于|我的?|用户|说过|不?喜欢|[\s，,的])+|(?:[那这](?:一)?[条个件](?:事情?|记忆)?|的(?:事情?|记忆|习惯|偏好)|[吧了呢啊都也给\s的])+$/g;

/** 用户要忘掉的是什么：「把我喜欢爬山那条忘了吧」是「爬山」。拿不准时是 null */
export function forgetName(said: string): string | null {
  const clause = said.split(/[，,。；;！!？?\n]+/).find((part) => FORGET.test(part));
  if (clause === undefined) return null;
  const [before = "", after = ""] = clause.split(FORGET);
  const name = [after, before].map((part) => part.replace(EDGE, "").replace(EDGE, "").replace(/^(?:所有|全部)?(?:[跟和与])?(.+?)(?:有关|相关)$/, "$1")).find((part) => part !== "") ?? "";
  return name === "" || Array.from(name).length > 12 || /^(?:它|他|她|全部|所有|刚才|上面|之前|前面)/.test(name) ? null : name;
}
