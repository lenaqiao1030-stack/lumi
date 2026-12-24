import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEMO_NOTE, DEMO_SEGMENTS } from "../../src/demo/bar.js";
import { STATE_CHUNK } from "../../src/demo/state.js";
import { newsOrder } from "../../src/demo/story.js";
import { URLS } from "../../src/demo/web.js";
import { closeInstances, main, ports, Visitor } from "../helpers/demo-visitor.js";
import { createHarness, getRequest } from "../server/helpers/harness.js";

afterEach(closeInstances);

const TALK = "t_sharing00001";
const REVIEW = "t_review000001";
const guide = (): string => readFileSync(join(process.cwd(), "public/demo-guide.js"), "utf8");
const row = (board: string, id: string): string => new RegExp(`<li[^>]*id="todo-${id}"[\\s\\S]*?</li>|id="todo-${id}"[\\s\\S]{0,900}`).exec(board)?.[0] ?? "";
const kinds = (board: string): string[] => [...board.matchAll(/<article class="suggestion"[^>]*data-kind="(\w+)"/g)].map((match) => match[1] ?? "");
const text = (board: string): string => board.replace(/<[^>]+>/g, "");
function counts(board: string): { checks: number; asks: number } {
  const found = /data-checks="(\d+)" data-asks="(\d+)"/.exec(board);
  return { checks: Number(found?.[1]), asks: Number(found?.[2]) };
}
const titles = (board: string): string[] => [...board.matchAll(/<li[^>]*><a[^>]*news=[^>]*>([^<]+)</g)].map((match) => match[1] ?? "");

async function visit(count = 1): Promise<Visitor> {
  return new Visitor(await ports(count, true));
}
async function press(visitor: Visitor, path: string, fields: Record<string, string> = {}): Promise<string> {
  const done = await visitor.post(path, { ret: "/", ...fields }, "/");
  expect(done.status, path).toBe(303);
  return main(await visitor.get(done.location ?? "/"));
}
async function decideAll(visitor: Visitor): Promise<string> {
  await press(visitor, "/todos/t_signup000001/date", { date: "2026-12-23", time: "" });
  await press(visitor, "/suggestions/s_sharing00001/replay");
  return press(visitor, "/todos/t_interview001/date", { date: "2026-12-21", time: "" });
}
/** 从周一早上快进到周四早上;每一步的看板 */
async function quiet(visitor: Visitor): Promise<string[]> {
  const boards: string[] = [];
  for (let step = 0; step < 6; step += 1) {
    await visitor.post("/clock", { action: "next_due", ret: "/" }, "/demo");
    boards.push(main(await visitor.get("/")));
    // 办完会问一句「怎么样了?」,只有挂在目标下的才问;和自动播放一样跳过
    if (step === 0) {
      expect(kinds(await press(visitor, "/todos/t_interview001/done"))).toEqual(["done"]);
      expect(kinds(await press(visitor, "/todos/t_draft0000001/done"))).toEqual([]);
    }
    if (step === 4) await press(visitor, "/todos/t_signup000001/done");
  }
  return boards;
}

