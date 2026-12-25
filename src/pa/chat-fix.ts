import type { AutoWatch, ChatOutput, DraftTodo } from "../schemas/chat.js";
import { pieces, sharedWords } from "./match.js";

/** 模型的回答里，代码能看准、能直接改对的几处 */

/** 两条追踪盯的是同一件事 */
export function sameWatch(left: string, right: string): boolean {
  const squash = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  if (squash(left) === squash(right)) return true;
  const [mine, theirs] = [pieces(left), pieces(right)];
  const [small, big] = mine.size <= theirs.size ? [mine, theirs] : [theirs, mine];
  return small.size > 3 && [...small].filter((piece) => big.has(piece)).length / big.size >= 0.8;
}

/**
 * 同一句里内容一样的追踪只留一条，挂在待办上的优先。
 * linked：这条自动追踪真的会建，而且挂得到一件待办或目标上。
 */
export function fitWatches(output: ChatOutput, linked: (auto: AutoWatch) => boolean): ChatOutput {
  const seen: string[] = [];
  const once = (draft: DraftTodo): DraftTodo => {
    const query = draft.watchQuery;
    if (query === null) return draft;
    if (seen.some((item) => sameWatch(item, query))) return { ...draft, watchQuery: null };
    seen.push(query);
    return draft;
  };
  const card = output.card?.kind === "todo" ? once(output.card) : output.card;
  const next: ChatOutput = { ...output, card, ...(output.more == null ? {} : { more: output.more.map((item) => (item.kind === "todo" ? once(item) : item)) }) };
  const auto = output.autoWatch ?? null;
  if (auto === null) return next;
  if (seen.some((query) => sameWatch(query, auto.query))) return { ...next, autoWatch: null };
  if (card?.kind === "goal" && card.withGoalWatch !== null && sameWatch(card.withGoalWatch, auto.query)) return { ...next, autoWatch: null };
  if (card?.kind !== "watch" || !sameWatch(card.query, auto.query)) return next;
  if (!linked(auto)) return { ...next, autoWatch: null };
  // 卡片没了，「确认后」那几句也不能留
  const kept = sentences(output.reply).filter((sentence) => !/确认|点一下/.test(sentence)).join("").trim();
  return { ...next, intent: "answer", card: null, reply: kept === "" ? "好，有变化告诉你。" : kept };
}

function sentences(text: string): string[] {
  return text.match(/[^。！？!?\n]+[。！？!?\n]*/g) ?? [];
}

const DAILY = /每天|每日|每晚|每早|天天|每个?(?:早上|晚上|上午|下午|中午|工作日)/;
const WITHIN = /从.{1,12}(?:到|至)|(?:到|至).{1,10}(?:为止|之前|前)|连续.{0,3}[天周]|(?:接下来|未来|这)[一二两三四五六七八九十几\d]+[天周]|(?:今天|明天|后天|[号日天]|[周期拜][一二三四五六日天末])(?:到|至)/;
/** 每月、每年、隔天：还不会的重复 */
const NOT_YET = /每(?:个)?(?:月|季度|年)|隔(?:一)?[天周日]|每隔|每(?:两|二|三|四|五|六|\d+)(?:天|周|个月)|双周|单双周/;
const TOLD_ONCE = /只(?:先|能先)?记|这一次|第一次|下一次/;

/**
 * 一句话里说了几件时，说这一件的是哪几个半句。每件认说得最像它的那一句；
 * 谁都不是的半句（「从明天到周日」）算在紧挨着的前后两件上。只有一件时是整句。
 */
function partAbout(said: string, title: string, titles: readonly string[]): string {
  if (titles.length < 2) return said;
  const clauses = said.split(/[，,。；;！!？?\n]+/).filter((part) => part.trim() !== "");
  const bestOf = (name: string): number => {
    const scores = clauses.map((clause) => sharedWords(clause, name));
    const top = Math.max(0, ...scores);
    return top === 0 ? -1 : scores.indexOf(top);
  };
  const mine = bestOf(title);
  if (mine < 0) return "";
  const taken = new Set(titles.map(bestOf));
  let [from, to] = [mine, mine];
  while (from > 0 && !taken.has(from - 1)) from -= 1;
  while (to + 1 < clauses.length && !taken.has(to + 1)) to += 1;
  return clauses.slice(from, to + 1).join("，");
}

/** 这一件是还不会的重复，卡片上只有一次：卡片旁边要补的那句。回复已经说清了就不补 */
export function onceNote(card: { title: string; when: string | null }, said: string, reply: string, titles: readonly string[]): string | null {
  const part = partAbout(said, card.title, titles);
  if (DAILY.test(part) && WITHIN.test(part)) return TOLD_ONCE.test(reply) ? null : `现在还不能按起止日期重复，只先记${card.when === null ? "" : `${card.when}这`}一次。`;
  return NOT_YET.test(part) && !/重复|下一次|这一次|先记/.test(reply) ? "现在还不能按这个频率重复，先记下一次的。" : null;
}

