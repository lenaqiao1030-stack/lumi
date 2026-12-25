import { describe, expect, it } from "vitest";
import { onceNote, refuseUnseen, unseen, withoutUnclear } from "../../src/pa/chat-fix.js";
import { endingSaid } from "../../src/pa/goal-end.js";
import { chatOutputSchema, type ChatOutput } from "../../src/schemas/chat.js";
import { watchesFileSchema } from "../../src/schemas/index.js";
import { CHAT_USER, makeGoal, makeTodo, seedStore } from "../helpers/chat-harness.js";
import { makeWatch } from "../helpers/chat-more-harness.js";
import { act, answer, doesBoot, draft, repeatDraft } from "../helpers/does-harness.js";

const HALF = "g_halfhalf0001";
const GUITAR = "g_guitarguit01";
const goals = [makeGoal({ id: HALF, title: "年底前跑完半程马拉松" }), makeGoal({ id: GUITAR, title: "学会弹吉他" })];
const SHOES = "t_shoesshoes01";

function withGoals(more: Parameters<typeof seedStore>[1] = {}) {
  const boot = doesBoot();
  seedStore(boot.store, { goals, ...more });
  return boot;
}
const statuses = (boot: ReturnType<typeof doesBoot>): string[] => boot.goals().map((goal) => goal.status);
const texts = (said: readonly { text: string }[]): string[] => said.map((item) => item.text);

