/**
 * 动手之前，看用户那句话是不是真的在说这一件。都不用模型。
 * 只在看得准时拦：用户没说出名字（「那条」「第二个」「弄好了」），就不拦。
 */

export type ActKind = "done" | "stop" | "delete";

const TIME = "(?:今天|明天|后天|昨天|前天|今早|今晚|明早|明晚|昨晚|早上|上午|中午|下午|晚上|凌晨|周末|(?:这|下|上|本)个?(?:周|星期|礼拜)[一二三四五六日天]?|(?:周|星期|礼拜)[一二三四五六日天]|(?:\\d{1,2}|[一二三四五六七八九十]{1,3})(?:点半?|号|月)|\\d{1,2}:\\d{2})";
const ORDINAL = "(?:第[一二三四五六七八九十\\d]+|最后|最[上下前后]面?|[前后上下]面|[前后]一)";
/** 说法本身和指代，不是事情的名字 */
const PHRASE = new RegExp(`${TIME}|${ORDINAL}|已经|终于|总算|刚刚|刚才|不用|不要|不再|别再|不必|无需|不想|完成|做完|搞定|弄好|弄完|办好|办完|取消|删掉|删除|去掉|移除|停掉|停止|盯着|盯|追踪|关注|留意|提醒|待办|事情|任务|看板|清单|列表|帮我|给我|麻烦|一下|可以|现在|这下|全部|所有|它们|他们`, "g");
const PARTICLES = "的了吧啊呀呢嘛哦哈啦呗吗着过我你您是在就也和跟与及把被好完掉";
const EMPTY = new Set(`${PARTICLES}他她它们有还又再都或给让到去来从对于这那哪个条件项些很太真不没别要会能想该先才只一二两三四五六七八九十几事儿上下里得地行嗯算已停删`);
/** 做什么都能配的动词：单凭它对不上哪一件 */
const COMMON_VERB = new Set("买取拿弄做办搞写寄交付发送看订约收领");
const LATIN_EMPTY = new Set(["ok", "done", "stop", "delete", "cancel", "the", "one", "that", "this", "it", "please", "finished", "is", "with"]);

const plain = (text: string): string => text.normalize("NFKC").toLowerCase();

function units(text: string): string[] {
  return plain(text).match(/[a-z]+|\d+|\p{L}/gu) ?? [];
}

/** 话里真正说到的字：中文按字，英文按词 */
function nameIn(clause: string): string[] {
  return units(plain(clause).replace(PHRASE, " ")).filter((unit) => !EMPTY.has(unit) && !COMMON_VERB.has(unit) && !LATIN_EMPTY.has(unit) && !(unit.length === 1 && /[a-z\d]/.test(unit)));
}

const isName = (found: readonly string[]): boolean => found.length > 1 || found.some((unit) => /^[a-z]{2,}$/.test(unit));

function clausesOf(said: string): string[] {
  return plain(said).split(/[，,。.；;！!？?、\n]+|但是|不过|可是|只是|然后/).map((part) => part.trim()).filter((part) => part !== "");
}

const matched = (clause: string, title: string): string[] => {
  const known = new Set(units(title));
  return [...new Set(nameIn(clause))].filter((unit) => known.has(unit));
};

/** 标题里有几个字在这句里；「取」「烤」「二」这种能分清两件事的也算 */
function score(clause: string, title: string): number {
  const said = new Set(units(clause));
  return [...new Set(units(title))].filter((unit) => said.has(unit) && !PARTICLES.includes(unit)).length;
}

/** 说这件事说得最清楚的那半句；一样清楚取后说的 */
function clauseAbout(said: string, title: string): string | null {
  let best: { clause: string; score: number } | null = null;
  for (const clause of clausesOf(said)) {
    if (matched(clause, title).length === 0) continue;
    const value = score(clause, title);
    if (best === null || value >= best.score) best = { clause, score: value };
  }
  return best?.clause ?? null;
}

const CUE: Record<ActKind, RegExp> = {
  done: /[了完好过啦]|搞定|结束|ok|done/,
  stop: /不用|不要|不必|别|停|取消|不盯|不看|不关心|算了|删|stop/,
  delete: /删|取消|去掉|不要|不用|不做|不去|算了|移除|delete|cancel/,
};
const POINTING = new RegExp(`^(?:把|就)?(?:这|那|它|${ORDINAL})`);
/** 说的是怎么样了，不是在报名字 */
const TELLING = /[了过太不没已很]/;
const OPENER = /^(?:好了?|好的|嗯+|行|ok|对了|哦|那)$/;

