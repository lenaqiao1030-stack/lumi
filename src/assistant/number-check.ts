import { z } from "zod";
import { withCommas } from "../pa/number-rule.js";
import type { FoundReading } from "../pa/number-watch.js";
import { standardIds } from "../schemas/citations.js";
import { dateSchema } from "../schemas/report.js";
import { nothingRead, tokenTotal, type CheckJobInput, type CheckRun } from "./check.js";
import { buildContext, type ResearchPage } from "./harness/context.js";
import { ageDays, DAILY_NEED, pastDates } from "./harness/freshness.js";
import { siteOf } from "./harness/lean-pages.js";
import { runResearchPipeline, type PipelineDeps } from "./harness/pipeline.js";
import { todayLine } from "./today.js";

/** 盯一个数：每次都重新搜当天的，模型只把数抄下来，每个数都要在那一页原文里找得到。大小由 pa/number-watch.ts 比。 */

const MAX_READINGS = 5;
const KNOWN_SHOWN = 3;

const outputSchema = z.strictObject({
  readings: z.array(z.strictObject({
    value: z.string().max(40),
    unit: z.string().max(40),
    basis: z.string().max(80),
    date: dateSchema.nullable(),
    sourceId: z.string().max(10),
  })).max(MAX_READINGS),
});
type NumberOutput = z.infer<typeof outputSchema>;

export const NUMBER_ROLE = [
  "从材料里找出要盯的那个数，照原文抄下来。不计算、不判断涨跌、不凭记忆写。",
  "value 只写数字；unit 写单位，例如 元/克、美元/盎司、元、%、度、名；basis 用 20 字以内写清是哪里的什么数，例如「上海黄金交易所 Au99.99 收盘价」；date 写这个数是哪天的，材料没写填 null；sourceId 写材料编号，例如 s1。",
  "最贴近要盯的那个数放第一条。几份材料各有一个就各写一条，日期新的在前，最多 5 条。机票、酒店有很多价时，写材料里写明的最低价。",
  "涨跌幅、涨跌了多少、预测、目标价、历史最高最低、一段区间，都不是要的数。材料里没有就填空数组，不猜。",
].join("\n");

const clip = (text: string, max: number): string => Array.from(text.trim()).slice(0, max).join("");
const DATE_PARTS = /\d{4}\s?[-/.年]\s?\d{1,2}(?:\s?[-/.月]\s?\d{1,2}\s?日?)?|\d{1,2}\s?月\s?\d{1,2}\s?[日号]|\d{1,2}:\d{2}(?::\d{2})?/g;
const plainText = (text: string): string => text.normalize("NFKC").replace(/(?<=\d),(?=\d{3})/g, "").replace(/[−–](?=\d)/g, "-");

/** 这一页原文里真有这个数：日期、钟点里的数字不算，1012 里的 12 也不算 */
export function writtenIn(text: string, value: number): boolean {
  const body = plainText(text).replace(DATE_PARTS, " ");
  return [...body.matchAll(/(零下\s?|-)?(\d+(?:\.\d+)?)/g)].some((match) => {
    const size = Number(match[2]);
    if (value < 0) return match[1] !== undefined && size === -value;
    return size === value && !(match[1]?.startsWith("零下") ?? false);
  });
}

const MONEY: readonly (readonly [RegExp, RegExp])[] = [
  [/美元|美金|usd/i, /美元|美金|\$|usd|dollar/i],
  [/日元|jpy/i, /日元|jpy|円|¥/i],
  [/欧元|eur/i, /欧元|€|eur/i],
  [/元|rmb|cny|人民币/i, /元|¥|rmb|cny|人民币|块/i],
];

