import { describe, expect, it } from "vitest";
import { numberRuleOf, type NumberRule } from "../../src/pa/number-rule.js";
import { settleNumber, type FoundReading, type NumberOutcome } from "../../src/pa/number-watch.js";
import type { WatchNumber } from "../../src/schemas/index.js";

const day = (date: number): Date => new Date(2026, 11, date, 9, 5);
const iso = (date: number): string => `2026-12-${String(date).padStart(2, "0")}`;
const rule = (query: string): NumberRule => {
  const found = numberRuleOf(query);
  if (found === null) throw new Error(query);
  return found;
};
const gold = (value: number, date: number | null = 24, more: Partial<FoundReading> = {}): FoundReading => ({
  value, shown: value.toLocaleString("en-US"), unit: "元/克", basis: "上金所 Au99.99 收盘价", site: "sge.example", url: "https://sge.example/", title: "行情", date: date === null ? null : iso(date), sourceId: "s1", ...more,
});

/** 一天查一次，前一天留下的接着用 */
function days(query: string, looks: readonly (readonly [number, readonly FoundReading[]])[]): NumberOutcome[] {
  let state: WatchNumber | undefined;
  return looks.map(([date, readings]) => {
    const out = settleNumber(rule(query), state, readings, day(date), iso(date));
    state = out.state ?? state;
    return out;
  });
}
const brief = (outs: readonly NumberOutcome[]): string[] => outs.map((out) => `${out.number.state}|${out.outcome}|${out.body ?? ""}`);