describe("P-67 演示的先后不变", () => {
  it("AC-10: 三件要定的仍是报名、线上分享、用户访谈,不多出件数那一行", async () => {
    const board = main(await (await visit()).get("/"));
    expect([...board.matchAll(/<article[^>]* data-title="([^"]*)"/g)].map((match) => match[1])).toEqual(["报名 AI 开发者大会", "看线上分享", "整理用户访谈"]);
    expect(board).not.toMatch(/suggest-count|class="more"/);
  });
});

describe("P-46 演示剧情和开场", () => {
  it("AC-1: 一打开就是满的看板,数字从数据里数出来", async () => {
    const visitor = await visit();
    const board = main(await visitor.get("/"));
    expect(text(board)).toContain("你不在的三天，我查了 12 次。做好 1 份清单，有 3 件要你定。");
    expect(board).toContain("已备好 · 记忆纠错清单");
    expect(kinds(board)).toEqual(["change", "clash", "overdue"]);
    for (const title of ["报名 AI 开发者大会", "记忆方案评审", "看线上分享", "整理用户访谈", "写方案初稿"]) expect(board).toContain(title);
    expect(board).toContain('data-watching="4"');
    expect(counts(board)).toEqual({ checks: 12, asks: 3 });
    expect((await visitor.get("/watches")).match(/data-id="w_|id="w_|\/watches\/w_[a-z0-9]{12}\/stop/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
  });

  it("AC-2: 早报 5 条、2 条和目标有关;选上「竞品动态」后排序跟着变,并标明是演示", async () => {
    const visitor = await visit();
    const before = main(await visitor.get("/"));
    expect(text(before)).toContain("今天 5 条，2 条和你有关");
    expect(before.match(/<li class="mine">/g)).toHaveLength(2);
    expect(before).toContain("关注方向 · 演示");
    const after = await press(visitor, "/demo-topic", { topic: "竞品动态" });
    expect(titles(before)[2]).toContain("皮尤");
    expect(titles(after)[2]).toContain("Anthropic");
    expect(titles(after)[4]).toContain("皮尤");
    expect(newsOrder(["智能体", "记忆"])).toEqual([0, 1, 2, 3, 4]);
    expect(titles(await press(visitor, "/demo-topic", { topic: "竞品动态" }))).toEqual(titles(before));
  });

  it("AC-3: 三件事当场改好,看板不再有要定的;全站的按钮文字里没有日期和时间", async () => {
    const visitor = await visit();
    const labels: string[] = [];
    const collect = (page: string): void => {
      for (const [, label = ""] of page.matchAll(/<(?:button|summary|a(?= [^>]*(?:class="(?:btn-|menu-item)|data-pick)))[^>]*>([^<]*)</g)) labels.push(label);
    };
    collect(await visitor.get("/"));
    const board = await decideAll(visitor);
    await visitor.say("帮我盯着 Anthropic 的新论文");
    for (const path of ["/", "/demo", "/chat", "/watches", `/todos/${REVIEW}`, `/todos/${TALK}`, "/goals/g_memory000001"]) collect(await visitor.get(path));
    for (const label of ["改日期", "改看回放", "保持不变", "标记完成", "删除"]) expect(labels).toContain(label);
    expect(labels.filter((label) => /\d[:月日]|周[一二三四五六日]|今天|明天|昨天/.test(label))).toEqual([]);
    expect(kinds(board)).toEqual([]);
    expect(text(board)).toContain("没有要你定的事。");
    expect(row(board, TALK)).toContain("看线上分享（回放）");
    expect(text(row(board, "t_signup000001"))).toContain("周三");
    expect(text(row(board, "t_interview001"))).toContain("今天");
  });

  it("AC-4: 新追踪当场查一次;安静三天没有泡泡,周四早上才说「资料变了」,一共查 28 次", async () => {
    const visitor = await visit();
    await decideAll(visitor);
    await visitor.say("帮我盯着 Anthropic 的新论文");
    expect(counts(main(await visitor.get("/"))).checks).toBe(13);
    const boards = await quiet(visitor);
    expect(boards.map((board) => counts(board).checks)).toEqual([18, 18, 23, 23, 28, 28]);
    for (const board of boards.slice(0, 5)) expect(kinds(board)).toEqual([]);
    const last = boards[5] ?? "";
    expect(kinds(last)).toEqual(["source"]);
    expect(last).toContain('data-now="2026-12-24"');
    expect(last).toContain("演示设定（模拟）");
    expect(last).toContain(URLS.survey);
    expect(new URL(URLS.survey).hostname).toBe("demo.example");
  }, 60_000);

  it("AC-5: 每个请求都换实例,整段剧情走完是「查 28 次、问 6 次」,没有 403,进度放得进 2 个 cookie", async () => {
    const visitor = await visit(3);
    await decideAll(visitor);
    await press(visitor, "/demo-topic", { topic: "竞品动态" });
    await visitor.say("帮我盯着 Anthropic 的新论文");
    await quiet(visitor);
    expect(await press(visitor, "/demo-source/change")).not.toContain('data-kind="source"');
    await visitor.post("/demo-later", {}, "/");
    const asked = await press(visitor, `/todos/${REVIEW}/done`);
    expect(kinds(asked)).toEqual(["done"]);
    const ctx = /name="ctx" value="([^"]+)"/.exec(asked)?.[1] ?? "";
    expect(ctx).not.toBe("");
    await visitor.post("/chat", { text: "评审过了，下周三前出一版原型", ctx }, "/");
    await visitor.confirm();
    const board = main(await visitor.get("/"));
    expect(board).toContain("出一版原型");
    expect(counts(board)).toEqual({ checks: 28, asks: 6 });
    expect(main(await visitor.get("/goals/g_memory000001"))).toContain("记忆方案评审通过");
    expect(visitor.statuses.filter((status) => status >= 400)).toEqual([]);
    expect(await visitor.get("/")).toContain('data-restarted="0"');
    expect(visitor.stateText().length).toBeLessThanOrEqual(STATE_CHUNK * 2);
  }, 60_000);

  it("AC-6: 重播回到周一早上的满看板", async () => {
    const visitor = await visit(2);
    await decideAll(visitor);
    await visitor.request("POST", "/demo-restart", {});
    const board = main(await visitor.get("/"));
    expect(kinds(board)).toEqual(["change", "clash", "overdue"]);
    expect(counts(board)).toEqual({ checks: 12, asks: 3 });
  });

  it("AC-7: 「资料变了」能撤销;口令不对、别的网站或还没到时候都不改", async () => {
    const visitor = await visit();
    await visitor.get("/");
    expect((await visitor.request("POST", "/demo-topic", { topic: "记忆", csrf: "c".repeat(32) })).status).toBe(403);
    expect((await visitor.request("POST", "/demo-later", {}, "http://evil.example")).status).toBe(403);
    expect((await visitor.request("GET", "/demo-later")).status).toBe(405);
    await visitor.post("/demo-later", {}, "/");
    await press(visitor, "/demo-source/change");
    expect(main(await visitor.get("/"))).toContain('data-now="2026-12-21"');
    await decideAll(visitor);
    await quiet(visitor);
    expect(kinds(await press(visitor, "/demo-source/keep"))).toEqual([]);
    expect(kinds(await press(visitor, "/demo-source/open"))).toContain("source");
  }, 60_000);

  it("AC-8: 自动播放从心跳开屏开始,有 7 段、一句说明、暂停继续和重播,没有旧的说明框和调速", () => {
    const js = guide();
    expect(DEMO_SEGMENTS).toHaveLength(7);
    const steps = js.slice(js.indexOf("const STEPS = ["), js.indexOf("function ending()"));
    expect([...new Set([...steps.matchAll(/^ {4}\[(\d), /gm)].map((match) => Number(match[1])))]).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(js).toContain('tell("intro", { ask: true })');
    expect(js).toContain('const LENGTH = "约 95 秒"');
    expect(js).toContain("查了 ${checks} 次");
    for (const word of ["再看一遍", "自己来一遍", "问了一句「怎么样了？」，你跳过了"]) expect(js).toContain(word);
    expect(js).not.toMatch(/type = "range"|type="range"|我来点，帮我填好字/);
    expect(js).not.toMatch(/new Audio|\.mp3/);
  });

  it("AC-11: 指针点完就在原处淡出,下一次要点之前才再出现", () => {
    const js = guide();
    const tap = js.slice(js.indexOf("async function tap("), js.indexOf("async function tap(") + 1100);
    const at = (part: string): number => {
      expect(tap).toContain(part);
      return tap.indexOf(part);
    };
    expect(at("cursor.style.transform =")).toBeLessThan(at('cursor.classList.add("on")'));
    expect(at('cursor.classList.add("tap")')).toBeLessThan(at('setTimeout(() => cursor.classList.remove("tap", "on"), 160)'));
    expect(js.match(/cursor\.classList\.add\("on"\)/g)).toHaveLength(1);
    // 快到位了才显出来,不从旧地方带着影子滑过去
    expect(js).toMatch(/\.lg-c\.on\{transition:[^}]*opacity \.3s \.4s\}/);
  });

  it("AC-12: 心跳只在开屏出现,安静三天只加记录", () => {
    const js = guide();
    const lumi = readFileSync(join(process.cwd(), "public/lumi.js"), "utf8");
    expect(js + lumi).not.toMatch(/lumi:beat|tell\("beat"\)/);
    const intro = lumi.slice(lumi.indexOf('phase = "beat";'), lumi.indexOf('phase = "beat";') + 900);
    expect(lumi.match(/(?<!function )thump\(/g)?.length).toBe(intro.match(/thump\(/g)?.length);
    expect(lumi.match(/play\("beat"/g)).toHaveLength(1);
    expect(js).toContain('const CHANGE = "改日期"');
  });

  it("AC-9: 「真实和模拟」写明哪些是真的、模拟的、只在演示里有的", async () => {
    const page = await (await visit()).get("/");
    for (const line of DEMO_NOTE) expect(page).toContain(line);
    const all = DEMO_NOTE.join("");
    for (const word of ["线上分享", "评审数据", "关注方向", "资料变了", "预设", "快进"]) expect(all).toContain(word);
  });

  it("AC-10: 产品自己的看板没有演示才有的内容", async () => {
    const harness = createHarness();
    const page = await harness.handler(getRequest("/", {}, harness.port));
    expect(page.body).not.toMatch(/demo-facts|demo-topic|关注方向|资料变了/);
  });
});