/** 卡片只记一次时，回复里不留「每天都会提醒」 */
export function withoutDaily(reply: string): string {
  if (TOLD_ONCE.test(reply)) return reply;
  const kept = sentences(reply).filter((sentence) => !DAILY.test(sentence)).join("").trim();
  return kept === "" ? "确认后我就记下。" : kept;
}

type Item = NonNullable<ChatOutput["more"]>[number];

/** 顺口说的习惯已经记进记忆了，又当成一件待办：不要那件待办。明说要提醒、要记成待办的照留 */
export function withoutMemory<T extends Item>(items: readonly T[], memory: string | null, said = ""): T[] {
  if (memory === null || /提醒我|待办/.test(said)) return [...items];
  const bare = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/^(?:用户|我)/, "").replace(/[^\p{L}\p{N}]/gu, "");
  return items.filter((item) => item.kind !== "todo" || item.date !== null || item.repeat != null || bare(item.title) !== bare(memory));
}

/** 卡片没了，「确认后我就记下」也不能留 */
export function withoutConfirm(reply: string, instead: string): string {
  const kept = sentences(reply).filter((sentence) => !/确认|点一下|待办/.test(sentence)).join("").trim();
  return kept === "" ? instead : kept;
}

/** 同一条拆成两张修改卡的，合成一张 */
export function mergeEdits(items: readonly Item[]): Item[] {
  const out: Item[] = [];
  for (const item of items) {
    const at = item.kind === "edit" ? out.findIndex((other) => other.kind === "edit" && other.target === item.target && other.id === item.id) : -1;
    const old = out[at];
    if (item.kind === "edit" && old?.kind === "edit") out[at] = { ...old, changes: { ...old.changes, ...item.changes } };
    else out.push(item);
  }
  return out;
}

/** 只有对方系统里看得到的：等位、余票、柜台库存 */
const UNSEEN = "(?:余票|等位|叫号|排队|空位|排到(?:号|你)|有没有空?[位座票]|有空?位[子置了]|有座|(?:柜台|门店|专柜|店里|店内)[^，,。；;]{0,8}(?:库存|有货|现货|到货))";
const HIDDEN = new RegExp(UNSEEN);
/** 会公开发布的，照旧能盯 */
const PUBLISHED = /放票|放号|开票|开售|售票|降价|涨价|票价|座位图|座位表|营业时间|开放时间|公告|价格/;
/** 去盯它，或者它有了就来说。「提醒你去排队」是让用户自己去，不算 */
const PROMISE = new RegExp(`盯|留意|关注|${UNSEEN}.*(?:(?:告诉|通知|喊|叫|提醒)你|跟你(?:说|讲))`);
const YOURSELF = /你(?:可以|得|要|自己)|提醒你(?:自己)?[^，,。]{0,8}[看查刷问买订抢]/;
const CANNOT = /不[了到能会]|没法|无法|没办法/;
/** 没有追踪了，还说会去看、会来说 */
const WATCHING = /每天.{0,4}[查看]|盯|留意|关注|(?:告诉|通知|喊|叫)你/;
/** 去掉答应的那半句以后，悬在那里的条件 */
const DANGLING = /^(?:如果|要是|只要|等)|的话[，,]?$|时[，,]$/;
const ASK_WHICH = /哪(?:一)?(?:家|个|间|班|趟|款)|店名|名字|叫什么/;
/** 只是应一声 */
export const ONLY_ACK = /^(?:好的?|好嘞|行|嗯+|可以|没问题|收到|明白了?|知道了|[\s，,。；;！!])*$/;

export function unseen(text: string): boolean {
  return HIDDEN.test(text) && !PUBLISHED.test(text);
}

/** 盯不了的是哪一样 */
function unseenText(texts: readonly string[]): string {
  const names = texts.map((text) => (/余票|有没有票/.test(text) ? "余票" : /库存|有货|现货|到货/.test(text) ? "柜台库存" : "有没有空位"));
  return `${[...new Set(names)].join("、")}只有对方系统里看得到，我盯不了。`;
}

