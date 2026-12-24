import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { countDays } from "../../src/pa/signals.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { chatOutputSchema } from "../../src/schemas/chat.js";
import { eventsFileSchema, messagesFileSchema, runsFileSchema, watchesFileSchema } from "../../src/schemas/index.js";
import { createFileStore } from "../../src/store/index.js";
import { enqueueChatSend, enqueueEvent, CHAT_USER } from "../helpers/chat-harness.js";
import { steps } from "../helpers/does-harness.js";
import { copied, goldPage, numberKit, type Copied, type FakePage } from "../helpers/number-kit.js";
import { bootChatWithRunCheck } from "../helpers/watch-check-harness.js";
import { getRequest, hostHeader, postForm } from "./helpers/harness.js";

const EMPTY = { version: 1 as const, items: [] };
const START = new Date(2026, 11, 24, 12, 0, 0);

/** 从说一句话到以后每天查，走真的 worker、真的页面；只有搜索、网页、模型是假的 */
function boot(numberEveryDays = 1) {
  const kit = numberKit();
  const queue: unknown[] = [];
  const random = steps();
  const watch = { ...DEFAULT_RULES.watch, numberEveryDays };
  const app = bootChatWithRunCheck({
    start: START, random, rules: { ...DEFAULT_RULES, watch },
    runChat: async () => ({ ok: true, output: chatOutputSchema.parse(queue.shift()), tokens: 1 }),
    // 没认成盯数字的，走原来的查法
    runCheck: async (input) => input.number === undefined
      ? { ok: true, output: { outcome: "relevant", timeChange: null, body: "金价还在高位[s1]" }, sources: [{ id: "s1", title: "金价", url: "https://gold.example/a" }], tokens: 1 }
      : kit.run(input),
  });
  const watches = () => app.store.read("watches", watchesFileSchema, EMPTY).items;
  const runs = () => app.store.read("runs", runsFileSchema, EMPTY).items;
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 4; round += 1) {
      await app.worker.runOnce();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const lastCard = (): string => app.store.read("messages", messagesFileSchema, EMPTY).items.filter((item) => item.card !== null).at(-1)?.id ?? "";
  return {
    ...app, kit, watches, runs, lastCard,
    /** 部署时改了开关 */
    every(days: number): void { watch.numberEveryDays = days; },
    async say(text: string, output: unknown): Promise<void> {
      queue.push(output);
      enqueueChatSend(app.store, text, app.clock.now(), random);
      await settle();
    },
    async confirm(fields: Record<string, string> = {}): Promise<void> {
      const sent = app.handler(postForm(`/cards/${lastCard()}/confirm`, { ...fields, csrf: app.csrfToken, nonce: `n${String(Math.floor(random() * 1e11)).padStart(11, "0")}` }, { host: hostHeader(app.port), origin: `http://127.0.0.1:${String(app.port)}` }, app.port));
      await settle();
      await sent;
      await settle();
    },
    async day(day: number, pages: FakePage[], readings: Copied[]): Promise<void> {
      const now = new Date(2026, 11, day, 9);
      app.setNow(now);
      Object.assign(kit, { now, pages, readings });
      app.worker.enqueueTimer({ kind: "watch", targetId: watches()[0]?.id ?? "", scheduledFor: now.toISOString() });
      await settle();
    },
    async dismiss(noticeId: string): Promise<void> {
      enqueueEvent(app.store, { userId: CHAT_USER, type: "notice_dismiss", payload: { noticeId } }, app.clock.now(), random);
      await settle();
    },
    async page(path: string): Promise<string> {
      const { body } = await app.handler(getRequest(path, {}, app.port));
      return body.slice(body.indexOf("<main>"));
    },
  };
}

const watchCard = (query: string) => ({ reply: "每天查一次，跌了告诉你。", intent: "watch", card: { kind: "watch", query, until: null } });

