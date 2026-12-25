import { describe, expect, it } from "vitest";
import { createRecheckNotes, PAGE_ADDED, PAGE_CHANGED } from "../../src/assistant/recheck/index.js";
import { createMemoryStore } from "../../src/store/index.js";
import { FIRST, html, kit, MOVED, OTHER, PAGE, QUERY, requestSize, WATCH } from "../helpers/recheck-kit.js";

describe("P-52 先比对，变了才问", () => {
  it("AC-1: 第一次照旧完整研究，并记下每页的网址、指纹、一小段原文和时间", async () => {
    const own = kit();
    expect((await own.run(0)).ok).toBe(true);
    const note = own.notes.get(WATCH);
    expect(note).toMatchObject({ query: QUERY, searchedOn: "2026-12-20", missedDays: 0 });
    expect(note?.pages).toHaveLength(1);
    expect(note?.pages[0]).toMatchObject({ url: PAGE, digest: expect.stringMatching(/^[a-f0-9]{16}$/), seenAt: new Date(2026, 11, 20, 9).toISOString() });
    expect(note?.pages[0]?.excerpt.join("")).toContain("2027年1月9日 19:30");
    expect(JSON.stringify(note)).not.toContain("<p>");
  });

  it("AC-1: 没变时记一次没有变化，模型和搜索都是 0 次", async () => {
    const own = kit();
    await own.run(0);
    const before = [own.requests.length, own.searches.length];
    expect(await own.run(1)).toEqual({ ok: true, output: { outcome: "no_change", timeChange: null, body: null }, sources: [], tokens: 0 });
    expect([own.requests.length, own.searches.length]).toEqual(before);
    expect(own.results.at(-1)).toEqual({ path: "same", ok: true, unpaid: false });
  });

  it("AC-3: 变了只问一次，只交前后那几句、追踪内容和关联待办；改期照原来的格式和来源核对返回", async () => {
    const own = kit();
    await own.run(0);
    own.pages.set(PAGE, MOVED);
    const run = await own.run(1);
    expect(run).toMatchObject({ ok: true, output: { outcome: "relevant", timeChange: { date: "2027-01-10", time: "19:30" } }, sources: [{ id: "s1", url: PAGE }] });
    expect(own.asked()).toHaveLength(1);
    const request = own.asked()[0];
    const said = JSON.stringify(request?.messages);
    for (const part of ["1月9日 19:30", "1月10日 19:30", QUERY, "去夜骑", "2027-01-09 19:30"]) expect(said).toContain(part);
    expect(said).not.toContain("头盔");
    expect(request?.tools).toEqual([]);
    expect(request?.maxOutputTokens).toBe(2_000);
    // 同样的变化第二天不再问
    await own.run(2);
    expect(own.asked()).toHaveLength(1);
  });

  it("AC-3: 引用了没给过的来源就算没查成，变化留到重试", async () => {
    const own = kit();
    await own.run(0);
    own.pages.set(PAGE, MOVED);
    own.answer = () => JSON.stringify({ outcome: "relevant", timeChange: null, body: "改期了[s9]" });
    expect(await own.run(1)).toMatchObject({ ok: false, error: "source_mismatch" });
    await own.run(1);
    expect(own.asked()).toHaveLength(2);
  });

  it("AC-4: 五个网页同时大改、网址很长时，请求体也不超过 9KB；格式不对补问一次也一样", async () => {
    const own = kit();
    const long = Array.from({ length: 5 }, (_, index) => `https://ride.example.com/${String(index)}/${"x".repeat(1_500)}`);
    const body = (month: number): string => html(...Array.from({ length: 80 }, (_, index) => `第 ${String(index)} 场夜骑改到 ${String(month)}月${String((index % 28) + 1)}日，地点在城市东门的${"长".repeat(60)}`));
    own.pages = new Map(long.map((url) => [url, body(1)]));
    await own.run(0);
    expect(own.notes.get(WATCH)?.pages).toHaveLength(5);
    for (const url of long) own.pages.set(url, body(2));
    own.answer = () => "不是 JSON";
    await own.run(1);
    expect(own.asked()).toHaveLength(2);
    for (const request of own.asked()) expect(requestSize(request)).toBeLessThanOrEqual(9_216);
    expect(JSON.stringify(own.asked()[0]?.messages)).toContain("2月1日");
    await own.run(2, {}, { maxOutputTokens: 900 });
    expect(own.asked().at(-1)?.maxOutputTokens).toBe(900);
  });

  it("AC-5: 每 3 天搜一次；只读没见过又相关的，问过之后以后一起看", async () => {
    const own = kit();
    await own.run(0);
    own.hits = [
      { title: "城市夜骑活动补充通知", url: OTHER, snippet: "城市夜骑的集合地点" },
      { title: "咖啡拉花入门", url: "https://coffee.example.com/", snippet: "周末课程" },
      { title: "城市夜骑活动", url: `${PAGE}?utm_source=x`, snippet: "城市夜骑" },
    ];
    own.pages.set(OTHER, html("城市夜骑集合时间改为 1月10日 19:30"));
    own.pages.set("https://coffee.example.com/", html("不该读这一页"));
    await own.run(1);
    await own.run(2);
    expect(own.searches).toHaveLength(1);
    const run = await own.run(3);
    expect(own.searches).toHaveLength(2);
    expect(own.asked()).toHaveLength(1);
    expect(JSON.stringify(own.asked()[0]?.messages)).toContain("以前没见过这个网页");
    expect(JSON.stringify(own.asked()[0]?.messages)).not.toContain("不该读这一页");
    expect(run).toMatchObject({ ok: true, sources: [{ url: OTHER }] });
    expect(own.notes.get(WATCH)?.pages.map((page) => page.url)).toEqual([OTHER, PAGE]);
    // 见过的不再问；再过 3 天才搜下一次
    for (const day of [4, 5, 6]) await own.run(day);
    expect(own.searches).toHaveLength(3);
    expect(own.asked()).toHaveLength(1);
  });

  it("AC-6: 全读不到算没查成；第 3 天才回到完整研究，之后重新计数", async () => {
    const own = kit();
    await own.run(0);
    const full = (): number => own.results.filter((result) => result.path === "full").length;
    own.pages.clear();
    const calls = own.requests.length;
    for (const day of [1, 1, 2, 2]) expect(await own.run(day)).toMatchObject({ ok: false, tokens: 0 });
    expect(own.requests).toHaveLength(calls);
    expect(own.notes.get(WATCH)?.missedDays).toBe(2);
    await own.run(3);
    expect(full()).toBe(2);
    expect(own.notes.get(WATCH)?.missedDays).toBe(0);
    await own.run(4);
    expect(full()).toBe(2);
    expect(own.notes.get(WATCH)?.missedDays).toBe(1);
    own.pages.set(PAGE, FIRST);
    expect(await own.run(5)).toMatchObject({ ok: true, output: { outcome: "no_change" } });
    expect(own.notes.get(WATCH)?.missedDays).toBe(0);
  });

  it("AC-6: 只有一部分读不到时照常比，读不到的那页留着上次的记录", async () => {
    const own = kit();
    own.pages.set(OTHER, FIRST);
    await own.run(0);
    own.pages.delete(OTHER);
    expect(await own.run(1)).toMatchObject({ ok: true, output: { outcome: "no_change" } });
    own.pages.set(OTHER, MOVED);
    await own.run(2);
    expect(own.asked()).toHaveLength(1);
  });

  it("AC-7: 额度用完后照常比对；有变化时不问模型，老实说有变化并给链接，同一处只说一次", async () => {
    const own = kit();
    await own.run(0);
    const calls = own.requests.length;
    own.paid = false;
    expect(await own.run(1)).toMatchObject({ ok: true, output: { outcome: "no_change" } });
    own.pages.set(PAGE, MOVED);
    expect(await own.run(2)).toMatchObject({ ok: true, output: { outcome: "weak", timeChange: null, body: `${PAGE_CHANGED}[s1]` }, sources: [{ url: PAGE }], tokens: 0 });
    expect(own.results.at(-1)).toEqual({ path: "changed", ok: true, unpaid: true });
    expect(await own.run(3)).toMatchObject({ output: { outcome: "no_change" } });
    expect(own.requests).toHaveLength(calls);
    expect(PAGE_ADDED).not.toBe(PAGE_CHANGED);
  });

  it("AC-8: 改了追踪内容就重新完整查；验证页算没有能看的（P-78），不拿它当新内容", async () => {
    const own = kit();
    await own.run(0);
    await own.run(1, { query: "城市夜骑活动的报名费用" });
    expect(own.results.map((result) => result.path)).toEqual(["full", "full"]);
    own.pages.set(PAGE, "<html><body><h1>安全验证</h1><p>请完成验证码后继续访问，谢谢你的配合和理解。</p></body></html>");
    expect(await own.run(2, { query: "城市夜骑活动的报名费用" })).toMatchObject({ ok: true, empty: true, output: { outcome: "no_change", body: null }, tokens: 0 });
  });

  it("AC-9: 全部记录有总大小上限；结束了的追踪连原文一起删掉；记录读不懂时不影响看板", async () => {
    const own = kit();
    await own.run(0);
    const note = own.notes.get(WATCH);
    if (note === null) throw new Error("没有记录");
    const page = note.pages[0];
    if (page === undefined) throw new Error("没有网页");
    const small = createRecheckNotes(own.store, 6_000);
    for (let index = 0; index < 8; index += 1) {
      small.put({ ...note, watchId: `w_${String(index)}`, checkedAt: new Date(2026, 11, 20 + index).toISOString(), pages: Array.from({ length: 5 }, () => page) });
    }
    expect(small.get("w_7")?.pages.length).toBeGreaterThan(0);
    expect(small.get("w_0")).toBeNull();
    small.keep(new Set(["w_7"]));
    expect(small.get("w_6")).toBeNull();
    expect(small.get("w_7")).not.toBeNull();
    const broken = createMemoryStore();
    broken.read = () => { throw new Error("坏了"); };
    expect(createRecheckNotes(broken).get(WATCH)).toBeNull();
  });
});

describe("P-70 复查的来源编号", () => {
  it("AC-12: 复查时写成 [1] 的也改成 [s1]；没写的照旧不通过", async () => {
    const good = kit();
    await good.run(0);
    good.pages.set(PAGE, MOVED);
    good.answer = () => JSON.stringify({ outcome: "relevant", timeChange: { date: "2027-01-10", time: "19:30" }, body: "改到 1 月 10 日 19:30[1]" });
    const run = await good.run(1);
    expect(run.ok && run.output.body).toBe("改到 1 月 10 日 19:30[s1]");
    const bare = kit();
    await bare.run(0);
    bare.pages.set(PAGE, MOVED);
    bare.answer = () => JSON.stringify({ outcome: "relevant", timeChange: { date: "2027-01-10", time: "19:30" }, body: "改到 1 月 10 日 19:30" });
    expect((await bare.run(1)).ok).toBe(false);
  });
});
