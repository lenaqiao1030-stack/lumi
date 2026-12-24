import { describe, expect, it } from "vitest";
import { writtenIn } from "../../src/assistant/number-check.js";
import { numberRuleOf } from "../../src/pa/number-rule.js";
import type { NumberReading } from "../../src/schemas/index.js";
import { copied, goldPage, numberKit, type Copied, type FakePage } from "../helpers/number-kit.js";

async function look(pages: FakePage[], readings: Copied[], known: NumberReading[] = [], query = "国际金价，下跌") {
  const kit = numberKit();
  kit.pages = pages;
  kit.readings = readings;
  const rule = numberRuleOf(query);
  if (rule === null) throw new Error("没认出来");
  const run = await kit.run({ query, today: "2026-12-24", number: { rule, known } });
  return { kit, run, found: run.ok ? (run.readings ?? []) : [] };
}

const KNOWN: NumberReading = {
  value: 1012, shown: "1,012", unit: "元/克", basis: "上金所 Au99.99 收盘价", site: "gold.example", url: "https://gold.example/a", title: "国际金价 每日行情", date: "2026-12-23", at: "2026-12-23T01:00:00.000Z",
};

describe("P-70 数字要在网页原文里", () => {
  it("AC-5: 原文里有才算，没有的作废；没有数字的网页查不出数", async () => {
    expect((await look([goldPage("1012", 24)], [copied("1,012", 24)])).found.map((item) => [item.value, item.shown, item.date, item.site])).toEqual([[1012, "1,012", "2026-12-24", "gold.example"]]);
    expect((await look([goldPage("1012", 24)], [copied("998", 24)])).found).toEqual([]);
    const none = await look([{ site: "a.example", title: "金价怎么看", text: "金价走势平稳，投资者观望。", date: "2026-12-24" }], [copied("1012", 24)]);
    expect(none.run.ok).toBe(true);
    expect(none.found).toEqual([]);
    expect(none.run.ok && none.run.sources).toEqual([]);
  });

  it("AC-5: 一条对不上只作废那一条；日期、钟点、更长的数里的数字不算", async () => {
    const mixed = await look([goldPage("1012", 24), goldPage("1015", 24, "b.example")], [copied("999", 24), copied("1015", 24, { sourceId: "s2" })]);
    expect(mixed.found.map((item) => [item.value, item.site])).toEqual([[1015, "b.example"]]);
    expect([writtenIn("12月24日 09:30 报 1,012 元", 24), writtenIn("12月24日 09:30 报 1,012 元", 30), writtenIn("报 1,012 元", 12), writtenIn("报 1,012 元", 1012), writtenIn("零下 5 度", -5), writtenIn("零下 5 度", 5)]).toEqual([false, false, false, true, true, false]);
  });

  it("AC-5: 网页写的是美元，抄成日元的作废；日期不在原文里就用网页自己的日期", async () => {
    const page = { site: "a.example", title: "现货黄金", text: "现货黄金报 3580 美元/盎司。", date: "2026-12-22" };
    expect((await look([page], [copied("3580", 24, { unit: "日元/克" })])).found).toEqual([]);
    expect((await look([page], [copied("3580", 24, { unit: "美元/盎司" })])).found.map((item) => item.date)).toEqual(["2026-12-22"]);
  });

  it("AC-4: 以后每次都重新搜，带当天日期，只问一次模型，记过的来源排第一", async () => {
    const { kit } = await look([goldPage("1015", 24, "new.example"), goldPage("998", 24)], [copied("998", 24)], [KNOWN]);
    expect(kit.searches).toEqual(["国际金价 2026年12月24日"]);
    expect(kit.calls).toHaveLength(1);
    expect(kit.calls[0]?.user).toMatch(/id="s1"[^>]*gold\.example/);
    expect(kit.calls[0]?.user).toContain("gold.example：1,012 元/克");
  });

  it("AC-4: 周末没有新价不多查一轮；第一次查到的太旧才多查一轮", async () => {
    expect((await look([goldPage("1012", 19)], [copied("1012", 19)], [{ ...KNOWN, date: "2026-12-19" }])).kit.searches).toHaveLength(1);
    expect((await look([goldPage("1012", 10)], [copied("1012", 10)])).kit.searches).toHaveLength(2);
  });
});