async function goldStarted(query = "国际金价，下跌", said = "金价跌了告诉我", numberEveryDays = 1) {
  const app = boot(numberEveryDays);
  Object.assign(app.kit, { pages: [goldPage("1012", 24)], readings: [copied("1012", 24)] });
  await app.say(said, watchCard(query));
  await app.confirm();
  return app;
}

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("P-70 从说一句到每天查", () => {
  it("AC-2: 第一次就记下起点：数、单位、口径、来源、日期，对话里写出来", async () => {
    const app = await goldStarted();
    expect(app.watches()[0]?.number).toMatchObject({ subject: "国际金价", told: false, from: [{ value: 1012, shown: "1,012", unit: "元/克", basis: "上金所 Au99.99 收盘价", url: "https://gold.example/a", date: "2026-12-24", at: START.toISOString() }] });
    const page = await app.page("/chat");
    expect(page).toContain("现在是 1,012 元/克（上金所 Au99.99 收盘价，12月24日），跌破这个价就告诉你");
    expect(app.runs()[0]?.sources.map((item) => item.url)).toEqual(["https://gold.example/a"]);
  });

  it("AC-3: 条件是「跌 1% 才说」的那条，说「股票下跌不用盯了」先问是不是它，说「金价不盯了」当场停", async () => {
    const app = await goldStarted("国际金价，跌 1% 才说", "金价跌 1% 才告诉我");
    const stop = () => ({ reply: "好。", intent: "stop", card: null, acts: [{ do: "stop", name: "金价", ids: [app.watches()[0]?.id ?? ""] }] });
    const last = () => app.store.read("messages", messagesFileSchema, EMPTY).items.at(-1)?.text;
    await app.say("股票下跌不用盯了", stop());
    expect(last()).toContain("是说「国际金价，跌 1% 才说」吗？");
    expect(app.watches()[0]?.status).toBe("active");
    await app.say("金价不盯了", stop());
    expect(last()).toBe("已停止追踪：国际金价，跌 1% 才说");
    expect(app.watches()[0]?.status).toBe("ended");
  });

  it("AC-3: 没说跌多少：卡片写清条件，给「跌 1% 才说」；开始前后都能点，起点不动", async () => {
    const app = await goldStarted();
    const before = app.watches()[0]?.number;
    expect(await app.page("/chat")).toContain("跌 1% 才说");
    await app.confirm({ step: "1" });
    expect(app.watches()).toHaveLength(1);
    expect(app.watches()[0]?.query).toContain("跌 1% 才说");
    expect(app.watches()[0]?.number).toEqual(before);
    expect(await app.page("/chat")).not.toMatch(/<button[^>]*>跌 1% 才说/);
    await app.day(25, [goldPage("1005", 25)], [copied("1005", 25)]);
    expect(app.runs().at(-1)?.number?.state).toBe("quiet");

    const early = boot();
    await early.say("金价跌了告诉我", watchCard("国际金价，下跌"));
    await early.confirm({ step: "1" });
    expect(early.watches()[0]?.query).toContain("跌 1% 才说");
  });

  it("AC-3: 用户说了数，模型漏写也补回条件，不丢", async () => {
    const app = boot();
    await app.say("上海到成都的机票低于 800 告诉我", watchCard("上海到成都机票价格"));
    expect(await app.page("/chat")).toContain("低于 800");
  });

  it("AC-4: 每次都重新搜、问一次；没到不打扰，到了写清从多少到多少，看板上能点掉", async () => {
    const app = await goldStarted();
    await app.day(25, [goldPage("1015", 25)], [copied("1015", 25)]);
    expect(app.runs().at(-1)).toMatchObject({ outcome: "no_change", body: null, number: { state: "quiet", shown: "1,015 元/克" } });
    expect(await app.page("/")).not.toContain("看记录");
    await app.day(26, [goldPage("998", 26)], [copied("998", 26)]);
    expect([app.kit.searches.length, app.kit.calls.length]).toEqual([3, 3]);
    const board = await app.page("/");
    expect(board).toContain("国际金价：从 1,012 跌到 998 元/克，跌了 1.4%");
    const id = /\/notices\/(n_[^/]+)\/dismiss/.exec(board)?.[1] ?? "";
    await app.dismiss(id);
    expect(await app.page("/")).not.toContain("从 1,012 跌到 998");
    expect(await app.page("/watches")).toContain("从 1,012 跌到 998");
  });

  it("AC-4: 来源换了不硬比，写清楚", async () => {
    const app = await goldStarted();
    await app.day(25, [goldPage("3580", 25, "other.example")], [copied("3580", 25, { basis: "另一家的报价", sourceId: "s2" })]);
    expect(app.runs().at(-1)?.number).toMatchObject({ state: "moved" });
    expect(await app.page("/watches")).toContain("换了来源");
    expect(await app.page("/")).not.toContain("看记录");
  });

  it("AC-5: 网页里没有数字：不说「没变化」，写没查到，起点不动", async () => {
    const app = await goldStarted();
    const before = app.watches()[0]?.number;
    await app.day(25, [{ site: "a.example", title: "金价怎么看", text: "金价走势平稳。" }], [copied("998", 25)]);
    expect(app.runs().at(-1)?.number).toMatchObject({ state: "none", shown: null });
    expect(app.watches()[0]?.number).toEqual(before);
    expect(await app.page("/watches")).toContain("这次没查到能用的数，下次接着查");
  });

  it("AC-6: 写清一天一次、不是实时、周末没有新价、不给买卖建议；钱的事不自动加", async () => {
    const app = boot();
    await app.say("金价跌了告诉我", watchCard("国际金价，下跌"));
    const page = await app.page("/chat");
    for (const words of ["每天查一次", "不是实时行情", "周末和节假日没有新价", "不给买卖建议"]) expect(page).toContain(words);
    const auto = boot();
    await auto.say("最近在看金价", { reply: "好。", intent: "answer", card: null, autoWatch: { query: "国际金价，下跌", reason: "你在看", todoId: null, goalId: null, category: "money" } });
    expect(auto.watches()).toEqual([]);
  });

  it("AC-7: 追踪记录按时间列出每次的数", async () => {
    const app = await goldStarted();
    await app.day(25, [goldPage("1015", 25)], [copied("1015", 25)]);
    await app.day(26, [goldPage("998", 26)], [copied("998", 26)]);
    const page = await app.page("/watches");
    expect([...page.matchAll(/<li class="figure">.*?<strong>([^<]+)<\/strong> <span>([^<]+)/g)].map((found) => [found[1], found[2]])).toEqual([["998 元/克", "到了"], ["1,015 元/克", "没到"], ["1,012 元/克", "起点"]]);
  });

  it("AC-10: 旧版本读得懂新数据；它改过再升回来，起点还在；另存的坏了也打得开", async () => {
    const app = await goldStarted();
    const dir = mkdtempSync(join(tmpdir(), "lumi-p70-"));
    dirs.push(dir);
    const store = createFileStore(dir);
    const [watches, runs] = [{ version: 1 as const, items: app.watches() }, { version: 1 as const, items: app.runs() }];
    store.write("watches", watchesFileSchema, watches);
    store.write("runs", runsFileSchema, runs);
    const file = (name: string) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as { version: 1; items: Record<string, unknown>[] };
    // 旧版本遇到不认识的字段会整页打不开：原文件里一个新字段都不能有
    expect(Object.keys(file("watches").items[0] ?? {}).sort()).toEqual(["createdAt", "endReason", "endedAt", "goalId", "id", "nextCheckAt", "query", "reason", "source", "status", "todoId", "until", "userId"]);
    expect(Object.keys(file("runs").items[0] ?? {}).sort()).toEqual(["body", "createdAt", "id", "jobId", "outcome", "retryOf", "scheduledFor", "sources", "status", "timeChange", "userId", "watchId"]);
    expect(store.read("watches", watchesFileSchema, EMPTY)).toEqual(watches);
    expect(store.read("runs", runsFileSchema, EMPTY)).toEqual(runs);
    writeFileSync(join(dir, "watches.json"), JSON.stringify({ version: 1, items: file("watches").items.map((item) => ({ ...item, until: "2027-02-01" })) }));
    expect(store.read("watches", watchesFileSchema, EMPTY).items[0]).toMatchObject({ until: "2027-02-01", number: { from: [{ value: 1012 }] } });
    writeFileSync(join(dir, "watch_extras.json"), "{坏了");
    expect(store.read("watches", watchesFileSchema, EMPTY).items[0]?.query).toBe("国际金价，下跌");
  });
});