describe("P-73 对话里结束目标", () => {
  const board = {
    todos: [makeTodo({ id: SHOES, title: "洗跑鞋", goalId: HALF }), makeTodo({ id: "t_otherother01", title: "买牛奶", goalId: null })],
    watches: [
      makeWatch({ id: "w_halfwatch001", query: "半程马拉松的报名时间", source: "with_goal", goalId: HALF, todoId: null }),
      makeWatch({ id: "w_otherwatch01", query: "95 号汽油价格", todoId: null }),
    ],
  };

  it("AC-1: 「做完了」给确认卡，写清会停掉的追踪、会留下的待办，没点之前不动", async () => {
    const boot = withGoals(board);
    const said = await boot.say("半程马拉松那个目标做完了", act("done", "半程马拉松", [HALF]));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ text: "这个目标达成了吗？确认后标成达成。", card: { kind: "goal_end", status: "pending", data: { how: "achieved", items: [{ id: HALF, watches: ["半程马拉松的报名时间"], todos: ["洗跑鞋"] }] } } });
    expect(statuses(boot)).toEqual(["active", "active"]);
    const page = await boot.page("/chat");
    for (const text of ["会停掉追踪", "半程马拉松的报名时间", "会留下待办", "洗跑鞋", "标记达成", "保持不变"]) expect(page).toContain(text);
    expect(page).not.toContain("95 号汽油价格");
  });

  it("AC-1: 点「标记达成」和在目标页点一样：目标达成，随目标的追踪停，待办留着", async () => {
    const boot = withGoals(board);
    const said = await boot.say("半程马拉松那个目标做完了", act("done", "半程马拉松", [HALF]));
    await boot.confirm(said[0]?.id ?? "");
    expect(statuses(boot)).toEqual(["achieved", "active"]);
    expect(boot.watches().map((watch) => [watch.status, watch.endReason])).toEqual([["ended", "goal_ended"], ["active", null]]);
    expect(boot.todos().every((todo) => todo.status === "open")).toBe(true);
    const page = await boot.page("/chat");
    expect(page).toContain("已标成达成");
    expect(page).toContain(`/goals/${HALF}`);
  });

  it("AC-1: 「不做了」是结束；点「保持不变」不动，点「结束目标」才结束", async () => {
    const boot = withGoals();
    const first = await boot.say("吉他那个不做了", act("stop", "吉他", [GUITAR]));
    expect(first[0]).toMatchObject({ text: "要结束这个目标吗？", card: { data: { how: "abandoned" } } });
    await boot.decline(first[0]?.id ?? "");
    expect(statuses(boot)).toEqual(["active", "active"]);
    const again = await boot.say("吉他那个不做了", act("stop", "吉他", [GUITAR]));
    await boot.confirm(again[0]?.id ?? "");
    expect(statuses(boot)).toEqual(["active", "abandoned"]);
  });

  it("AC-1: 模型填反了，照用户的话来：说的是不做了，不标达成", async () => {
    const boot = withGoals();
    expect((await boot.say("吉他我不想学了", act("done", "吉他", [GUITAR])))[0]?.card).toMatchObject({ data: { how: "abandoned" } });
  });

  it("AC-2: 听不出是哪样就问；答「做完了」「不做了」直接出对应的卡，答「是」再问一次，「不是」不动", async () => {
    for (const [reply, how] of [["做完了", "achieved"], ["不做了", "abandoned"]] as const) {
      const boot = withGoals();
      const asked = await boot.say("吉他那个目标结束吧", act("stop", "吉他", [GUITAR]));
      expect(asked[0]).toMatchObject({ text: "「学会弹吉他」是做完了，还是不做了？", card: { kind: "which" } });
      expect(texts(await boot.say("是", answer("好。")))).toEqual(["「学会弹吉他」是做完了，还是不做了？"]);
      expect((await boot.say(reply, answer("好。")))[0]?.card).toMatchObject({ kind: "goal_end", data: { how, items: [{ id: GUITAR }] } });
    }
    const boot = withGoals();
    await boot.say("吉他那个目标结束吧", act("stop", "吉他", [GUITAR]));
    expect(texts(await boot.say("不是", answer("好。")))).toEqual(["好，没有动。"]);
  });

  it("AC-2: 问完是哪样以后说起别的事，不当成答了达成", async () => {
    const boot = withGoals();
    await boot.say("吉他那个目标结束吧", act("stop", "吉他", [GUITAR]));
    expect(texts(await boot.say("今天天气不错", answer("是啊。")))).toEqual(["是啊。"]);
  });

  it("AC-2: 对上几个就列出来问，答「第二个」给那一个出卡", async () => {
    const boot = doesBoot();
    const two = [makeGoal({ id: HALF, title: "通过钢琴考试" }), makeGoal({ id: GUITAR, title: "通过游泳考试" })];
    seedStore(boot.store, { goals: two });
    const asked = await boot.say("考试的目标不做了", act("stop", "考试", [HALF]));
    expect(texts(asked)).toEqual(["有几个目标都对得上，是哪一个？\n1. 通过钢琴考试\n2. 通过游泳考试"]);
    const next = await boot.say("第二个", answer("好。"));
    expect(next[0]?.card).toMatchObject({ kind: "goal_end", data: { how: "abandoned", items: [{ id: GUITAR }] } });
  });

  it("AC-2: 名字对不上先问是不是它，答「是」才出卡；一个都没有就直说；还没做完的不动", async () => {
    const boot = withGoals();
    expect(texts(await boot.say("减肥的目标不做了", act("stop", "弹吉他", [GUITAR])))).toEqual(["没找到「减肥」这个目标。是说「学会弹吉他」吗？"]);
    expect((await boot.say("是", answer("好。")))[0]?.card).toMatchObject({ kind: "goal_end", data: { items: [{ id: GUITAR }] } });
    expect(texts(await boot.say("减肥的目标不做了", act("stop", "减肥", [])))).toEqual(["没找到「减肥」这个目标，所以没有动。"]);
    expect(texts(await boot.say("吉他那个目标还没做完", act("done", "吉他", [GUITAR])))).toEqual(["「学会弹吉他」还没做完，先不标达成。"]);
    expect(statuses(boot)).toEqual(["active", "active"]);
  });

  it("AC-2: 只说「那个目标做完了」、模型没给编号：几个就列出来", async () => {
    const boot = withGoals();
    expect(texts(await boot.say("那个目标做完了", act("done", "那个目标")))[0]).toContain("1. 年底前跑完半程马拉松\n2. 学会弹吉他");
  });

  it("AC-2: 出卡以后在目标页点掉了：再点确认不说是这次办的", async () => {
    const boot = withGoals();
    const said = await boot.say("吉他那个不做了", act("stop", "吉他", [GUITAR]));
    await boot.send({ userId: CHAT_USER, type: "goal_achieve", payload: { goalId: GUITAR } });
    await boot.confirm(said[0]?.id ?? "");
    expect(statuses(boot)).toEqual(["active", "achieved"]);
    expect(await boot.page("/chat")).toContain("已经不在进行中了，没有动");
  });

  it("AC-3: 说删掉目标：直说还不能删，给结束的卡", async () => {
    const boot = withGoals();
    const said = await boot.say("把吉他那个目标删了", act("delete", "吉他", [GUITAR]));
    expect(said[0]?.text).toContain("目标还不能删除，可以先结束");
    expect(said[0]?.card).toMatchObject({ kind: "goal_end", data: { how: "abandoned" } });
  });

  it("AC-3: 待办、追踪照旧：说不用盯了没找到追踪，不会去结束名字像的目标", async () => {
    const boot = withGoals({ todos: board.todos });
    expect(texts(await boot.say("吉他不用盯了", act("stop", "吉他")))).toEqual(["没找到「吉他」这条追踪，所以没有停。"]);
    expect(texts(await boot.say("跑鞋洗好了", act("done", "洗跑鞋", [SHOES])))[0]).toContain("已完成：洗跑鞋");
  });

  it("AC-3: 同一句里还说「已标记完成」，卡还没点：换成确认后才算数", async () => {
    const boot = withGoals();
    const said = await boot.say("吉他学会了，明天买牛奶", { ...answer("已标记完成。"), intent: "todo", card: draft("买牛奶", { date: "2026-12-13" }), acts: [{ do: "done", name: "吉他", ids: [GUITAR] }] });
    expect(texts(said)).toEqual(["这个目标达成了吗？确认后标成达成。", "确认后才算数。"]);
  });

  it.each([
    ["做完了", "achieved"], ["六级考过了", "achieved"], ["半马跑完了，目标达成", "achieved"], ["不做了", "abandoned"], ["不想减了", "abandoned"], ["没做完，算了", "abandoned"], ["放弃吧", "abandoned"],
    ["驾照考下来了", "achieved"], ["雅思上岸啦", "achieved"], ["坚持不下去了", "abandoned"], ["完不成了", "abandoned"], ["跑步坚持不了", "abandoned"],
    ["结束吧", null], ["那个目标收了", null], ["先到这", null], ["还没考下来", null],
  ])("AC-2: 「%s」是 %s", (said, how) => {
    expect(endingSaid(said, "done")).toBe(how);
  });
});

