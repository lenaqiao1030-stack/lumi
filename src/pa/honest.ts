import { sharedWords } from "./match.js";

/** 嘴上说做了就必须真的做了：回复里说「已完成」「已停止」「已记下」，数据里没有对应变化的，换成老实话。 */

export type Claim = "done" | "stop" | "delete" | "save" | "watch" | "change";

const DONE_BY = "(?:帮你|替你|给你|为你)?(?:把[^，。！？；\\n]{1,40}?)?";
const claim = (after: string, bare: string): RegExp => new RegExp(`已经?${DONE_BY}(?:${after})|(?:${bare})(?:了|好了|啦)`);

const CLAIMS: readonly { kind: Claim; pattern: RegExp }[] = [
  { kind: "done", pattern: claim("标记?(?:为|成)?(?:已)?完成|完成|勾选|勾掉|划掉", "标(?:记)?(?:为|成)?(?:已)?完成|勾掉|划掉") },
  { kind: "stop", pattern: claim("停止|停掉|停了|取消追踪|移除", "停掉|停止追踪|取消追踪|帮你停") },
  { kind: "delete", pattern: claim("删除|删掉|删了|取消", "删掉|删除|帮你删") },
  { kind: "watch", pattern: claim("(?:在|开始)?(?:追踪|盯着|盯上)", "开始追踪|开始盯|盯上") },
  { kind: "change", pattern: claim("改到|改成|改为|改好|修改|更新|调整|推迟|提前到", "改好|改到[^，。！？；\\n]{1,16}|改成[^，。！？；\\n]{1,16}|调整好") },
  { kind: "save", pattern: claim("记下|记住|记录|记为|记成|记到|记好|加入|加上|加到|添加|保存|新建|创建|建好|设好|设置|安排", "记下|记住|记好|记上|加好|加上|加入待办|设好|设置好|安排好|建好|添加好") },
];

/** 还没做、不打算做、问句，都不算「说做了」 */
const NOT_YET = /确认后|确认之后|点(?:一下|了|击|「)|如果|要是|只要|之后|以后|等你|等到|要不要|是否|可以|能|会|没有|没|还未|尚未|未|不/;
const ASKING = /[？?]|吗|什么|怎么|多少|几点|哪/;
/** 句子一上来就说做了，或者主语是「我」「这条」：说的是 Lumi 自己 */
const SELF = /^(?:好的?|行|可以|嗯|收到|明白|了解|没问题|恭喜你?|都|我|这[条件个]?事?|那[条件个]?事?|它|全部|两[条件]|待办|追踪|提醒|就|也|先|[「」，、,\s])*$/;

/** 问的是前面整句对不对 */
const TAG = /^\s*(?:这样|都)?(?:对吗|对吧|对不对|是吗|是吧|是不是|可以吗|行吗|好吗|没错吧|还是)/;

/** 问号只管自己那个分句：「已经加到待办了，要不要也盯一下价格？」前半句照样说了做了 */
function statedPart(sentence: string): string {
  if (!/(?:[？?]|吗[。.]?)\s*$/.test(sentence)) return sentence;
  const at = Math.max(...["，", ",", "；", ";"].map((mark) => sentence.lastIndexOf(mark)));
  return at < 0 || TAG.test(sentence.slice(at + 1)) ? "" : sentence.slice(0, at + 1);
}

export function claimsIn(whole: string, said: string, titles: readonly string[]): Claim[] {
  const sentence = statedPart(whole);
  const found: Claim[] = [];
  for (const { kind, pattern } of CLAIMS) {
    const match = pattern.exec(sentence);
    if (match === null) continue;
    const head = sentence.slice(0, match.index);
    if (NOT_YET.test(head)) continue;
    // 「你已经完成了一半」说的是你
    if (/你(?:们)?(?:都|也)?$/.test(head) && !/[帮替给为]你$/.test(head)) continue;
    const clause = head.split(/[，,；;：:]/).at(-1) ?? "";
    const own = SELF.test(clause) || (!ASKING.test(said) && (sharedWords(said, clause) > 0 || titles.some((title) => sharedWords(title, clause) > 0)));
    if (own) found.push(kind);
  }
  return found;
}

const HONEST: Record<Claim, string> = {
  done: "还没有标完成，看板没有变。告诉我是哪一条，我来标。",
  stop: "还没有停，追踪没有变。告诉我是哪一条，我来停。",
  delete: "还没有删，看板没有变。告诉我是哪一条，我先给你确认。",
  watch: "还没有开始追踪。告诉我要盯哪一个，我先给你确认。",
  change: "还没有改。告诉我是哪一条、改成什么，我先给你确认。",
  save: "这句还没有记下来。要记成待办的话，再跟我说一遍要做什么、哪天做。",
};
const NEEDS_CONFIRM = "确认后才算数。";

/** 一句里只去掉说做了的那半句：「记下了，每天晚上十点背单词，确认后我就加入待办。」留后面的 */
function dropClaims(sentence: string, missing: (text: string) => boolean): string {
  const parts = sentence.match(/[^，,；;]*[，,；;]|[^，,；;]+$/g) ?? [];
  while (parts.length > 0 && missing(parts.join(""))) {
    const at = parts.findIndex((_, index) => missing(parts.slice(0, index + 1).join("")));
    parts.splice(at < 0 ? parts.length - 1 : at, 1);
  }
  return parts.join("").replace(/^(?:并且?|而且|然后|所以|不过|但是?)/, "").replace(/[，,；;]\s*$/, "。");
}

/**
 * backed：这一轮真的做了，或者早先已经是这样。
 * 没有卡片时，没有对应变化的那几句去掉，按说的那件事讲清楚；有卡片等着确认时只去掉那半句，没说确认后的补一句确认后才算数。
 */
export function honestReply(input: {
  reply: string;
  said: string;
  titles: readonly string[];
  backed: (claim: Claim) => boolean;
  pendingCard: boolean;
}): string {
  const sentences = input.reply.match(/[^。！？!?\n]+[。！？!?\n]*|[。！？!?\n]+/g) ?? [input.reply];
  const empty: Claim[] = [];
  const missingIn = (text: string): Claim[] => claimsIn(text.trim(), input.said, input.titles).filter((kind) => !input.backed(kind));
  const kept = sentences.map((sentence) => {
    const missing = missingIn(sentence);
    empty.push(...missing);
    if (missing.length === 0) return sentence;
    return input.pendingCard ? dropClaims(sentence, (text) => missingIn(text).length > 0) : "";
  });
  const first = empty[0];
  if (first === undefined) return input.reply;
  const rest = kept.join("").trim();
  // 只剩一句「好」会让人以为办成了
  const keep = Array.from(rest.replace(/[^\p{L}\p{N}]/gu, "")).length > 4 ? rest : "";
  if (!input.pendingCard) return keep + HONEST[first];
  return /确认(?:以后|之后|后)/.test(keep) ? keep : keep + NEEDS_CONFIRM;
}