describe("P-70 几天查一次", () => {
  const gold = () => goldStarted("国际金价，下跌", "金价跌了告诉我", 3);

  it("AC-13: 填 3：记到数以后歇两天，不搜、不问、不写记录；第三天再查", async () => {
    const app = await gold();
    expect(app.watches()[0]?.nextCheckAt).toBe(new Date(2026, 11, 27, 9).toISOString());
    for (const day of [25, 26]) await app.day(day, [goldPage("990", day)], [copied("990", day)]);
    expect([app.kit.searches.length, app.kit.calls.length, app.runs().length]).toEqual([1, 1, 1]);
    expect(app.watches()[0]?.nextCheckAt).toBe(new Date(2026, 11, 27, 9).toISOString());
    await app.day(27, [goldPage("998", 27)], [copied("998", 27)]);
    expect(app.runs().at(-1)?.number?.state).toBe("hit");
    expect(app.kit.searches).toHaveLength(2);
    expect(app.watches()[0]?.nextCheckAt).toBe(new Date(2026, 11, 30, 9).toISOString());
  });

  it("AC-13: 没查到能用的数，第二天照样查；查到了再歇三天", async () => {
    const app = await gold();
    await app.day(27, [{ site: "a.example", title: "金价怎么看", text: "金价走势平稳。" }], [copied("998", 27)]);
    expect(app.runs().at(-1)?.number?.state).toBe("none");
    expect(app.watches()[0]?.nextCheckAt).toBe(new Date(2026, 11, 28, 9).toISOString());
    expect(await app.page("/watches")).toContain("下次查：明天");
    await app.day(28, [goldPage("1015", 28)], [copied("1015", 28)]);
    expect(app.runs().at(-1)?.number?.state).toBe("quiet");
    expect(app.watches()[0]?.nextCheckAt).toBe(new Date(2026, 11, 31, 9).toISOString());
  });

  it("AC-13: 对话、卡片写「每三天查一次」，追踪页写下次哪天查；填 1 时一个字不变", async () => {
    const app = await gold();
    const chat = await app.page("/chat");
    expect(chat).toContain("每三天查一次，不是实时行情");
    expect(chat).not.toContain("每天查一次，不是");
    expect(await app.page("/watches")).toContain("下次查：12月27日");
    const daily = await goldStarted();
    expect(await daily.page("/chat")).toContain("每天查一次，不是实时行情");
    expect(await daily.page("/watches")).not.toContain("下次查");
  });
});

