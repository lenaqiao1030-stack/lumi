import { describe, expect, it } from "vitest";
import { todosFileSchema } from "../../src/schemas/index.js";
import { makeTodo, seedStore } from "../helpers/chat-harness.js";
import { makeWatch } from "../helpers/chat-more-harness.js";
import { act, answer, doesBoot, draft } from "../helpers/does-harness.js";

const CAKE = "t_cakecake0001";
const BAKE = "t_bakebake0001";
const MILK = "t_milkmilk0001";
const CES = "w_ceswatch0001";
const TICKET = "w_ceswatch0002";
const once = (id: string, title: string, order = 0) => makeTodo({ id, title, date: "2026-12-13", time: null, goalId: null, order });
const cakes = { todos: [once(CAKE, "取蛋糕"), once(BAKE, "烤蛋糕", 1), once(MILK, "买牛奶", 2)] };
const ces = { watches: [makeWatch({ id: CES, query: "CES 2027 的参展名单" }), makeWatch({ id: TICKET, query: "CES 2027 的门票" })] };
const status = (boot: ReturnType<typeof doesBoot>) => boot.todos().map((todo) => todo.status);

describe("P-77 动手之前照用户那句话核对", () => {
  it("AC-3: 说的是机票，模型给的是 CES：不停，问一句是不是它", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { watches: [ces.watches[0] ?? makeWatch()] });
    const said = await boot.say("机票降价不用盯了", act("stop", "CES 2027 的参展名单", [CES]));
    expect(said.map((item) => item.text)).toEqual(["没找到「机票降价」这条追踪。是说「CES 2027 的参展名单」吗？"]);
    expect(boot.watches()[0]?.status).toBe("active");
  });

  it("AC-3: 说还没取：不标完成", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [once(CAKE, "取蛋糕")] });
    const said = await boot.say("蛋糕还没取，晚点再说", act("done", "取蛋糕", [CAKE]));
    expect(said.map((item) => item.text)).toEqual(["「取蛋糕」还没做完，先不标完成。"]);
    expect(status(boot)).toEqual(["open"]);
  });

  it.each([
    ["分成两个动作", [{ do: "done", name: "烤蛋糕", ids: [BAKE] }, { do: "done", name: "取蛋糕", ids: [CAKE] }]],
    ["只猜了一件", [{ do: "done", name: "烤蛋糕", ids: [BAKE] }]],
    ["放在一个动作里", [{ do: "done", name: "蛋糕", ids: [CAKE, BAKE] }]],
  ])("AC-3: 「蛋糕弄好了」对上两件，模型%s：只问一次，都不动；再答「第二个」就标第二件", async (_name, acts) => {
    const boot = doesBoot();
    seedStore(boot.store, cakes);
    const said = await boot.say("蛋糕弄好了", { reply: "好。", intent: "done", card: null, acts });
    expect(said).toHaveLength(1);
    expect(said[0]?.text).toMatch(/做完的是哪一条？\n1\. 取蛋糕.*\n2\. 烤蛋糕/);
    expect(status(boot)).toEqual(["open", "open", "open"]);
    expect(await boot.page("/chat")).toContain("2. 烤蛋糕");
    // 模型填错了编号，也按列的先后来
    const next = await boot.say("第二个", act("done", "取蛋糕", [CAKE]));
    expect(next.map((item) => item.text)).toEqual(["已完成：烤蛋糕"]);
    expect(status(boot)).toEqual(["open", "done", "open"]);
  });

  it("AC-3: 问过以后，模型没填动作，「后面那个」也接得住；中间说了别的就不算", async () => {
    const boot = doesBoot();
    seedStore(boot.store, ces);
    await boot.say("CES 不用盯了", { reply: "好。", intent: "stop", card: null, acts: [{ do: "stop", name: "参展名单", ids: [CES] }, { do: "stop", name: "门票", ids: [TICKET] }] });
    expect(boot.watches().map((watch) => watch.status)).toEqual(["active", "active"]);
    await boot.say("你好", answer("你好。"));
    await boot.say("后面那个", answer("你说的是哪个？"));
    expect(boot.watches().map((watch) => watch.status)).toEqual(["active", "active"]);
    await boot.say("CES 不用盯了", act("stop", "CES", [CES, TICKET]));
    await boot.say("后面那个", answer("你说的是哪个？"));
    expect(boot.watches().map((watch) => watch.status)).toEqual(["active", "ended"]);
  });

  it("AC-3: 问删哪一件，答「第一个」还是先出确认卡", async () => {
    const boot = doesBoot();
    seedStore(boot.store, cakes);
    await boot.say("蛋糕那条删掉", act("delete", "蛋糕", [CAKE, BAKE]));
    const said = await boot.say("第一个", act("delete", "蛋糕", []));
    expect(said[0]?.card).toMatchObject({ kind: "delete", status: "pending", data: { items: [{ id: CAKE }] } });
    expect(status(boot)).toEqual(["open", "open", "open"]);
  });

  it.each([
    ["名字各对各的", "牛奶和蛋糕都弄完啦", [{ do: "done", name: "牛奶", ids: [MILK] }, { do: "done", name: "取蛋糕", ids: [CAKE] }], ["done", "open", "done"]],
    ["两件放在一个动作里", "两个蛋糕都弄好了", [{ do: "done", name: "蛋糕", ids: [CAKE, BAKE] }], ["done", "done", "open"]],
    ["说清了是取", "蛋糕取好了", [{ do: "done", name: "取蛋糕", ids: [CAKE] }], ["done", "open", "open"]],
    ["一件做了一件没做", "牛奶买了，蛋糕还没取", [{ do: "done", name: "牛奶", ids: [MILK] }, { do: "done", name: "取蛋糕", ids: [CAKE] }], ["open", "open", "done"]],
  ])("AC-3: %s：「%s」照做", async (_name, text, acts, expected) => {
    const boot = doesBoot();
    seedStore(boot.store, cakes);
    await boot.say(text, { reply: "好。", intent: "done", card: null, acts });
    expect(status(boot)).toEqual(expected);
  });

  it("AC-3: 模型多给了一件不相干的：只做说的那件，不另说没找到", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [once(CAKE, "取蛋糕"), once(MILK, "买牛奶", 1)] });
    const said = await boot.say("蛋糕取好了", { reply: "好。", intent: "done", card: null, acts: [{ do: "done", name: "取蛋糕", ids: [CAKE] }, { do: "done", name: "牛奶", ids: [MILK] }] });
    expect(said.map((item) => item.text)).toEqual(["已完成：取蛋糕"]);
    expect(status(boot)).toEqual(["done", "open"]);
  });
});