describe("P-73 一次改几件", () => {
  const names = ["写贺卡", "买灯泡", "看牙", "交电费", "取包裹", "寄箱子", "洗车", "浇花", "还书", "剪头发", "修自行车"];
  const id = (index: number): string => `t_tomorrow${String(index).padStart(4, "0")}`;
  const seeded = names.map((title, order) => makeTodo({ id: id(order), title, date: "2026-12-13", time: order === 2 ? "15:00" : null, goalId: null, order }));
  const edit = (index: number, changes: Record<string, unknown> = { date: "2026-12-14" }) => ({ kind: "edit", target: "todo", id: id(index), changes });
  const move = (...indexes: number[]) => ({ reply: "确认后我就都往后挪一天。", intent: "edit", card: edit(indexes[0] ?? 0), more: indexes.slice(1).map((index) => edit(index)) });
  const start = () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: seeded });
    return boot;
  };
  const dates = (boot: ReturnType<typeof doesBoot>): (string | null)[] => boot.todos().map((todo) => todo.date);

  it("AC-4: 三件出三张修改卡，再加一条一次都确认的；没点之前不动", async () => {
    const boot = start();
    const said = await boot.say("明天的都往后挪一天", move(0, 1, 2));
    expect(said.map((item) => item.card?.kind ?? null)).toEqual([null, "edit", "edit", "edit", "edit_all"]);
    expect(texts(said).at(-1)).toBe("一共 3 件，可以一次都确认，也可以一件一件选。");
    expect(new Set(dates(boot))).toEqual(new Set(["2026-12-13"]));
    const page = await boot.page("/chat");
    expect(page).toContain("全部确认");
    expect(page).toContain("都不要");
    expect(page).not.toContain("全部加入");
    // 卡里第一行就是标题，上面那句不再写一遍
    expect(page).not.toContain("<p>「写贺卡」</p>");
    expect(page.match(/写贺卡/g)).toHaveLength(1);
    expect(page.match(/class="msg-lumi"[^>]*><span hidden>/g)).toHaveLength(3);
  });

  it("AC-4: 「全部确认」都改；先留下一件再确认，只改剩下的；「都不要」一件不改", async () => {
    const all = start();
    await all.confirm((await all.say("明天的都往后挪一天", move(0, 1, 2))).at(-1)?.id ?? "");
    expect(dates(all).slice(0, 4)).toEqual(["2026-12-14", "2026-12-14", "2026-12-14", "2026-12-13"]);
    expect(await all.page("/chat")).toContain("已确认 3 件");
    const some = start();
    const said = await some.say("明天的都往后挪一天", move(0, 1, 2));
    await some.decline(said[2]?.id ?? "");
    await some.confirm(said.at(-1)?.id ?? "");
    expect(dates(some).slice(0, 3)).toEqual(["2026-12-14", "2026-12-13", "2026-12-14"]);
    expect(await some.page("/chat")).toContain("已确认 2 件，1 件没有动");
    const none = start();
    await none.decline((await none.say("明天的都往后挪一天", move(0, 1))).at(-1)?.id ?? "");
    expect(new Set(dates(none))).toEqual(new Set(["2026-12-13"]));
    expect(await none.page("/chat")).toContain("都没有动");
  });

  it("AC-4: 超过 10 件：写清先改哪 10 件、哪几件没有改", async () => {
    const said = await start().say("明天的都往后挪一天", move(...names.keys()));
    expect(said.filter((item) => item.card?.kind === "edit")).toHaveLength(10);
    expect(said[0]?.text).toContain("一次先改 10 件：「写贺卡」「买灯泡」「看牙」「交电费」「取包裹」「寄箱子」「洗车」「浇花」「还书」「剪头发」。还有「修自行车」没有改");
  });

  it("AC-4: 找不到的那件直说，别的照出；同一件拆成两张的合成一张", async () => {
    const boot = start();
    const missing = await boot.say("明天的都往后挪一天", { ...move(0, 1), more: [edit(1), { ...edit(2), id: "t_nothing00001" }] });
    expect(missing[0]?.text).toContain("没找到要改的那一条");
    expect(missing.filter((item) => item.card?.kind === "edit")).toHaveLength(2);
    const merged = await boot.say("看牙挪到后天下午四点", { ...move(2), more: [edit(2, { time: "16:00" })] });
    expect(merged).toHaveLength(1);
    expect(merged[0]?.card).toMatchObject({ kind: "edit", data: { changes: { date: "2026-12-14", time: "16:00" } } });
    const nothing = await boot.say("把那两件都挪一天", { ...move(0), card: { ...edit(0), id: "t_nothing00001" }, more: [{ ...edit(1), id: "t_nothing00002" }] });
    expect(texts(nothing)).toEqual(["没找到要改的那一条，所以没有改。告诉我是哪一条就行。"]);
  });

  it("AC-4: 又改又记：各出各的卡，一次都确认", async () => {
    const boot = start();
    const said = await boot.say("看牙挪到后天，再记一个买蜡烛", { ...move(2), intent: "todo", card: draft("买蜡烛"), more: [edit(2)] });
    expect(said.map((item) => item.card?.kind ?? null)).toEqual([null, "todo", "edit", "edit_all"]);
    await boot.confirm(said.at(-1)?.id ?? "");
    expect(boot.todos().find((todo) => todo.title === "看牙")?.date).toBe("2026-12-14");
    expect(boot.todos().some((todo) => todo.title === "买蜡烛")).toBe(true);
  });

  it("AC-5: 旧格式照样能读；只改一件时还是一条回复一张卡", async () => {
    const old = { reply: "确认后我就改。", intent: "edit", card: edit(0) };
    for (const more of [{}, { more: null }, { more: [] }, { more: [draft("买牛奶")] }]) expect(chatOutputSchema.safeParse({ ...old, ...more }).success).toBe(true);
    const said = await start().say("贺卡往后挪一天", old);
    expect(said.map((item) => [item.text, item.card?.kind])).toEqual([["确认后我就改。", "edit"]]);
  });
});