describe("P-70 开关", () => {
  it("AC-15: 关着：卡片、追踪页和以前一样，不改模型写的那句话，不记起点", async () => {
    const app = boot(0);
    await app.say("上海到成都的机票低于 800 告诉我", watchCard("上海到成都机票价格"));
    const card = await app.page("/chat");
    expect(card).toContain("上海到成都机票价格");
    for (const words of ["低于 800 元", "才说", "条件", "不是实时"]) expect(card).not.toContain(words);
    // 开着时打开的旧页面上点的：就当直接开始
    await app.confirm({ step: "1" });
    expect(app.watches()[0]).toMatchObject({ query: "上海到成都机票价格", status: "active" });
    expect(app.watches()[0]?.number).toBeUndefined();
    expect(app.runs().map((run) => [run.outcome, run.number])).toEqual([["relevant", undefined]]);
    expect(await app.page("/watches")).not.toMatch(/起点|下次查/);
    expect(app.kit.searches).toEqual([]);
  });

  it("AC-16: 关着时建的，打开后下一次检查就记起点；再关掉走原来的查法，记过的都在；再打开接着比", async () => {
    const app = boot(0);
    await app.say("金价跌了告诉我", watchCard("国际金价，下跌"));
    await app.confirm();
    app.every(1);
    await app.day(25, [goldPage("1012", 25)], [copied("1012", 25)]);
    expect(app.runs().at(-1)?.number?.state).toBe("base");
    await app.day(26, [goldPage("998", 26)], [copied("998", 26)]);
    const number = app.watches()[0]?.number;
    expect(number?.from[0]?.value).toBe(998);

    app.every(0);
    await app.day(27, [], []);
    expect(app.runs().at(-1)).toMatchObject({ status: "ok", outcome: "relevant" });
    expect(app.runs().at(-1)?.number).toBeUndefined();
    expect(app.watches()[0]?.number).toEqual(number);
    expect(app.kit.searches).toHaveLength(2);
    const [page, board] = [await app.page("/watches"), await app.page("/")];
    expect(page).toContain("从 1,012 跌到 998");
    expect(page).toContain("金价还在高位");
    // 已经告诉过的那条还在看板上，照样点得掉
    await app.dismiss(/\/notices\/(n_[^/]+)\/dismiss/.exec(board)?.[1] ?? "");
    expect(await app.page("/")).not.toContain("从 1,012 跌到 998");

    app.every(3);
    await app.day(29, [goldPage("990", 29)], [copied("990", 29)]);
    expect(app.runs().at(-1)?.number).toMatchObject({ state: "hit", say: expect.stringContaining("从 998 跌到 990") as string });
  });
});

describe("P-70 在 P-75 的几个数里", () => {
  const counted = (app: ReturnType<typeof boot>) => countDays({
    messages: app.store.read("messages", messagesFileSchema, EMPTY).items,
    events: app.store.read("events", eventsFileSchema, EMPTY).items,
    suggestions: [], todos: [],
  }, new Date(2026, 11, 26, 20)).find((item) => item.day === "2026-12-24");

  it("AC-14: 直接开始、之后才点「跌 1% 才说」、点掉「到了」：算没改就确认，一次重说都没有", async () => {
    const app = await goldStarted();
    await app.confirm({ step: "1" });
    await app.day(26, [goldPage("998", 26)], [copied("998", 26)]);
    const id = /\/notices\/(n_[^/]+)\/dismiss/.exec(await app.page("/"))?.[1] ?? "";
    expect(id).not.toBe("");
    await app.dismiss(id);
    expect(counted(app)).toMatchObject({ cardsGiven: 1, cardsAccepted: 1, turnsRephrased: 0 });
  });

  it("AC-14: 点「跌 1% 才说」来开始：改过条件，不算没改就确认；也不算重说，接着说下一句也不算", async () => {
    const app = boot();
    await app.say("金价跌了告诉我", watchCard("国际金价，下跌"));
    await app.confirm({ step: "1" });
    await app.say("银价跌了也告诉我", watchCard("国际银价，下跌"));
    expect(counted(app)).toMatchObject({ cardsGiven: 2, cardsAccepted: 0, turnsRephrased: 0 });
  });
});
