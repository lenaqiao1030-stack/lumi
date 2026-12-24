/** 这条追踪盯的是不是一个数、多大算变。全从追踪那句话里读，不问模型：用户看得到、改得了，就是全部的规则。 */

export type NumberDir = "down" | "up" | "any";

export interface NumberRule {
  /** 去掉条件以后要查的那句 */
  subject: string;
  dir: NumberDir;
  /** 到这个数就告诉；用户没说就是 null */
  limit: { value: number; text: string; unit: string; /** 「跌到 800」正好 800 也算，「低于 800」不算 */ touch: boolean } | null;
  /** 变这么多才告诉；用户没说就是 null，任何变化都算 */
  step: { value: number; text: string; percent: boolean } | null;
  /** 名次：数字越大越靠后 */
  rank: boolean;
  /** 名次和温度说百分比没有意思 */
  percent: boolean;
}

const METRIC = /(?<![评代])价(?!值观)|汇率|利率|费率|收益率|机票|票房|指数|点位|排名|名次|榜|人数|粉丝|气温|温度|湿度|雨量|PM2\.?5|空气质量|余票|库存|销量|评分|分数|净值|市值|黄金|白银|原油|比特币|[美日欧港韩泰加澳]元|英镑|人民币|基金/i;
/** 只说「盯着金价」、没说涨跌，也当盯数字 */
const DAILY_METRIC = /金价|银价|油价|股价|币价|汇率|机票|票房|指数|排名|人数|粉丝|气温|温度|余票|黄金|白银|原油|比特币|净值|(?:鸡蛋|猪肉|牛肉|蔬菜|大米|粮油|煤炭|二手房)[^，。]{0,4}价/;
/** 盯的还有别的事：没给数的时候照原来的查 */
const OTHER = /报名|截止|开售|开票|发布|日期|时间|改期|延期|取消|公告|政策|安排|通知|名单|调整|调价|规定|活动/;

const NUM = "(\\d+(?:\\.\\d+)?)";
const UNIT = "\\s*(万|亿)?\\s*(元\\/克|美元\\/盎司|人民币|美元|日元|欧元|港币|英镑|元|块钱?|%|℃|度|人|位|名|点|分|张)?";
const FALL = "(?:下跌|下调|跌|下降|降低|降价|降|回落|掉)";
const RISE = "(?:上涨|上调|涨价|涨|上升|升|回升)";
const MOVE = "(?:变动|变化|波动|涨跌)";
const BY = `(?:了|幅)?\\s*(?:超过|超|达到|达|满|够)?\\s*`;
const STEP = new RegExp(`(?:(${FALL})|(${RISE})|${MOVE})${BY}(?:百分之\\s*${NUM}|${NUM}${UNIT})`);
const LIMITS: readonly { dir: NumberDir; pattern: RegExp; rank?: true }[] = [
  { dir: "down", rank: true, pattern: new RegExp(`(?:跌|掉|降|滑)出了?前?\\s*${NUM}${UNIT}`) },
  { dir: "down", rank: true, pattern: new RegExp(`(?:${FALL}到?)?\\s*${NUM}${UNIT}\\s*(?:以外|之外|开外)`) },
  { dir: "up", rank: true, pattern: new RegExp(`(?:进到?|进入|${RISE}到)了?前\\s*${NUM}${UNIT}(?:以内)?`) },
  { dir: "down", pattern: new RegExp(`(?:低于|少于|小于|不到|不足|${FALL}(?:了)?(?:破|穿|至|到|过)|便宜到)\\s*${NUM}${UNIT}`) },
  { dir: "up", pattern: new RegExp(`(?:高于|超过|多于|大于|突破|${RISE}(?:了)?(?:破|至|到|过|超)|达到)\\s*${NUM}${UNIT}`) },
  { dir: "down", pattern: new RegExp(`${NUM}${UNIT}\\s*(?:以下|以内|以里)`) },
  { dir: "up", pattern: new RegExp(`${NUM}${UNIT}\\s*(?:以上|往上)`) },
  { dir: "any", pattern: new RegExp(`(?:到|至)了?\\s*${NUM}${UNIT}`) },
];
const DOWN = /下跌|下调|跌|下降|降价|降低|回落|走低|便宜|掉|降温|降(?![雨噪落临维水解重])/;
const UP = /上涨|上调|涨|上升|走高|回升|升温|升(?![级学职降])|变贵|贵了/;
const TAIL = /时?(?:再|就|才|请)?(?:告诉|提醒|通知|说)(?:一声|一下|我|你|用户)*|出现|是否|有没有|会不会|有无|的话|(?:以下|以内|以里|以上|往上)|如果|一旦|只要|变动|变化|波动|涨跌|时$|了$|就$|才$/g;
const HEAD = /^(?:帮我|请|麻烦)?(?:盯着?|关注|追踪|留意|看着?|监控)(?:一下)?/;

const clean = (text: string): string => text.normalize("NFKC").replace(/(?<=\d),(?=\d{3})/g, "");

function amount(raw: string, scale: string | undefined): number {
  return Number(raw) * (scale === "万" ? 10_000 : scale === "亿" ? 100_000_000 : 1);
}

export function withCommas(text: string): string {
  const [whole = "", rest] = text.split(".");
  return whole.replace(/\B(?=(\d{3})+$)/g, ",") + (rest === undefined ? "" : `.${rest}`);
}

const unitText = (unit: string | undefined): string => (unit === undefined ? "" : /^块/.test(unit) ? "元" : unit);
const shown = (raw: string, scale: string | undefined, unit: string): string => `${withCommas(raw)}${scale === undefined && (unit === "" || unit === "%") ? unit : ` ${scale ?? ""}${unit}`}`;