describe("P-73 盯不了的不答应", () => {
  const watch = (query: string, reply: string): ChatOutput => ({ reply, intent: "watch", card: { kind: "watch", query, until: null } });
  it.each([["上海到北京的高铁余票", "余票"], ["楼下火锅店等位情况", "有没有空位"], ["专柜口红到货", "柜台库存"], ["那家店有没有位", "有没有空位"]])("AC-6: 「%s」盯不了：没有追踪卡，直说是哪样", async (query, name) => {
    const boot = doesBoot();
    const said = await boot.say(`${query}，有了喊我`, watch(query, "确认后我帮你盯着。"));
    expect(said.map((item) => [item.text, item.card])).toEqual([[`${name}只有对方系统里看得到，我盯不了。`, null]]);
  });
  it.each(["腊月二十八的火车票开售时间", "星河乐队演唱会开票", "上海到成都机票价格", "体检中心放号", "星河乐队演唱会的座位图"])("AC-6: 「%s」会公开发布，照旧能盯", (query) => {
    expect(unseen(query)).toBe(false);
    expect(refuseUnseen(watch(query, "确认后我帮你盯着。"))).toEqual(watch(query, "确认后我帮你盯着。"));
  });
  it.each([
    ["告诉我店名，我帮你盯有没有位子。", "有没有空位只有对方系统里看得到，我盯不了。"],
    ["是哪家店？告诉我名字，我帮你盯着有没有位。", "有没有空位只有对方系统里看得到，我盯不了。"],
    ["没问题，我帮你盯着，有余票就告诉你。", "余票只有对方系统里看得到，我盯不了。"],
    ["是哪家店？告诉我名字，我可以盯它的营业时间。我帮你盯着有没有位。", "告诉我名字，我可以盯它的营业时间。有没有空位只有对方系统里看得到，我盯不了。"],
    ["票我买不了，可以记成待办。我顺手帮你盯余票。", "票我买不了，可以记成待办。余票只有对方系统里看得到，我盯不了。"],
    ["等位我盯不了。有位了喊你也做不到。", "等位我盯不了。有位了喊你也做不到。"],
  ])("AC-6: 回复里答应的那句去掉：%s", (reply, expected) => {
    expect(refuseUnseen({ reply, intent: "answer", card: null }).reply).toBe(expected);
  });
  it.each(["确认后我就记下，到时提醒你去店里排队。", "你可以自己留意余票。", "有位朋友要来，到时候告诉你。", "盯不了余票，开售了告诉你。"])("AC-6: 不拦过头：%s", (reply) => {
    expect(refuseUnseen({ reply, intent: "answer", card: null }).reply).toBe(reply);
  });
  it("AC-6: 待办照记，只去掉要盯余票的那条", () => {
    const card = { ...draft("买火车票"), watchQuery: "火车票余票" } as ChatOutput["card"];
    // P-78 AC-17：盯不了，「有了就喊你」也一起去掉；让人自己去的提醒不动
    for (const call of ["喊你", "叫你"]) expect(refuseUnseen({ reply: `我帮你留意余票，有了就${call}。确认后我就记下。`, intent: "todo", card }).reply).toBe("确认后我就记下。余票只有对方系统里看得到，我盯不了。");
    expect(refuseUnseen({ reply: "我帮你留意余票，到点提醒你。确认后我就记下。", intent: "todo", card }).reply).toContain("到点提醒你。");
    expect(refuseUnseen({ reply: "确认后我就记下。", intent: "todo", card })).toMatchObject({ card: { title: "买火车票", watchQuery: null }, reply: "确认后我就记下。余票只有对方系统里看得到，我盯不了。" });
  });
  it("AC-6: 卡上盯的是放票：卡留着，只去掉答应余票的那半句；有卡时照样能问是哪家", () => {
    const card = watch("腊月二十八的火车票放票时间", "好，确认后我每天查一次放票时间，有余票就告诉你。");
    expect(refuseUnseen(card)).toEqual({ ...card, reply: "好，确认后我每天查一次放票时间。余票只有对方系统里看得到，我盯不了。" });
    const todo = { reply: "确认后我就记下。是哪家店？我帮你盯着有没有位。", intent: "todo", card: draft("去吃火锅") } as ChatOutput;
    expect(refuseUnseen(todo).reply).toBe("确认后我就记下。是哪家店？有没有空位只有对方系统里看得到，我盯不了。");
  });
});

