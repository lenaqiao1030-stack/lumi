import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { briefingsFileSchema, messagesFileSchema, watchesFileSchema } from "../../src/schemas/index.js";
import { themeCss } from "../../src/server/theme.js";
import { renderAboutPage } from "../../src/server/pages/about.js";
import { bootChat, makeGoal, makeMessage, postChat, seedStore } from "../helpers/chat-harness.js";
import { makeWatch, validWatchOutput } from "../helpers/chat-more-harness.js";
import { El, openPanel, parseHtml } from "../helpers/panel-page.js";
import { briefingRecord, createHarness, getRequest } from "./helpers/harness.js";

const NOW = new Date(2026, 11, 24, 10, 0);
const CARD = "c_panelcard001";
const WATCH = "w_autowatch001";

async function panel() {
  const made = bootChat({ start: NOW, random: Math.random, runChat: async () => ({ ok: true, output: validWatchOutput(null), tokens: 1 }) });
  seedStore(made.store, { messages: [
    makeMessage({ id: CARD, role: "lumi", text: "确认后我就开始盯", createdAt: NOW.toISOString(), card: { kind: "watch", status: "pending", data: validWatchOutput().card, resultIds: [] } }),
    makeMessage({ id: "c_autocard0001", role: "lumi", text: "我顺手加了一条", createdAt: NOW.toISOString(), card: { kind: "auto_watch", status: "confirmed", data: { query: "新展", reason: "你要去" }, resultIds: [WATCH] } }),
  ], watches: [makeWatch({ id: WATCH, source: "auto", reason: "你要去" })] });
  return openPanel(async (req) => {
    const res = await made.handler(req);
    if (req.method === "POST") await made.worker.runOnce();
    return res;
  }, made.port);
}

describe("P-59 小窗里定下的事", () => {
  it.each([`/cards/${CARD}/confirm`, `/cards/${CARD}/decline`, `/watches/${WATCH}/remove`])("AC-5: %s 做完就告诉外面的看板；光说话不告诉", async (action) => {
    const page = await panel();
    page.box().value = "没写完的一句";
    page.box().focus();
    await page.press(page.find(`form[action="${action}"]`));
    await page.settle();
    expect(page.told).toEqual(["changed"]);
    expect([page.box().value, page.active(), page.went]).toEqual(["没写完的一句", page.box(), []]);
    await page.send();
    await page.settle();
    expect(page.told).toEqual(["changed"]);
  });

  it("P-60 AC-9: 回答里有自动加的追踪，看板也看一次；普通回答不叫，之后再刷新也不重复叫", async () => {
    let auto = false;
    const made = bootChat({ start: NOW, random: Math.random, runChat: async () => ({ ok: true, output: { ...validWatchOutput(null), intent: "answer", card: null, autoWatch: auto ? { query: "AI 开发者大会的报名时间", reason: "你要报名", todoId: null, goalId: null, category: "work" as const } : null }, tokens: 1 }) });
    const page = await openPanel(async (req) => {
      const res = made.handler(req);
      if (req.method === "POST") for (let count = 0; count < 4; count += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        await made.worker.runOnce();
      }
      return res;
    }, made.port);
    const say = async (text: string): Promise<void> => {
      page.box().value = text;
      await page.send();
      await page.settle();
      await made.worker.runOnce();
      await page.tick();
    };
    await say("你好");
    expect(page.told).toEqual([]);
    auto = true;
    await say("下周有个大会");
    expect(page.all('form[action^="/watches/"]')).toHaveLength(1);
    expect(page.told).toEqual(["changed"]);
    auto = false;
    await say("谢谢");
    expect(page.told).toEqual(["changed"]);
  });

  it("AC-6: 按 Esc 请外面关掉小窗；正在选字、有打开的菜单时不关", async () => {
    const page = await panel();
    const esc = (more: Record<string, unknown> = {}): number => {
      page.key({ key: "Escape", keyCode: 27, ...more });
      return page.told.filter((one) => one === "close").length;
    };
    expect([esc({ isComposing: true }), esc({ keyCode: 229 })]).toEqual([0, 0]);
    page.picked(5000);
    expect(esc({ timeStamp: 5004 })).toBe(0);
    const menu = parseHtml('<details class="menu" open="">菜单</details>').children[0]!;
    menu.open = true;
    page.find("main")?.append(menu);
    expect([esc({ timeStamp: 6000 }), menu.open]).toEqual([0, false]);
    menu.remove();
    expect(esc({ timeStamp: 7000 })).toBe(1);
  });
});

/** 整页打开 /chat；saved 是同一个标签页里存着的东西 */
async function fullPage(html: string, saved: Map<string, string>) {
  const doc = parseHtml(html);
  const body = Object.assign(doc.querySelector("body") ?? doc, { scrollHeight: 3000 });
  const at = { y: 0 };
  const heard = new Map<string, () => void>();
  const window = { scrollTo: (_x: number, y: number) => { at.y = Math.min(y, 2200); } };
  Object.assign(window, { top: window });
  const context = vm.createContext({
    document: Object.assign(doc, { documentElement: body, body, readyState: "complete", createElement: (tag: string) => Object.assign(new El(tag, new Map()), { getContext: () => null }) }),
    window, Element: El, HTMLElement: El, HTMLFormElement: El, URL, innerWidth: 1440, innerHeight: 800, setTimeout, clearTimeout, history: {},
    matchMedia: () => ({ matches: false }), addEventListener: (kind: string, run: () => void) => heard.set(kind, run), location: { pathname: "/chat", search: "" },
    sessionStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) },
  });
  Object.defineProperty(context, "scrollY", { get: () => at.y });
  vm.runInContext(readFileSync("public/lumi.js", "utf8"), context);
  return { at, doc, leave: () => heard.get("pagehide")?.() };
}