function verified(raw: NumberOutput["readings"][number], pages: readonly ResearchPage[], today: string): FoundReading | null {
  const page = pages.find((item) => item.id === standardIds(raw.sourceId)[0]);
  const digits = plainText(raw.value).trim();
  if (page === undefined || !/^-?\d+(?:\.\d+)?$/.test(digits) || !writtenIn(page.text, Number(digits))) return null;
  const unit = clip(raw.unit.normalize("NFKC"), 12);
  const money = MONEY.find(([name]) => name.test(unit))?.[1];
  // 单位也要对得上：网页写的是美元，不能抄成元
  if (money !== undefined && !money.test(page.text.normalize("NFKC")) && !money.test(page.title)) return null;
  const scale = unit.startsWith("万") ? 10_000 : unit.startsWith("亿") ? 100_000_000 : 1;
  // 数的日期也要在那一页里写着；对不上就用那一页自己的日期
  const date = raw.date !== null && raw.date <= today && pastDates(page.text, today).includes(raw.date) ? raw.date : (page.date ?? null);
  const site = clip(siteOf(page.url), 200);
  return {
    value: Number(digits) * scale, shown: clip(withCommas(digits), 24), unit, basis: clip(raw.basis, 40) || site,
    site, url: page.url, title: clip(page.title, 200) || site, date, sourceId: page.id,
  };
}

function taskText(input: CheckJobInput, subject: string): string {
  const known = (input.number?.known ?? []).slice(0, KNOWN_SHOWN);
  return [
    `${todayLine(input.today)}\n要盯的数是:${subject}。`,
    ...(known.length === 0 ? [] : [
      "以前记过这几个。同一个网站、同一个口径的优先，放第一条；口径没变时 basis 照抄，一个字不改：",
      ...known.map((item) => `- ${item.site}：${item.shown} ${item.unit}，basis「${item.basis}」`),
    ]),
  ].join("\n");
}

export async function runNumberCheck(input: CheckJobInput & { number: NonNullable<CheckJobInput["number"]> }, deps: PipelineDeps): Promise<CheckRun> {
  const { rule, known } = input.number;
  const last = known[0];
  const readingsOf = (value: NumberOutput, pages: readonly ResearchPage[]): FoundReading[] => value.readings.flatMap((item) => verified(item, pages, input.today) ?? []);
  const result = await runResearchPipeline(
    {
      request: { query: rule.subject, today: input.today },
      task: "check",
      writerContext: (pages) => buildContext({
        role: "writer", rolePrompt: NUMBER_ROLE, aboutYou: null, memory: [], entry: null, goalContext: [], history: [],
        research: pages, task: taskText(input, rule.subject), now: deps.now(), rules: deps.rules,
      }),
      schema: outputSchema,
      // 逐条核对在 verified 里：对不上的那一条作废，别的照用
      factFields: () => ({ facts: [], others: [] }),
      mismatched: (value, pages) => value.readings.length > 0 && readingsOf(value, pages).length === 0,
      reuse: input.reuse,
      // 起点要用最近的；以后每天查，有数就够，不为周末没有新价再查一轮
      fresh: known.length === 0 ? DAILY_NEED : { ...DAILY_NEED, maxAgeDays: null },
      ...(last === undefined ? {} : { prefer: { title: last.title, url: last.url, snippet: "" } }),
      lacking: (value, pages) => {
        const found = readingsOf(value, pages);
        return found.length === 0 || (known.length === 0 && found.every((item) => item.date !== null && ageDays(item.date, input.today) > (DAILY_NEED.maxAgeDays ?? 0)));
      },
    },
    deps,
  );
  const tokens = tokenTotal(result.usage);
  if (!result.ok && result.empty === true) return { ...nothingRead(tokens), readings: [] };
  if (!result.ok) return { ok: false, error: result.detail.trim() || result.reason, tokens };
  const readings = readingsOf(result.value, result.research.pages);
  const cited = new Set(readings.map((item) => item.sourceId));
  return {
    ok: true,
    output: { outcome: "no_change", timeChange: null, body: null },
    sources: result.research.pages.filter((page) => cited.has(page.id)).map((page) => ({ id: page.id, title: clip(page.title, 200) || siteOf(page.url), url: page.url })),
    tokens,
    readings,
  };
}
