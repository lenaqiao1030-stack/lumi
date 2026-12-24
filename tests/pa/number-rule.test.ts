import { describe, expect, it } from "vitest";
import { resolveActs } from "../../src/pa/acts.js";
import { isMarket, keepCondition, numberRuleOf, ruleText, stepOffer, withStep } from "../../src/pa/number-rule.js";
import { makeActiveWatch } from "../helpers/watch-check-harness.js";

const GOLD = "国际金价，跌 1% 才说";
/** 说一句停追踪的话，模型填的是第一条 */
const stop = (said: string, queries: readonly string[], numbers = true): string[] => {
  const watches = queries.map((query, index) => ({ ...makeActiveWatch({ query }), id: `w_${String(index).repeat(12)}` }));
  const board = { userId: watches[0]?.userId ?? "", todos: [], watches, goals: [], entryId: null, now: new Date(2026, 11, 24), numbers };
  return resolveActs([{ do: "stop", name: "金价", ids: [watches[0]?.id ?? ""] }], said, board).map((step) => ("hit" in step ? "停" : step.text));
};

const brief = (query: string) => {
  const rule = numberRuleOf(query);
  return rule === null ? null : [rule.subject, rule.dir, rule.limit?.value ?? null, rule.step?.value ?? null];
};

describe("P-70 认出盯数字的", () => {
  it.each([
    ["国际金价，出现下跌时提醒", ["国际金价", "down", null, null]],
    ["帮我盯着金价，跌了告诉我", ["金价", "down", null, null]],
    ["机票低于800告诉我", ["机票", "down", 800, null]],
    ["上海到东京机票降价", ["上海到东京机票 价格", "down", null, null]],
    ["美元涨到 7.3 告诉我", ["美元", "up", 7.3, null]],
    ["国际金价，跌 1% 才说", ["国际金价", "down", null, 1]],
    ["比特币涨了百分之 5 告诉我", ["比特币", "up", null, 5]],
    ["金价跌 10 块告诉我", ["金价", "down", null, 10]],
    ["金价跌到 1,000 以下", ["金价", "down", 1000, null]],
    ["粉丝涨到 10 万", ["粉丝", "up", 100_000, null]],
    ["北京气温降到 0 度以下", ["北京气温", "down", 0, null]],
    ["参展人数超过 1000 人", ["参展人数", "up", 1000, null]],
    ["效率榜排名，跌出前 10 名", ["效率榜排名", "down", 10, null]],
    ["房贷利率降到 3%", ["房贷利率", "down", 3, null]],
    ["95 号汽油价格下跌", ["95 号汽油价格", "down", null, null]],
    ["国际金价", ["国际金价", "any", null, null]],
  ])("AC-1: 「%s」", (query, want) => {
    expect(brief(query)).toEqual(want);
  });

  it.each(["上海迪士尼门票价格有没有调整", "国内油价下一次调整时间", "CES 2027 报名时间和票价", "AI 助手记忆功能的新论文", "2027 年春节放假安排", "论文截止时间提前", "岗位有没有新的", "孩子的价值观教育"])("AC-1: 「%s」不是盯数字，照原来的查", (query) => {
    expect(numberRuleOf(query)).toBeNull();
  });

  it("AC-3: 用户给了数用用户的，没给就任何下跌都算，另给「跌 1% 才说」", () => {
    const text = (query: string): string => {
      const rule = numberRuleOf(query);
      return rule === null ? "" : ruleText(rule);
    };
    expect(["机票低于 800 元", "美元涨到 7.3", "国际金价，下跌", "国际金价，跌 1% 才说", "App 排名，跌出前 10 名"].map(text)).toEqual([
      "低于 800 元就告诉你", "涨到 7.3 就告诉你", "只要跌了就告诉你", "跌 1% 就告诉你", "跌出前 10 名就告诉你",
    ]);
    expect(withStep("国际金价，出现下跌时提醒")).toBe("国际金价，跌 1% 才说");
    expect(brief(withStep("国际金价，出现下跌时提醒") ?? "")).toEqual(["国际金价", "down", null, 1]);
    const offers = ["国际金价，上涨", "机票低于 800 元", "国际金价，跌 1% 才说", "App 排名下降", "北京气温下降"].map((query) => {
      const rule = numberRuleOf(query);
      return rule === null ? "" : stepOffer(rule);
    });
    expect(offers).toEqual(["涨 1% 才说", null, null, null, null]);
  });

  it("AC-3: 模型漏写了用户说的条件，由代码照原话补上；写了的不动", () => {
    expect(keepCondition("国际金价", "帮我盯着金价，跌了告诉我")).toBe("国际金价，下跌");
    expect(keepCondition("上海到东京机票价格", "机票低于 800 告诉我")).toBe("上海到东京机票价格，低于 800");
    expect(keepCondition("国际金价，低于 1000 元", "金价跌了告诉我")).toBe("国际金价，低于 1000 元");
    expect(keepCondition("新论文", "跌了告诉我")).toBe("新论文");
  });

  it.each(["金价不盯了", "那条不用盯了", "金价那条不用盯了", "黄金不用盯了", "金价跌 1% 那条不用盯了", "跌 1% 那个不用盯了", "金价不用告诉我了"])("AC-3: 盯的是「国际金价，跌 1% 才说」，说「%s」对得上", (said) => {
    expect(stop(said, [GOLD])).toEqual(["停"]);
  });

  it("AC-3: 条件里的「跌」不算名字：说别的跌了，先问；关着时照原来的", () => {
    expect(stop("股票下跌不用盯了", [GOLD])).toEqual(["没找到「股票下跌」这条追踪。是说「国际金价，跌 1% 才说」吗？"]);
    expect(stop("股票下跌不用盯了", [GOLD], false)).toEqual(["停"]);
    // 两条条件一样、名字不同：说名字就停那一条，只说条件就问
    expect(stop("金价不盯了", [GOLD, "国际油价，跌 1% 才说"])).toEqual(["停"]);
    expect(stop("跌 1% 那条不用盯了", [GOLD, "国际油价，跌 1% 才说"])[0]).toContain("不用盯的是哪一条？");
  });

  it("AC-6: 只有有交易日的行情才说周末没有新价", () => {
    expect(["国际金价", "美元兑人民币汇率", "上海到东京机票价格", "App 排名"].map((query) => {
      const rule = numberRuleOf(query);
      return rule !== null && isMarket(rule);
    })).toEqual([true, true, false, false]);
  });
});