describe("P-59 整页对话", () => {
  it("AC-7: 打开就停在最新一条；Lumi 在想、页面自己重开时，不把往上翻的人拽回来", async () => {
    const made = bootChat({ start: NOW, runChat: () => new Promise(() => {}) });
    const saved = new Map<string, string>();
    const open = async () => fullPage((await made.handler(getRequest("/chat", {}, made.port))).body, saved);
    const first = await open();
    expect(first.at.y).toBe(2200);
    first.at.y = 300;
    first.leave();
    expect((await open()).at.y).toBe(2200);
    await postChat(made.handler, made.port, made.csrfToken, "你好");
    await made.worker.runOnce();
    const thinking = await open();
    expect(thinking.at.y).toBe(2200);
    thinking.leave();
    const again = await open();
    expect(again.at.y).toBe(2200);
    again.at.y = 300;
    again.leave();
    const third = await open();
    expect(third.at.y).toBe(300);
    third.doc.fire("submit");
    third.leave();
    expect((await open()).at.y).toBe(2200);
  });

  it("AC-9: Shift+回车分的行存下来、显示时照样分行；整页提交的 \\r\\n 也一样", async () => {
    const made = bootChat({ start: NOW, random: Math.random });
    await postChat(made.handler, made.port, made.csrfToken, "第一行\r\n第二行");
    await made.worker.runOnce();
    const said = made.store.read("messages", messagesFileSchema, { version: 1, items: [] }).items.find((item) => item.role === "user");
    expect(said?.text).toBe("第一行\n第二行");
    expect((await made.handler(getRequest("/chat", {}, made.port))).body).toContain("<p>第一行\n第二行</p>");
    expect(themeCss()).toContain(".msg-user > p, .msg-lumi > p:first-child { white-space: pre-wrap; }");
  });
});

describe("P-59 文案和显示", () => {
  it("AC-8: 今天的早报没写成就说明天再来；往期写那天的；昨天那份没写成、今天还没到点，不说今天没写成", async () => {
    const { handler, store, port } = createHarness({ realNow: () => NOW });
    const put = (date: string) => store.write("briefings", briefingsFileSchema, { version: 1, items: [briefingRecord({ id: `b_${date}_aaaa`, date, reportId: null, createdAt: `${date}T01:00:00.000Z` })] });
    const read = async (path: string) => (await handler(getRequest(path, {}, port))).body;
    put("2026-12-24");
    expect(await read("/")).toContain("今天的早报没写成，明天再来看。");
    expect(await read("/news/b_2026-12-24_aaaa")).toContain("今天的早报没写成，明天再来看。");
    put("2026-12-23");
    expect(await read("/")).toContain("今天的早报还没生成。");
    expect(await read("/news/b_2026-12-23_aaaa")).toContain("那天的早报没写成。");
  });

  it("AC-8: 目标卡和改目标的卡，期限写法和追踪卡一样", async () => {
    const made = bootChat({ start: NOW });
    const goal = (id: string, deadline: string | null) => makeMessage({ id, role: "lumi", text: "请确认", card: { kind: "goal", status: "pending", data: { kind: "goal", title: "看展", deadline, context: [], withGoalWatch: null }, resultIds: [] } });
    seedStore(made.store, { goals: [makeGoal()], messages: [
      goal("c_goalcard0001", "2026-12-31"), goal("c_goalcard0002", "2027-01-31"), goal("c_goalcard0003", null),
      makeMessage({ id: "c_editcard0001", role: "lumi", text: "请确认", card: { kind: "edit", status: "pending", data: { kind: "edit", target: "goal", id: makeGoal().id, changes: { deadline: "2027-02-01" }, from: { deadline: "2026-12-31" } }, resultIds: [] } }),
    ] });
    const text = (await made.handler(getRequest("/chat", {}, made.port))).body;
    expect(text.match(/期限<\/span> [^<]+/g)).toEqual(["期限</span> 12月31日", "期限</span> 2027年1月31日", "期限</span> 不设期限"]);
    expect(text).toContain("2027年2月1日");
    expect(text).not.toMatch(/2026-12-31|2027-0/);
  });

  it("AC-11: 记忆输入框按内容定行数，最少 6 行，最多 16 行", () => {
    const rows = (text: string) => /<textarea name="text" rows="(\d+)"/.exec(renderAboutPage({ text, loadLines: 100, dailyMax: 10, csrf: "x" }))?.[1];
    expect(["", "# 关于你\n\n# 记忆", "一\n".repeat(9), "长".repeat(300), "一\n".repeat(80)].map(rows)).toEqual(["6", "6", "10", "10", "16"]);
  });

  it("AC-4: 用户要求盯油价，确认后照常建追踪", async () => {
    const card = { kind: "watch", query: "国内油价下一次调整时间", until: null };
    const made = bootChat({ start: NOW, random: Math.random });
    seedStore(made.store, { messages: [makeMessage({ id: CARD, role: "lumi", text: "确认后我就开始盯", card: { kind: "watch", status: "pending", data: card, resultIds: [] } })] });
    const page = await openPanel(async (req) => {
      const res = await made.handler(req);
      if (req.method === "POST") await made.worker.runOnce();
      return res;
    }, made.port);
    await page.press(page.find(`form[action="/cards/${CARD}/confirm"]`));
    await page.settle();
    expect(made.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items).toMatchObject([{ query: card.query, source: "explicit", status: "active" }]);
  });
});