/** 不是盯数字的就返回 null */
export function numberRuleOf(query: string): NumberRule | null {
  const text = clean(query);
  const rank = /排名|名次|榜/.test(text);
  let rest = text;
  let step: NumberRule["step"] = null;
  let limit: NumberRule["limit"] = null;
  let dir: NumberDir | null = null;

  const moved = STEP.exec(text);
  // 「跌 1%」「跌 10 元」是变这么多；「涨 7.3」没有单位，不替用户猜
  if (moved !== null && (moved[3] !== undefined || moved[6] !== undefined || moved[5] !== undefined)) {
    const raw = moved[3] ?? moved[4] ?? "0";
    const percent = moved[3] !== undefined || moved[6] === "%";
    const unit = percent ? "%" : unitText(moved[6]);
    step = { value: amount(raw, moved[5]), percent, text: percent ? `${raw}%` : shown(raw, moved[5], unit) };
    dir = moved[1] !== undefined ? "down" : moved[2] !== undefined ? "up" : "any";
    rest = text.replace(moved[0], " ");
  } else {
    for (const { dir: side, pattern, rank: ranked } of LIMITS) {
      const hit = ranked === true && !rank ? null : pattern.exec(text);
      if (hit === null) continue;
      const unit = unitText(hit[3]);
      if (!METRIC.test(text) && unit === "") break;
      const within = /以[内里]/.test(hit[0]);
      limit = { value: amount(hit[1] ?? "0", hit[2]), unit, text: shown(hit[1] ?? "0", hit[2], unit), touch: /[到至]|以[上下内里]|进/.test(hit[0]) && !/外/.test(hit[0]) };
      dir = rank && within ? "up" : side;
      rest = text.replace(hit[0], " ");
      break;
    }
  }
  if (step?.value === 0 || (limit === null && !METRIC.test(text))) return null;
  if (dir === null) {
    if (OTHER.test(text)) return null;
    const down = DOWN.test(text);
    const up = UP.test(text);
    if (!down && !up && !DAILY_METRIC.test(text)) return null;
    dir = down === up ? "any" : down ? "down" : "up";
  }
  const priced = /降价|涨价|便宜|贵/.test(rest);
  let subject = rest
    .split(/[,;:。、()「」]+/)
    .map((part) => part.replace(new RegExp(`(?:${FALL}|${RISE}|便宜|变贵|贵|走低|走高|降温|升温)了?`, "g"), " ").replace(TAIL, " ").replace(HEAD, "").replace(/\s+/g, " ").replace(/^[的到在,\s]+|[的到在,\s]+$/g, ""))
    .filter((part) => part.length > 0)
    .join(" ")
    .trim();
  if (subject.length === 0) subject = text.trim();
  if (priced && !/价/.test(subject)) subject = `${subject} 价格`;
  return { subject, dir, limit, step, rank, percent: !rank && !/气温|温度|湿度/.test(text) };
}

const VERB: Record<NumberDir, string> = { down: "跌", up: "涨", any: "变动" };

/** 有交易日的行情：周末、节假日没有新价。机票、比特币天天有 */
export function isMarket(rule: NumberRule): boolean {
  return /金|银价|白银|油价|原油|股|汇率|利率|指数|净值|[美日欧港韩泰加澳]元|英镑|人民币/.test(rule.subject);
}

/** 「跌 1% 才说」那个按钮：没说多少、说百分比又有意思时才有 */
export function stepOffer(rule: NumberRule): string | null {
  return rule.limit !== null || rule.step !== null || !rule.percent ? null : `${VERB[rule.dir]} 1% 才说`;
}

export function withStep(query: string): string | null {
  const rule = numberRuleOf(query);
  const offer = rule === null ? null : stepOffer(rule);
  if (rule === null || offer === null) return null;
  return `${Array.from(rule.subject).slice(0, 65).join("")}，${offer}`;
}

/** 「低于 800 元」「涨到 7.3」「跌出前 10 名」 */
export function limitText(rule: NumberRule): string {
  const { limit, dir, rank } = rule;
  if (limit === null) return "";
  if (rank) return `${dir === "down" ? (limit.touch ? "跌到第" : "跌出前") : "进到前"} ${limit.text}`;
  const down = !limit.touch ? "低于" : rule.percent ? "跌到" : "降到";
  const up = !limit.touch ? "高于" : rule.percent ? "涨到" : "升到";
  return `${{ down, up, any: "到" }[dir]} ${limit.text}`;
}

const then = (when: string): string => `${when}${/[\d%]$/.test(when) ? " " : ""}就告诉你`;

/** 什么时候告诉你 */
export function ruleText(rule: NumberRule): string {
  const verb = rule.percent ? VERB[rule.dir] : { down: "下降", up: "上升", any: "变化" }[rule.dir];
  if (rule.limit !== null) return then(limitText(rule));
  if (rule.step !== null) return then(`${verb} ${rule.step.text}`);
  return rule.dir === "any" ? "有变化就告诉你" : `只要${verb}了就告诉你`;
}

/** 模型写的追踪内容漏了用户说的条件，就照用户的原话补上 */
export function keepCondition(query: string, said: string): string {
  const own = numberRuleOf(query);
  if (own !== null && (own.limit !== null || own.step !== null)) return query;
  if (own === null && !METRIC.test(query)) return query;
  const asked = numberRuleOf(said);
  if (asked === null || (asked.limit === null && asked.step === null && (own === null || own.dir !== "any" || asked.dir === "any"))) return query;
  const verb = VERB[asked.dir];
  const condition = asked.limit !== null
    ? limitText(asked)
    : asked.step !== null ? `${verb} ${asked.step.text} 才说` : verb === "跌" ? "下跌" : "上涨";
  const next = `${own?.subject ?? query}，${condition}`;
  return Array.from(next).length <= 80 ? next : query;
}