describe("P-73 几张卡时的重复，和习惯", () => {
  const NOTE = "现在还不能按起止日期重复，只先记明天这一次。";
  it("AC-7: 有起止的每天和别的事一起说：只在那张卡上说清，回复里不留每天", async () => {
    const boot = doesBoot();
    const said = await boot.say("从明天到下周日每天九点吃药，周六去看展", {
      reply: "确认后我会每天九点提醒你吃药。", intent: "todo",
      card: draft("吃药", { date: "2026-12-13", time: "09:00" }), more: [draft("看展", { date: "2026-12-19" })],
    });
    expect(texts(said)).toEqual(["确认后我就记下。", `「吃药」：${NOTE}`, "「看展」", "一共 2 件，可以一次都加入，也可以一件一件选。"]);
  });
  it.each([
    ["从明天到周日，每天九点吃药，周六去看展", "吃药", ["吃药", "看展"], NOTE],
    ["周六去看展，每天九点吃药，到周日为止", "吃药", ["看展", "吃药"], NOTE],
    ["从明天到周日每天九点吃药、量血压", "量血压", ["吃药", "量血压"], NOTE],
    ["从明天到周日出差，每天九点吃药", "出差", ["出差", "吃药"], null],
    ["每天九点吃药，周六去看展", "吃药", ["吃药", "看展"], null],
    ["每月五号交房租，周六去看展", "交房租", ["交房租", "看展"], "现在还不能按这个频率重复，先记下一次的。"],
    ["每月五号交房租，周六去看展", "看展", ["交房租", "看展"], null],
  ])("AC-7: 「%s」里的「%s」", (said, title, titles, expected) => {
    expect(onceNote({ title, when: "明天" }, said, "确认后我就记下。", titles)).toBe(expected);
  });
  it("AC-7: 一张是真的每天、一张是一次：都不说只记一次", async () => {
    const said = await doesBoot().say("每天九点吃药，周六去看展", { reply: "确认后我就记下。", intent: "todo", card: draft("吃药", { time: "09:00", repeat: repeatDraft() }), more: [draft("看展", { date: "2026-12-19" })] });
    expect(texts(said).join()).not.toContain("只先记");
  });

  it("AC-8: 习惯已经写进记忆：不出待办卡，回复里不留「确认后」", async () => {
    const boot = doesBoot();
    const said = await boot.say("我吃饭不放葱", { reply: "确认后我就记下。", intent: "todo", card: draft("吃饭不放葱"), memory: { text: "吃饭不放葱", replaceLine: null } });
    expect(texts(said)).toEqual(["好的。", "记下了：吃饭不放葱"]);
    expect(said.some((item) => item.card?.kind === "todo")).toBe(false);
  });
  it("AC-8: 有日期的、标题不一样的、明说要提醒的，待办照留", async () => {
    for (const [text, card] of [["明天不吃早饭", draft("不吃早饭", { date: "2026-12-13" })], ["不吃早饭，要买牛奶", draft("买牛奶")], ["提醒我不吃早饭", draft("不吃早饭")]] as const) {
      const said = await doesBoot().say(text, { reply: "确认后我就记下。", intent: "todo", card, memory: { text: "不吃早饭", replaceLine: null } });
      expect(said[0]?.card?.kind).toBe("todo");
    }
  });
});