/** 用户说出名字的那几个半句。有一处只是「那条」「弄好了」、没说名字时是空的：照前面的对话来 */
function namedClauses(said: string, kind: ActKind): string[] {
  const clauses = clausesOf(said).filter((clause) => !OPENER.test(clause));
  const cued = clauses.some((clause) => CUE[kind].test(clause));
  const named: string[] = [];
  for (const [index, clause] of clauses.entries()) {
    if (cued && !CUE[kind].test(clause)) continue;
    const rest = clause.replace(PHRASE, " ").trim().replace(/[了啦吧啊呀\s]+$/, "");
    const pointing = POINTING.test(clause);
    // 「机票降价，不用盯了」：名字在前半句
    const before = pointing ? undefined : clauses[index - 1];
    if (isName(nameIn(clause)) && !(pointing && TELLING.test(rest))) named.push(clause);
    else if (before !== undefined && isName(nameIn(before)) && !TELLING.test(before)) named.push(before);
    // 「搬家公司那条不要了，删了吧」：后半句说的还是前面那件
    else if (pointing || named.length === 0) return [];
  }
  return named;
}

/** 用户说出了名字，和这一件（连同它挂着的待办、目标）没有一个字对得上 */
export function namesAnother(said: string, kind: ActKind, about: readonly string[]): boolean {
  if (namedClauses(said, kind).length === 0) return false;
  return about.every((title) => clausesOf(said).every((clause) => matched(clause, title).length === 0));
}

/** 没找到时，写用户说的那个名字。known 是已经对上的几件；说的都是它们时是 null，不用再说没找到 */
export function nameSaid(said: string, kind: ActKind, fallback: string, known: readonly string[]): string | null {
  const clause = namedClauses(said, kind).find((part) => known.every((title) => matched(part, title).length === 0));
  if (clause === undefined) return known.length > 0 ? null : fallback;
  if (matched(clause, fallback).length > 0) return fallback;
  const edge = new RegExp(`^(?:[那这][个条件项]|[${PARTICLES}\\s])+|(?:[那这][个条件项]?|[${PARTICLES}都\\s])+$`, "gu");
  const bare = clause.replace(PHRASE, " ").replace(edge, "").replace(/\s+/g, " ").trim();
  // 「快递拿」「那本书看」：末尾的动作不是名字
  const name = bare.replace(/(?<=\S{2})[买取拿弄做办搞写寄交付发送看订约收领修洗吃喝读背]$/, "").replace(/(?:还|都)?没有?$/, "").trim();
  return name === "" ? fallback : Array.from(name).slice(0, 20).join("");
}

const FINE = /没想到|没问题|没事|没关系|没错|没忘|没白|没多久|没花/g;
const NOT_DONE = /还没|没有|没|尚未|还未|还差|先不|先别|先放|(?:晚点|晚些|回头|改天|待会儿?|等会儿?|过会儿?)再|(?:晚点|晚些|回头|改天)(?!.*了)|快要|就快|快(?:弄|做|写|看|洗|搞)[完好]/;
const FINISHED = /搞定|完成|[完好]了|[买取拿弄做办搞写寄交付发送看订约收领]了/;

function notYet(clause: string): boolean {
  const text = clause.replace(FINE, "");
  const match = NOT_DONE.exec(text);
  if (match === null) return false;
  // 「没看完的那本看完了」「买了没喝」说的都是做了；「取了没」是在问
  if (/[完好]了/.test(text.slice(match.index + match[0].length))) return false;
  return !/了/.test(text.slice(0, match.index)) || /^没有?$/.test(text.slice(match.index));
}

/** 用户说的是这件还没做、晚点再做 */
export function saysNotDone(said: string, title: string): boolean {
  const clauses = clausesOf(said);
  const about = clauseAbout(said, title);
  const from = about === null ? clauses.findIndex(notYet) : clauses.lastIndexOf(about);
  const clause = clauses[from];
  if (clause === undefined || !notYet(clause)) return false;
  if (about === null && clauses.slice(0, from).some((item) => FINISHED.test(item) && !notYet(item))) return false;
  // 「蛋糕早上还没取，刚才取了」
  return !clauses.slice(from + 1).some((item) => FINISHED.test(item) && !notYet(item) && !isName(nameIn(item)));
}