describe("P-70 记起点、比大小", () => {
  it("AC-2: 第一次查记下起点，说清现在多少、哪里的、哪天的、什么时候告诉", () => {
    const [first] = days("国际金价，下跌", [[24, [gold(1012)]]]);
    expect(first?.number).toEqual({ state: "base", shown: "1,012 元/克", say: "现在是 1,012 元/克（上金所 Au99.99 收盘价，12月24日），跌破这个价就告诉你" });
    expect(first?.body).toBe("现在是 1,012 元/克（12月24日），跌破这个价就告诉你[s1]");
    expect(first?.state?.from[0]).toMatchObject({ value: 1012, unit: "元/克", basis: "上金所 Au99.99 收盘价", url: "https://sge.example/", date: iso(24), at: day(24).toISOString() });
  });

  it("AC-4: 没跌不出声，跌了才说从多少到多少；说过以后从新的数算起", () => {
    const outs = days("国际金价，下跌", [[24, [gold(1012)]], [25, [gold(1015, 25)]], [26, [gold(998, 26)]], [27, [gold(998, 26)]], [28, [gold(1005, 28)]], [29, [gold(997, 29)]]]);
    expect(brief(outs)).toEqual([
      "base|weak|现在是 1,012 元/克（12月24日），跌破这个价就告诉你[s1]",
      "quiet|no_change|",
      "hit|relevant|从 1,012 跌到 998 元/克，跌了 1.4%[s1]",
      "quiet|no_change|",
      "quiet|no_change|",
      "hit|relevant|从 998 跌到 997 元/克，跌了 0.1%[s1]",
    ]);
    expect(outs[1]?.number.say).toBe("现在是 1,015 元/克（上金所 Au99.99 收盘价，12月25日），起点是 1,012，还没到");
  });

  it("AC-3: 说了「跌 1% 才说」，跌 0.9% 不说，正好 1% 说", () => {
    expect(brief(days("国际金价，跌 1% 才说", [[24, [gold(1000)]], [25, [gold(991, 25)]], [26, [gold(990, 26)]]])).map((line) => line.split("|")[0])).toEqual(["base", "quiet", "hit"]);
  });

  it("AC-3: 给了数的：没到不说，到了说一次，回去以后再到再说一次；第一次就到了当场说", () => {
    const fare = (value: number, date: number) => gold(value, date, { unit: "元", basis: "上海到东京 单程最低价" });
    const outs = days("机票，低于 800 元", [[24, [fare(850, 24)]], [25, [fare(780, 25)]], [26, [fare(760, 26)]], [27, [fare(820, 27)]], [28, [fare(799, 28)]]]);
    expect(brief(outs)).toEqual([
      "base|weak|现在是 850 元（12月24日），低于 800 元就告诉你[s1]", "hit|relevant|现在是 780 元（12月25日），已经低于 800 元[s1]", "quiet|no_change|", "quiet|no_change|", "hit|relevant|现在是 799 元（12月28日），已经低于 800 元[s1]",
    ]);
    expect(outs[1]?.number.say).toBe("从 850 跌到 780 元，跌了 8.2%，已经低于 800 元");
    expect(days("机票，低于 800 元", [[24, [fare(700, 24)]]])[0]?.number.state).toBe("hit");
    expect(days("机票，低于 800 元", [[24, [fare(800, 24)]]])[0]?.number.state).toBe("base");
    expect(days("机票，跌到 800 元", [[24, [fare(800, 24)]]])[0]?.number.state).toBe("hit");
    expect(days("机票，低于 800 元", [[24, [gold(110, 24, { unit: "美元" })]]])[0]?.number.state).toBe("none");
  });

  it("AC-3: 美元涨到 7.3；名次变大是下降", () => {
    const rate = (value: number, date: number) => gold(value, date, { unit: "", basis: "美元兑人民币中间价" });
    expect(days("美元，涨到 7.3", [[24, [rate(7.1, 24)]], [25, [rate(7.29, 25)]], [28, [rate(7.3, 28)]]]).map((out) => out.number.state)).toEqual(["base", "quiet", "hit"]);
    const place = (value: number, date: number) => gold(value, date, { unit: "名", basis: "效率榜" });
    const ranks = days("App 排名，下降", [[24, [place(5, 24)]], [25, [place(3, 25)]], [26, [place(8, 26)]]]);
    expect(ranks.map((out) => out.number.state)).toEqual(["base", "quiet", "hit"]);
    expect(ranks[2]?.body).toBe("从第 5 名跌到第 8 名[s1]");
    expect(days("App 排名，跌出前 10 名", [[24, [place(8, 24)]], [25, [place(10, 25)]], [26, [place(11, 26)]]]).map((out) => out.number.state)).toEqual(["base", "quiet", "hit"]);
  });

  it("AC-4: 换了来源、口径或单位不硬比，说明白，各记各的起点；原来的来源回来接着比", () => {
    const bank = (value: number, date: number) => gold(value, date, { site: "bank.example", url: "https://bank.example/", basis: "银行金条价", sourceId: "s2" });
    const outs = days("国际金价，下跌", [[24, [gold(1012)]], [25, [bank(990, 25)]], [26, [bank(995, 26)]], [27, [gold(1000, 27)]]]);
    expect(outs.map((out) => out.number.state)).toEqual(["base", "moved", "quiet", "hit"]);
    expect(outs[1]?.number.say).toBe("换了来源：现在是 990 元/克（银行金条价，12月25日），和原来的 1,012 元/克（上金所 Au99.99 收盘价）不能直接比，从这个数另算");
    expect(outs[1]?.sourceId).toBe("s2");
    expect(outs[3]?.body).toBe("从 1,012 跌到 1,000 元/克，跌了 1.2%[s1]");
    expect(days("国际金价，下跌", [[24, [gold(1012)]], [25, [gold(4000, 25, { unit: "美元/盎司" })]]])[1]?.number.state).toBe("moved");
    // 两个来源都查到了，用能比的那个
    expect(days("国际金价，下跌", [[24, [gold(1012)]], [25, [bank(990, 25), gold(1013, 25)]]])[1]?.number.state).toBe("quiet");
  });

  it("AC-5: 没查到能用的数，起点不动，也不出声；比起点还旧的网页不算", () => {
    const outs = days("国际金价，下跌", [[24, [gold(1012)]], [25, []], [26, [gold(900, 10)]], [27, [gold(1000, 27)]]]);
    expect(outs.map((out) => out.number.state)).toEqual(["base", "none", "none", "hit"]);
    expect(outs[1]).toMatchObject({ state: null, outcome: "no_change", body: null, number: { say: "这次没查到能用的数，下次接着查。" } });
    expect(days("国际金价，下跌", [[24, []]])[0]?.number.say).toContain("还没查到能用的数");
  });

  it("AC-6: 旧的数不说成现在；网页没写日期就直说", () => {
    const [old] = days("国际金价，下跌", [[24, [gold(3763, 10, { unit: "美元/盎司", basis: "现货黄金" })]]]);
    expect(old?.number.say).toBe("最近能查到的是12月10日的：3,763 美元/盎司（现货黄金），跌破这个价就告诉你");
    expect(old?.body).not.toContain("现在");
    expect(days("国际金价，下跌", [[24, [gold(1012, null)]]])[0]?.number.say).toContain("网页没写日期");
  });
});