it("P-73 AC-1: 目标自己加的追踪不随目标停，卡上也不写它会停", async () => {
  const boot = withGoals({ watches: [makeWatch({ id: "w_autowatch001", query: "吉他谱网站更新", source: "auto", reason: "你在学吉他", goalId: GUITAR, todoId: null })] });
  const said = await boot.say("吉他那个不做了", act("stop", "吉他", [GUITAR]));
  expect(said[0]?.card).toMatchObject({ data: { items: [{ watches: [] }] } });
  await boot.confirm(said[0]?.id ?? "");
  expect(boot.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items[0]?.status).toBe("active");
});

describe("P-73 还在问是哪个", () => {
  const todo = (title: string, watchQuery: string | null) => ({ kind: "todo" as const, title, date: "2026-12-13", time: null, remind: null, goalId: null, watchQuery });
  const of = (reply: string, more: Partial<ChatOutput> = {}): ChatOutput => ({ reply, intent: "todo", card: todo("去物业拿钥匙", "小区物业，钥匙领取的通知"), ...more }) as ChatOutput;
  it("AC-21: 问是哪个物业，待办照记，不带追踪", async () => {
    const said = await doesBoot().say("明天下午四点去物业拿钥匙", of("确认后我就记下。要不要顺带帮你盯领钥匙的通知？告诉我是哪个物业。"));
    expect(said[0]?.card).toMatchObject({ kind: "todo", data: { title: "去物业拿钥匙", watchQuery: null } });
  });
  it.each(["确认后我就记下。要几点提醒你？", "确认后我就记下。放在哪个目标下？", "确认后我就记下。哪个时间方便？", "确认后我就记下，不管是哪家都帮你看着。",
    "确认后我就记下。是哪个周五？", "确认后我就记下。哪个星期六呢？", "确认后我就记下。是哪个礼拜天？", "确认后我就记下。要我顺便盯着这个品牌的上新吗？", "确认后我就记下。要不要盯这个型号？"])("AC-21: 问的是别的，不动：%s", (reply) => {
    expect(withoutUnclear(of(reply))).toEqual(of(reply));
  });
  it.each(["是什么品牌？", "是哪个型号？", "告诉我品牌和型号，我再盯。", "你告诉我品牌和型号，我就建一条追踪。", "那家店叫什么名字？", "店名是什么？", "品牌和型号是？", "品牌和型号告诉我一下。"])("AC-21: 在问是哪个，追踪去掉：%s", (reply) => {
    expect(withoutUnclear(of(`确认后我就记下。${reply}`)).card).toMatchObject({ watchQuery: null });
  });
  it("AC-21: 目标的、自动添加的也一样", () => {
    const goal = of("是哪场比赛？", { intent: "goal", card: { kind: "goal", title: "跑完半马", deadline: null, context: [], withGoalWatch: "半马报名时间" } });
    expect(withoutUnclear(goal).card).toMatchObject({ withGoalWatch: null });
    const auto = of("你说的是哪一家？", { intent: "answer", card: null, autoWatch: { query: "美术馆开放时间", reason: "你要去", todoId: null, goalId: null, category: "other" } });
    expect(withoutUnclear(auto).autoWatch).toBeNull();
  });
  it("AC-21: 几件事只去掉问的那件；分不出来就不动", () => {
    const show = todo("看《长夏》", "青禾剧场《长夏》演出时间");
    const two = (reply: string): ChatOutput => of(reply, { more: [show] });
    expect(withoutUnclear(two("确认后我就记下。是哪个物业？"))).toMatchObject({ card: { watchQuery: null }, more: [{ watchQuery: show.watchQuery }] });
    expect(withoutUnclear(two("确认后我就记下。《长夏》是哪场？"))).toMatchObject({ card: { watchQuery: "小区物业，钥匙领取的通知" }, more: [{ watchQuery: null }] });
    expect(withoutUnclear(two("确认后我就记下。是哪家？"))).toEqual(two("确认后我就记下。是哪家？"));
  });

  const ask = answer("现在还不确定是哪一款；你告诉我品牌和型号，我就建一条追踪。");
  it("AC-22: 没建起来的追踪，说算了就答先不盯了", async () => {
    for (const [text, name] of [["牌子我忘了，算了先不管它", "新出的电饭煲降价"], ["不用了", "那条追踪"]] as const) {
      const boot = doesBoot();
      await boot.say("帮我盯下那个新出的电饭煲啥时候降价", ask);
      expect(texts(await boot.say(text, act("stop", name)))).toEqual(["好，先不盯了。"]);
    }
  });
  it("AC-22: 说的是另一条、上一句没在问、已经建了追踪的，照旧说没找到", async () => {
    const other = doesBoot();
    await other.say("帮我盯下那个新出的电饭煲啥时候降价", ask);
    expect(texts(await other.say("算了，汽油那条也不用盯了", act("stop", "汽油价格")))[0]).toContain("没找到");
    const plain = doesBoot();
    await plain.say("电饭煲怎么选", answer("看容量就行。"));
    expect(texts(await plain.say("电饭煲不用盯了", act("stop", "电饭煲")))[0]).toContain("没找到");
  });
});