/** 「都」「全部」「这两件」：说的就是好几件 */
export function saysAll(said: string): boolean {
  return /都|全部|所有|统统|一起|[两俩三仨四五][个件条]/.test(plain(said).replace(/成都|首都|都市|都没|第[一二三四五]/g, ""));
}

/** 除了名字，还用日期、钟点、先后说了是哪一件：「今天的单词」「十点那个会」 */
function pointsOut(clause: string): boolean {
  return new RegExp(`${TIME}(?:的|那|这)|${ORDINAL}`).test(clause);
}

/** 用户说的名字，别的事也一样对得上：返回那几件的下标 */
export function rivalsOf(said: string, title: string, others: readonly string[]): number[] {
  const clause = clauseAbout(said, title);
  if (clause === null || pointsOut(clause)) return [];
  const mine = matched(clause, title);
  const best = score(clause, title);
  const whole = coversTitle(clause, title);
  return others.flatMap((other, index) => {
    const same = matched(clause, other).some((unit) => mine.includes(unit)) && score(clause, other) >= best;
    // 「取蛋糕」一字不差时，不和「取蛋糕模具」分不清
    return same && !(whole && !coversTitle(clause, other)) ? [index] : [];
  });
}

function coversTitle(clause: string, title: string): boolean {
  const said = new Set(units(clause));
  return units(title).every((unit) => said.has(unit));
}

/** 两件是不是各有各的名字：「牛奶和快递」 */
export function namedApart(said: string, titles: readonly string[]): boolean {
  const seen = new Set<string>();
  for (const title of titles) {
    const clause = clauseAbout(said, title);
    if (clause === null) return false;
    const mine = matched(clause, title);
    if (mine.some((unit) => seen.has(unit))) return false;
    for (const unit of mine) seen.add(unit);
  }
  return true;
}

/** Lumi 问「是说「取包裹」吗？」以后的「是」。「对了」是另起一件事，「是吗」是在反问 */
export function saysYes(said: string): boolean {
  const text = plain(said).replace(/[^\p{L}\p{N}]/gu, "");
  return /^(?:嗯+|对+的?|没错|是+的?|就?是(?:它|他|她|[这那][个条件项]?)|就是|yes)+[啊呀吧哈呢]*$/.test(text);
}

/** 「不是」「都不是」。后面还说了别的，就不是单纯在回答 */
export function saysNo(said: string): boolean {
  const text = plain(said).replace(/[^\p{L}\p{N}]/gu, "");
  return /^(?:嗯|哦)?(?:(?:都|全)?不(?:是|对)?(?:的|它|[这那][个条件项]?)?|no)+[啊呀吧哈呢]*$/.test(text);
}

const NUMBER: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5 };
const LEAD = "(?:嗯|哦|对|是的|就是|应该是|就|是|把)*";
const TAIL = "(?:那?[个条件项])?(?:已经)?(?:的|弄好|弄完|做完|办好|办完|取好|完成|搞定|好|不用盯|不盯|停掉|停|删掉|删除|删|取消)?[了吧啊呀哈呢]*";

/** Lumi 刚问完是哪一件，用户只答「第二个」「后面那个」「都是」。返回第几件（从 0 数），不是在选就是 null */
export function pickFrom(said: string, count: number): number[] | null {
  const text = plain(said).replace(/[^\p{L}\p{N}]/gu, "");
  if (new RegExp(`^${LEAD}(?:这?[两几三四五][个件条])?(?:都|全部|全)(?:是|要)?${TAIL}$`).test(text)) return Array.from({ length: count }, (_, index) => index);
  const word = new RegExp(`^${LEAD}(?:第([一二三四五1-5])|([1-5])|(最后一?|后面|下面|后一)|(前面|上面|前一|头一))${TAIL}$`).exec(text);
  if (word === null) return null;
  const digit = word[1] ?? word[2];
  const index = digit !== undefined ? (NUMBER[digit] ?? Number(digit)) - 1 : word[3] !== undefined ? count - 1 : 0;
  return index < count ? [index] : null;
}