/** 盯不了的不答应：去掉那几条追踪和回复里答应的话，直说盯不了 */
export function refuseUnseen(output: ChatOutput): ChatOutput {
  const bad = (query: string | null | undefined): boolean => query != null && unseen(query);
  const clean = <T extends Item>(item: T): T => (item.kind === "todo" && bad(item.watchQuery) ? { ...item, watchQuery: null } : item);
  const { card, reply } = output;
  const noCard = card?.kind === "watch" && bad(card.query);
  const cards = [...(card === null || noCard ? [] : [card]), ...(output.more ?? [])];
  const queries = [card?.kind === "watch" ? card.query : null, card?.kind === "goal" ? card.withGoalWatch : null, output.autoWatch?.query, ...cards.map((item) => (item.kind === "todo" ? item.watchQuery : null))].filter((query) => query != null);
  const dropped = queries.filter(unseen);
  const watching = queries.length > dropped.length;
  const promised = (part: string): boolean => unseen(part) && PROMISE.test(part) && !YOURSELF.test(part) && !CANNOT.test(part);
  const removed: string[] = [];
  let kept = sentences(reply).map((sentence) => {
    const parts = sentence.match(/[^，,：:]*[，,：:]|[^，,：:]+$/g) ?? [];
    const out = parts.filter(promised);
    if (out.length === 0) return sentence;
    removed.push(...out);
    const left = parts.filter((part) => !promised(part) && (watching || !WATCHING.test(part) || CANNOT.test(part) || PUBLISHED.test(part)));
    while (DANGLING.test(left.at(-1) ?? "")) left.pop();
    const rest = left.join("").replace(/[，,：:]\s*$/, "。");
    return ONLY_ACK.test(rest) ? "" : rest;
  });
  if (removed.length === 0 && dropped.length === 0) return output;
  // 一张卡都没有、又盯不了，就不用再问是哪家了；问来是要盯别的（营业时间）照问
  if (cards.length === 0) {
    kept = kept.map((sentence) => {
      if (PUBLISHED.test(sentence)) return sentence;
      const parts = sentence.match(/[^，,]*[，,]|[^，,]+$/g) ?? [];
      const left = parts.filter((part) => !ASK_WHICH.test(part) || CANNOT.test(part) || /不管|无论/.test(part));
      const rest = left.join("").replace(/[，,]\s*$/, "。");
      return left.length === parts.length ? sentence : ONLY_ACK.test(rest) ? "" : rest;
    });
  }
  const left = noCard ? withoutConfirm(kept.join(""), "") : kept.join("").trim();
  const told = /盯不了|看不到|没法盯|不能盯/.test(left);
  return {
    ...output,
    reply: told ? left : left + unseenText([...removed, ...dropped]),
    ...(noCard ? { intent: "answer" as const, card: null } : { card: card === null ? null : card.kind === "todo" ? clean(card) : card.kind === "goal" && bad(card.withGoalWatch) ? { ...card, withGoalWatch: null } : card }),
    ...(output.more == null ? {} : { more: output.more.map(clean) }),
    ...(bad(output.autoWatch?.query) ? { autoWatch: null } : {}),
  };
}

/** 问日子的「哪个周五」不算；品牌、型号、店名要是在问的才算，「盯着这个品牌的上新吗」不算 */
const WHICH_ONE = new RegExp([
  "哪(?:一)?(?:家|个|场|部|位|款|所|班|趟|间|种|支|本)(?!时|日|月|点|钟|周|星期|礼拜|天|号|提醒|目标|待办)",
  "叫什么|什么(?:名字|店名|品牌|牌子|型号)",
  "(?:告诉我|说一下|说说|补充)[^，。；！？?]{0,12}(?:店名|名字|品牌|型号)|(?:店名|品牌|型号)[^，。；！？?]{0,6}(?:告诉我|说一下|是什么|是哪|呢|是[？?])",
  "(?<!这个|那个|这款|该)(?:店名|品牌|型号)[？?]",
].join("|"));

/** 在问是哪家、哪个、哪场的那几句。问几点、要不要提醒的不算 */
export function asksWhich(reply: string): string[] {
  return sentences(reply).filter((sentence) => WHICH_ONE.test(sentence) && /[？?]|告诉我|说一下|是哪|呢/.test(sentence) && !/不管|无论/.test(sentence));
}

/** 还在问是哪个，就是说不清盯谁：先不带追踪。几件事时只去掉问的那件，分不出来就不动 */
export function withoutUnclear(output: ChatOutput): ChatOutput {
  const asked = asksWhich(output.reply).join("");
  if (asked === "") return output;
  const names = [output.card, ...(output.more ?? [])].flatMap((item) => (item?.kind === "todo" ? [`${item.title} ${item.watchQuery ?? ""}`] : item?.kind === "goal" ? [`${item.title} ${item.withGoalWatch ?? ""}`] : item == null ? [] : [""]));
  if (output.autoWatch != null) names.push(output.autoWatch.query);
  const scores = names.map((name) => sharedWords(asked, name));
  const top = Math.max(0, ...scores);
  const unclear = names.length === 1 ? 0 : top > 0 && scores.filter((score) => score === top).length === 1 ? scores.indexOf(top) : -1;
  if (unclear < 0) return output;
  const first = output.card === null ? 0 : 1;
  const { card } = output;
  if (output.autoWatch != null && unclear === names.length - 1) return { ...output, autoWatch: null };
  if (first === 1 && unclear === 0) {
    return { ...output, card: card?.kind === "todo" ? { ...card, watchQuery: null } : card?.kind === "goal" ? { ...card, withGoalWatch: null } : card };
  }
  return { ...output, more: (output.more ?? []).map((item, index) => (index + first === unclear && item.kind === "todo" ? { ...item, watchQuery: null } : item)) };
}
