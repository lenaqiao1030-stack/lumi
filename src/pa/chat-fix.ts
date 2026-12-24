import type { AutoWatch, ChatOutput, DraftTodo } from "../schemas/chat.js";
import { pieces } from "./match.js";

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
  const next: ChatOutput = { ...output, card, ...(output.more == null ? {} : { more: output.more.map(once) }) };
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

/** 「从明天到周日每天」这样有起止的重复还不会。卡片只有第一次，回复就得说清；没说清时返回改好的回复 */
export function onlyFirstTime(reply: string, said: string, when: string | null): string | null {
  if (!DAILY.test(said) || !WITHIN.test(said)) return null;
  if (/只(?:先|能先)?记|这一次|第一次|下一次/.test(reply)) return null;
  const kept = sentences(reply).filter((sentence) => !DAILY.test(sentence)).join("").trim();
  return `${kept === "" ? "确认后我就记下。" : kept}现在还不能按起止日期重复，只先记${when === null ? "" : `${when}这`}一次。`;
}

/** 顺口说的习惯已经记进记忆了，又当成一件待办：不要那件待办 */
export function withoutMemory(drafts: DraftTodo[], memory: string | null): DraftTodo[] {
  if (memory === null || drafts.length < 2) return drafts;
  const bare = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/^(?:用户|我)/, "").replace(/[^\p{L}\p{N}]/gu, "");
  return drafts.filter((draft) => draft.date !== null || draft.repeat != null || bare(draft.title) !== bare(memory));
}
