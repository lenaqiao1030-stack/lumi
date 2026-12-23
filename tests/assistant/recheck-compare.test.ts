import { describe, expect, it } from "vitest";
import { comparePage, isUnreadable, markPage, watchTerms } from "../../src/assistant/recheck/compare.js";
import { htmlLines, plainLines } from "../../src/assistant/recheck/page-text.js";
import { PAIRS, type PagePair } from "../helpers/recheck-pairs.js";

const DAY_ONE = new Date(2026, 11, 22, 9, 0, 0);
const DAY_TWO = new Date(2026, 11, 23, 9, 0, 0);

function judge(pair: PagePair): boolean {
  const terms = watchTerms(pair.query);
  return comparePage(markPage(htmlLines(pair.before), terms, DAY_ONE), DAY_ONE, htmlLines(pair.after), terms, DAY_TWO) !== null;
}

describe("P-52 前后比对", () => {
  it("AC-2: 固定样本不少于 20 对，中英文各半；一处都不漏报，也不误报", () => {
    const zh = PAIRS.filter((pair) => pair.lang === "zh").length;
    expect(PAIRS.length).toBeGreaterThanOrEqual(20);
    expect(zh).toBe(PAIRS.length / 2);
    const wrong = PAIRS.filter((pair) => judge(pair) !== pair.changed).map((pair) => `${pair.changed ? "漏掉" : "误报"} ${pair.lang} ${pair.name}`);
    expect(wrong).toEqual([]);
  });

  it.each(PAIRS.map((pair) => [`${pair.lang} ${pair.name}`, pair] as const))("AC-2: %s", (_name, pair) => {
    expect(judge(pair)).toBe(pair.changed);
  });

  it("AC-3: 交出去的只有变了的那几句，前后都在", () => {
    const pair = PAIRS[0] as PagePair;
    const terms = watchTerms(pair.query);
    const change = comparePage(markPage(htmlLines(pair.before), terms, DAY_ONE), DAY_ONE, htmlLines(pair.after), terms, DAY_TWO);
    // 紧跟着的那个短行会一起带上，让模型看得出是哪一项
    expect(change?.before[0]).toBe("时间：2027年1月9日 19:30");
    expect(change?.after[0]).toBe("时间：2027年1月10日 19:30");
    expect([...(change?.before ?? []), ...(change?.after ?? [])]).toHaveLength(4);
    expect(JSON.stringify(change)).not.toMatch(/报名截止|费用|名额|头盔/);
  });

  it.each([
    ["数字变短", "<p>价格：150 元</p>", "<p>价格：50 元</p>", true],
    ["斜杠日期", "<p>截止 1/15</p>", "<p>截止 11/5</p>", true],
    ["星期在别处出现过", "<p>Opening on Tuesday the 5th</p><p>Closed on Thursday</p>", "<p>Opening on Thursday the 5th</p><p>Closed on Thursday</p>", true],
    ["用英文单词写的钟点", "<p>The library opens at nine and closes at eight.</p>", "<p>The library opens at nine and closes at six.</p>", true],
    ["更新时间和正文日期一起变", "<p>更新时间：2026-12-22 08:00 开赛时间 3月1日</p>", "<p>更新时间：2026-12-23 08:00 开赛时间 3月2日</p>", true],
    ["按钮文字", "<button>立即报名</button><p>赛事介绍一段话。</p>", "<button>暂不可用</button><p>赛事介绍一段话。</p>", true],
    ["编码认不出的字", "<p>\ufffd\ufffd\ufffd12</p><p>说明文字</p>", "<p>\ufffd\ufffd\ufffd\ufffd12</p><p>说明文字</p>", true],
    ["倒计时跳了三天", "<p>报名截止还有 5 天</p>", "<p>报名截止还有 2 天</p>", true],
    ["倒计时正常少一天", "<p>报名截止还有 5 天</p>", "<p>报名截止还有 4 天</p>", false],
    ["页头的今天日期", "<p>2026年12月22日 星期二</p><p>赛事介绍一段话。</p>", "<p>2026年12月23日 星期三</p><p>赛事介绍一段话。</p>", false],
    ["推荐换了，后面的短句没变", '<div class="recommend"><p>甲</p></div><p>3月1日</p>', '<div class="recommend"><p>乙</p></div><p>3月1日</p>', false],
  ])("AC-2: %s", (name, before, after, changed) => {
    expect(judge({ name, lang: "zh", query: "春季马拉松报名", before, after, changed })).toBe(changed);
  });

  it("AC-8: 验证页、空白页算没读到，不当成变化", () => {
    expect(isUnreadable(htmlLines("<html><body><h1>安全验证</h1><p>请完成验证码后继续访问本站内容，谢谢你的配合。</p></body></html>"))).toBe(true);
    expect(isUnreadable(htmlLines('<html><body><div id="app"></div><script>boot()</script></body></html>'))).toBe(true);
    expect(isUnreadable(htmlLines(PAIRS[0]?.before ?? ""))).toBe(false);
  });

  it("AC-2: 区块没关好、标签写坏、很长很乱的网页也能很快比完，不丢正文", () => {
    const broken = `<div class="related">推荐<p>报名截止改到 1月5日</p>${'<a "'.repeat(60_000)}`;
    const started = performance.now();
    const lines = htmlLines(broken);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(lines.some((line) => line.text.includes("1月5日") && !line.noise)).toBe(true);
  });

  const MEGA = 1024 * 1024;
  it.each([
    ["数字串", "1".repeat(MEGA)],
    ["数字加逗号", "1,".repeat(MEGA / 2)],
    ["普通中文长段", "这是一段没有句号的长文字".repeat(Math.floor(MEGA / 36))],
  ])("AC-11: 1 MB 的%s，拆行加比对不会卡住", (_name, body) => {
    const terms = watchTerms("春季马拉松报名");
    for (const split of [htmlLines, plainLines]) {
      const started = performance.now();
      const lines = split(body);
      expect(comparePage(markPage(lines, terms, DAY_ONE), DAY_ONE, lines, terms, DAY_TWO)).toBeNull();
      // 本机约 0.1 秒；留足余量，慢机器上也不误报
      expect(performance.now() - started).toBeLessThan(3_000);
    }
  });

  it("AC-11: 很长的一行里改一个日期照样发现，交出去的那一段里看得到；太长没逐句比的后半截变了也算变", () => {
    const terms = watchTerms("春季马拉松报名");
    const page = (at: number, day: string): string => {
      const filler = "7,3,".repeat(130_000);
      return `<main><p>${filler.slice(0, at)}比赛日期3月${day}日${filler.slice(at)}</p></main>`;
    };
    const change = (at: number) => {
      const before = htmlLines(page(at, "1"));
      return comparePage(markPage(before, terms, DAY_ONE), DAY_ONE, htmlLines(page(at, "2")), terms, DAY_TWO);
    };
    for (const at of [0, 777, 5_250, 120_001]) expect(change(at)?.after.join("")).toContain("3月2日");
    expect(change(450_000)?.after).toEqual(["（网页太长，后面有变化，没有逐句比）"]);
  });
});