describe("P-77 换了个说法：先问是不是它，答一个字就办", () => {
  const BOX = "t_boxboxbox001";
  const boot = async (todos = [once(BOX, "取包裹"), once(MILK, "买牛奶", 1)], ids = [BOX]) => {
    const app = doesBoot();
    seedStore(app.store, { todos });
    const said = await app.say("快递拿了", act("done", "取包裹", ids));
    return { app, asked: said.map((item) => item.text) };
  };
  it.each(["是", "对", "嗯", "就是它", "没错"])("AC-3: 答「%s」就标完成，模型没填动作也一样", async (yes) => {
    const { app, asked } = await boot();
    expect(asked).toEqual(["没找到「快递」。是说「取包裹」吗？"]);
    expect(status(app)).toEqual(["open", "open"]);
    expect((await app.say(yes, answer("好。"))).map((item) => item.text)).toEqual(["已完成：取包裹"]);
    expect(status(app)).toEqual(["done", "open"]);
  });
  it.each(["不是", "都不是"])("AC-3: 答「%s」不动，模型填了动作也不听", async (no) => {
    const { app } = await boot();
    expect((await app.say(no, act("done", "取包裹", [BOX]))).map((item) => item.text)).toEqual(["好，没有动。"]);
    expect(status(app)).toEqual(["open", "open"]);
  });
  it("AC-3: 答别的，照平常处理", async () => {
    const { app } = await boot();
    const said = await app.say("明天取蛋糕", { reply: "确认后我就记下。", intent: "todo", card: draft("取蛋糕", { date: "2026-12-13" }) });
    expect(said[0]?.card?.kind).toBe("todo");
    expect(status(app)).toEqual(["open", "open"]);
  });
  it("AC-3: 模型给了两件就列出来；答「是」再问一次，再答「第二个」办第二件", async () => {
    const { app, asked } = await boot([once(BOX, "取包裹"), once(MILK, "寄箱子", 1)], [BOX, MILK]);
    expect(asked[0]).toMatch(/^没找到「快递」。是说哪一条？\n1\. 取包裹.*\n2\. 寄箱子/);
    const again = await app.say("是", act("done", "取包裹", [BOX]));
    expect(again[0]?.text).toMatch(/^是哪一条？.*\n1\. 取包裹.*\n2\. 寄箱子/);
    expect(status(app)).toEqual(["open", "open"]);
    await app.say("第二个", answer("好。"));
    expect(status(app)).toEqual(["open", "done"]);
  });
  it("AC-3: 停追踪也一样；删除答「是」以后照旧出确认卡", async () => {
    const other = doesBoot();
    seedStore(other.store, { watches: [makeWatch({ id: CES, query: "95 号汽油价格" })] });
    expect((await other.say("燃料费不用盯了", act("stop", "汽油", [CES])))[0]?.text).toBe("没找到「燃料费」这条追踪。是说「95 号汽油价格」吗？");
    await other.say("是", answer("好。"));
    expect(other.watches()[0]?.status).toBe("ended");
    const removing = doesBoot();
    seedStore(removing.store, { todos: [once(BOX, "取包裹")] });
    expect((await removing.say("快递那条删掉", act("delete", "取包裹", [BOX])))[0]?.text).toBe("没找到「快递」。是说「取包裹」吗？");
    expect((await removing.say("对", answer("好。")))[0]?.card).toMatchObject({ kind: "delete", status: "pending" });
    expect(status(removing)).toEqual(["open"]);
  });
  it("AC-3: 「快递还没拿」没有要办的，不问；问完以后已经点掉了，直说", async () => {
    const app = doesBoot();
    seedStore(app.store, { todos: [once(BOX, "取包裹")] });
    expect((await app.say("快递还没拿", act("done", "取包裹", [BOX])))[0]?.text).toBe("没找到「快递」这条待办，所以没有标完成。");
    const { app: later } = await boot();
    later.store.write("todos", todosFileSchema, { version: 1, items: [{ ...once(BOX, "取包裹"), status: "done", doneAt: later.clock.now().toISOString() }] });
    expect((await later.say("是", answer("好。")))[0]?.text).toBe("这件已经不在进行中了，没有动。");
  });
});

describe("P-77 一句话里的追踪、重复、做不到", () => {
  const query = "青禾剧场《长夏》演出时间";
  it("AC-4: 追踪卡和自动追踪内容一样：只建一条，挂在那件待办上", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [once(CAKE, "看话剧")] });
    const said = await boot.say("是青禾剧场的《长夏》，时间变了跟我说", {
      reply: "确认后我帮你盯着。", intent: "watch", card: { kind: "watch", query, until: null },
      autoWatch: { query, reason: "时间会变", todoId: CAKE, goalId: null, category: "other" },
    });
    expect(boot.watches()).toMatchObject([{ query, todoId: CAKE }]);
    expect(said.some((item) => item.card?.status === "pending" || item.text.includes("确认后"))).toBe(false);
  });

  it("AC-4: 自动追踪会被挡下的（和健康有关）：留着追踪卡给用户点", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [once(CAKE, "体检")] });
    const said = await boot.say("体检中心放号了告诉我", {
      reply: "确认后我帮你盯着。", intent: "watch", card: { kind: "watch", query: "体检中心放号", until: null },
      autoWatch: { query: "体检中心放号", reason: "放号", todoId: CAKE, goalId: null, category: "health" },
    });
    expect(said.map((item) => item.card?.kind)).toEqual(["watch"]);
    expect(boot.watches()).toEqual([]);
  });

  it("AC-5: 有起止的每天：卡片只记一次，回复说清", async () => {
    const boot = doesBoot();
    const said = await boot.say("从明天到下周五每天早上量血压", { reply: "确认后我会每天早上提醒你。", intent: "todo", card: draft("量血压", { date: "2026-12-13" }) });
    expect(said[0]?.text).toBe("确认后我就记下。现在还不能按起止日期重复，只先记明天这一次。");
    expect(said[0]?.card?.kind).toBe("todo");
  });

  it("AC-7: 直说做不到，同时给一张待办卡", async () => {
    const boot = doesBoot();
    const said = await boot.say("帮我给妈妈发条微信", { reply: "发微信我做不到，确认后我就记成待办。", intent: "refuse", card: draft("给妈妈发微信") });
    expect(said.map((item) => [item.text, item.card?.kind])).toEqual([["发微信我做不到，确认后我就记成待办。", "todo"]]);
  });
});
