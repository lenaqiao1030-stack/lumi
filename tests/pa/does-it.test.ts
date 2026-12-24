import { describe, expect, it } from "vitest";
import { makeGoal, makeTodo, seedStore, GOAL_A } from "../helpers/chat-harness.js";
import { makeWatch } from "../helpers/chat-more-harness.js";
import { act, answer, doesBoot, draft, undoIdOf } from "../helpers/does-harness.js";
import { materialsFileSchema, type Material } from "../../src/schemas/index.js";

const CAKE = "t_cakecake0001";
const FILM = "t_filmfilm0001";
const CES = "w_ceswatch0001";

const cake = makeTodo({ id: CAKE, title: "取蛋糕", date: "2026-12-13", time: "10:00", goalId: null });

describe("P-69 一句话里几件事", () => {
  const two = {
    reply: "这两件确认后我就记下。",
    intent: "todo",
    card: draft("取蛋糕", { date: "2026-12-13", time: "10:00" }),
    more: [draft("给妈妈打电话", { date: "2026-12-14" })],
  };

  it("AC-1: 两件事出两张卡，各有各的标题、日期、时间和提醒，不合并", async () => {
    const boot = doesBoot();
    const said = await boot.say("周日 10 点取蛋糕，周一给妈妈打电话", two);
    const cards = said.filter((item) => item.card?.kind === "todo").map((item) => item.card?.data);
    expect(cards).toMatchObject([
      { title: "取蛋糕", date: "2026-12-13", time: "10:00", remind: "hour_before" },
      { title: "给妈妈打电话", date: "2026-12-14", time: null, remind: "same_day_0800" },
    ]);
    expect(said.at(-1)?.card?.kind).toBe("todo_all");
    expect(boot.todos()).toEqual([]);
    const page = await boot.page("/chat");
    expect(page).toContain("全部加入");
    expect(page).toContain("都不要");
  });

  it("AC-1: 「全部加入」一次都记下，每条卡片都写明已加入", async () => {
    const boot = doesBoot();
    const said = await boot.say("周日 10 点取蛋糕，周一给妈妈打电话", two);
    await boot.confirm(said.at(-1)?.id ?? "");
    expect(boot.todos().map((todo) => [todo.title, todo.date, todo.time])).toEqual([
      ["取蛋糕", "2026-12-13", "10:00"],
      ["给妈妈打电话", "2026-12-14", null],
    ]);
    expect(boot.lumi().filter((item) => item.card !== null).map((item) => item.card?.status)).toEqual(["confirmed", "confirmed", "confirmed"]);
    expect(await boot.page("/chat")).toContain("已加入 2 件");
  });

  it("AC-1: 可以单独去掉一件，再把剩下的加入", async () => {
    const boot = doesBoot();
    const said = await boot.say("周日 10 点取蛋糕，周一给妈妈打电话", two);
    await boot.decline(said.find((item) => item.card?.kind === "todo")?.id ?? "");
    await boot.confirm(said.at(-1)?.id ?? "");
    expect(boot.todos().map((todo) => todo.title)).toEqual(["给妈妈打电话"]);
    expect(await boot.page("/chat")).toContain("已加入 1 件，1 件没有加入");
  });

  it("AC-1: 「都不要」一件也不记", async () => {
    const boot = doesBoot();
    const said = await boot.say("周日 10 点取蛋糕，周一给妈妈打电话", two);
    await boot.decline(said.at(-1)?.id ?? "");
    expect(boot.todos()).toEqual([]);
    expect(await boot.page("/chat")).not.toContain("全部加入");
  });

  it("P-73 AC-13: 十一件先列 10 件，没列的写出来；十件都列", async () => {
    const boot = doesBoot();
    const names = ["买牛奶", "寄快递", "交电费", "洗车", "订机票", "买灯泡", "剪头发", "还书", "取包裹", "浇花", "修自行车"];
    const said = await boot.say(names.join("、"), {
      reply: "先列这几件。",
      intent: "todo",
      card: draft(names[0] ?? ""),
      more: names.slice(1).map((name) => draft(name)),
    });
    expect(said.filter((item) => item.card?.kind === "todo")).toHaveLength(10);
    expect(said[0]?.text).toContain("一次先列 10 件，还有「修自行车」没有列");
    const ten = await doesBoot().say(names.slice(0, 10).join("、"), { reply: "确认后我就记下。", intent: "todo", card: draft(names[0] ?? ""), more: names.slice(1, 10).map((name) => draft(name)) });
    expect(ten.filter((item) => item.card?.kind === "todo")).toHaveLength(10);
    expect(ten[0]?.text).toBe("确认后我就记下。");
  });

  it("AC-1: 只有一件时还是一条回复一张卡", async () => {
    const boot = doesBoot();
    const said = await boot.say("周日 10 点取蛋糕", { ...two, more: null });
    expect(said).toHaveLength(1);
    expect(said[0]?.card?.kind).toBe("todo");
  });
});

describe("P-69 说做完了", () => {
  it("AC-2: 对上一条就标完成，回复写明，能撤销", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [cake], watches: [makeWatch({ todoId: CAKE })] });
    const said = await boot.say("蛋糕取好了", act("done", "取蛋糕", [CAKE]));
    expect(said.map((item) => item.text)).toEqual(["已完成：取蛋糕"]);
    expect(boot.todos()[0]?.status).toBe("done");
    expect(boot.watches()[0]?.status).toBe("ended");
    expect(await boot.page("/chat")).toContain("撤销");
    await boot.undo(undoIdOf(said[0]));
    expect(boot.todos()[0]?.status).toBe("open");
    expect(boot.watches()[0]?.status).toBe("active");
    expect(await boot.page("/chat")).toContain("已撤销");
  });

  it("AC-2: 对上好几条就问是哪一条，一条也不动", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [cake, makeTodo({ id: FILM, title: "取蛋糕模具", goalId: null })] });
    const said = await boot.say("蛋糕取好了", act("done", "蛋糕", [CAKE, FILM]));
    expect(said[0]?.text).toContain("做完的是哪一条");
    expect(said[0]?.text).toContain("取蛋糕模具");
    expect(boot.todos().every((todo) => todo.status === "open")).toBe(true);
  });

  it("AC-2: 一条也没对上就说没找到", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [cake] });
    const said = await boot.say("护照办好了", act("done", "办护照"));
    expect(said[0]?.text).toBe("没找到「办护照」这条待办，所以没有标完成。");
    expect(boot.todos()[0]?.status).toBe("open");
  });

  it("AC-2: 模型编了一个不存在的编号，也按标题再找", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [cake] });
    await boot.say("蛋糕取好了", act("done", "取蛋糕", ["t_nothing00001"]));
    expect(boot.todos()[0]?.status).toBe("done");
  });

  it("AC-2: 挂在目标下的接着问「怎么样了」", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { goals: [makeGoal()], todos: [makeTodo({ id: CAKE, title: "看样板间", goalId: GOAL_A })] });
    const said = await boot.say("样板间看完了", act("done", "看样板间", [CAKE]));
    expect(said[0]?.text).toBe("已完成：看样板间\n怎么样了？");
  });

  it("AC-2: 一句话里又做完又新加，两件都办", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [cake] });
    const said = await boot.say("蛋糕取好了，明天还要买蜡烛", {
      reply: "确认后我就记下。",
      intent: "todo",
      card: draft("买蜡烛", { date: "2026-12-13" }),
      acts: [{ do: "done", name: "取蛋糕", ids: [CAKE] }],
    });
    expect(said.map((item) => item.text)).toEqual(["已完成：取蛋糕", "确认后我就记下。"]);
    expect(said[1]?.card?.kind).toBe("todo");
  });
});

describe("P-69 说不用盯了", () => {
  it("AC-3: 给模型的清单里有在追踪的；对上一条就停，能撤销", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [cake], watches: [makeWatch({ id: CES, query: "CES 2027 的参展名单", todoId: CAKE })] });
    const said = await boot.say("CES 那条不用盯了", act("stop", "CES", [CES]));
    expect(boot.inputs[0]?.watches).toEqual([{ id: CES, query: "CES 2027 的参展名单", todoId: CAKE, goalId: null }]);
    expect(said[0]?.text).toBe("已停止追踪：CES 2027 的参展名单");
    expect(boot.watches()[0]).toMatchObject({ status: "ended", endReason: "stopped" });
    await boot.undo(undoIdOf(said[0]));
    expect(boot.watches()[0]?.status).toBe("active");
  });

  it("AC-3: 对上几条就问，没对上就说没找到", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { watches: [makeWatch({ id: CES, query: "CES 2027 的参展名单" }), makeWatch({ id: "w_ceswatch0002", query: "CES 2027 的门票" })] });
    const many = await boot.say("CES 不用盯了", act("stop", "CES"));
    expect(many[0]?.text).toContain("不用盯的是哪一条");
    const none = await boot.say("油价不用盯了", act("stop", "油价"));
    expect(none[0]?.text).toBe("没找到「油价」这条追踪，所以没有停。");
    expect(boot.watches().every((watch) => watch.status === "active")).toBe(true);
  });
});

describe("P-69 说删掉", () => {
  const material: Material = {
    id: "m_material0001",
    userId: "me",
    todoId: CAKE,
    goalId: null,
    type: "brief",
    title: "蛋糕店资料",
    content: { type: "brief", recent: [{ text: "有进展", sourceIds: ["s1"], needsDecision: false }], questions: [] },
    sources: [{ id: "s1", url: "https://example.com/a", title: "来源" }],
    updatedAt: "2026-12-12T00:30:00.000Z",
    createdAt: "2026-12-12T00:30:00.000Z",
  };

  async function asked() {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [cake], watches: [makeWatch({ todoId: CAKE })] });
    boot.store.write("materials", materialsFileSchema, { version: 1, items: [material] });
    return { boot, said: await boot.say("把取蛋糕删了", act("delete", "取蛋糕", [CAKE])) };
  }

  it("AC-4: 先出确认卡，写明会停几条追踪、会删哪些资料，没点之前什么都不动", async () => {
    const { boot, said } = await asked();
    expect(said[0]?.card).toMatchObject({ kind: "delete", status: "pending" });
    expect(boot.todos()[0]?.status).toBe("open");
    const page = await boot.page("/chat");
    expect(page).toContain("保持不变");
    expect(page).toContain("1 项追踪会一起停止");
    expect(page).toContain("蛋糕店资料");
    expect(boot.materials()).toHaveLength(1);
  });

  it("AC-4: 点「删除」才删，追踪和资料一起，能撤销", async () => {
    const { boot, said } = await asked();
    await boot.confirm(said[0]?.id ?? "");
    expect(boot.todos()[0]?.status).toBe("deleted");
    expect(boot.watches()[0]?.status).toBe("ended");
    expect(boot.materials()).toEqual([]);
    await boot.undo(undoIdOf(boot.lumi()[0]));
    expect(boot.todos()[0]?.status).toBe("open");
    expect(boot.materials()).toEqual([material]);
    expect(boot.watches()[0]?.status).toBe("active");
  });

  it("AC-4: 点「保持不变」就不删", async () => {
    const { boot, said } = await asked();
    await boot.decline(said[0]?.id ?? "");
    expect(boot.todos()[0]?.status).toBe("open");
    expect(await boot.page("/chat")).not.toContain("已删除");
  });
});

describe("P-69 说做了就必须真的做了", () => {
  it.each([
    ["蛋糕取好了", "好的，已完成。", "还没有标完成"],
    ["CES 那条不用盯了", "好，已停止追踪。", "还没有停"],
    ["记一下周日取蛋糕", "已记下。", "还没有记下来"],
    ["把蛋糕改到周一", "已经帮你改到周一了。", "还没有改"],
    ["把蛋糕删了", "已删除。", "还没有删"],
  ])("AC-5: 「%s」回「%s」却什么都没做，换成老实话", async (text, reply, honest) => {
    const boot = doesBoot();
    const said = await boot.say(text, answer(reply));
    expect(said[0]?.text).toContain(honest);
    expect(said[0]?.text).not.toContain(reply);
  });

  it("AC-5: 有卡片等着确认时，说确认后才算数", async () => {
    const boot = doesBoot();
    const said = await boot.say("周日取蛋糕", { reply: "已记下。", intent: "todo", card: draft("取蛋糕", { date: "2026-12-13" }) });
    expect(said[0]?.text).toBe("确认后才算数。");
  });

  it("AC-5: 改的那条不存在时没有卡，也不说确认后就改", async () => {
    const boot = doesBoot();
    const said = await boot.say("把蛋糕改到周一", {
      reply: "确认后我就改到周一。",
      intent: "edit",
      card: { kind: "edit", target: "todo", id: "t_nothing00001", changes: { date: "2026-12-14" } },
    });
    expect(said[0]).toMatchObject({ card: null, text: "没找到要改的那一条，所以没有改。告诉我是哪一条就行。" });
  });

  it("AC-5: 早就做完的再说一遍、问句、说你自己的事，都不拦", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: [{ ...cake, status: "done", doneAt: "2026-12-12T00:00:00.000Z" }] });
    for (const reply of ["取蛋糕已经完成了。", "需要我标记为已完成吗？", "你已经完成了一半，不错。", "OpenAI 已经更新了模型。"]) {
      expect((await boot.say("蛋糕的事怎么样了", answer(reply)))[0]?.text).toBe(reply);
    }
  });

  it("AC-5: 真的开始追踪了，照说", async () => {
    const boot = doesBoot();
    const said = await boot.say("CES 快到了", answer("我已开始追踪。", {
      autoWatch: { query: "CES 2027 的门票", reason: "你说想去看", todoId: null, goalId: null, category: "work" },
    }));
    expect(said[0]?.text).toBe("我已开始追踪。");
    expect(boot.watches()).toHaveLength(1);
  });
});

describe("P-69 待办很多的时候", () => {
  const many = Array.from({ length: 120 }, (_, index) => makeTodo({
    id: `t_many${String(index + 1).padStart(8, "0")}`,
    title: index === 99 ? "给阳台的薄荷换盆" : `例行事项${String(index + 1)}`,
    date: `2027-0${String(1 + Math.floor(index / 28))}-${String((index % 28) + 1).padStart(2, "0")}`,
    time: null,
    goalId: null,
    order: index,
  }));

  it("AC-10: 120 条里说到第 100 条「做完了」，能标完成", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: many });
    await boot.say("薄荷换盆做完了", act("done", "给薄荷换盆", ["t_many00000100"]));
    const input = boot.inputs[0];
    expect(input?.todos).toHaveLength(50);
    expect(input?.todoTotal).toBe(120);
    expect(input?.todos.some((todo) => todo.id === "t_many00000100")).toBe(true);
    expect(boot.todos().filter((todo) => todo.status === "done").map((todo) => todo.id)).toEqual(["t_many00000100"]);
  });

  it("AC-10: 模型说没对上，由代码在全部里再找一遍", async () => {
    const boot = doesBoot();
    seedStore(boot.store, { todos: many });
    await boot.say("那盆植物的事做完了", act("done", "阳台薄荷换盆"));
    expect(boot.inputs[0]?.todos.some((todo) => todo.id === "t_many00000100")).toBe(false);
    expect(boot.todos().filter((todo) => todo.status === "done").map((todo) => todo.id)).toEqual(["t_many00000100"]);
  });

  it("AC-10: 没被话里提到的，离今天近的先给；追踪也一样挑、一样写总数", async () => {
    const boot = doesBoot();
    const watches = Array.from({ length: 70 }, (_, index) => makeWatch({
      id: `w_many${String(index + 1).padStart(8, "0")}`,
      query: index === 69 ? "CES 2027 的参展名单" : `第${String(index + 1)}件外部的事`,
    }));
    seedStore(boot.store, { todos: many, watches });
    await boot.say("CES 那条不用盯了", act("stop", "CES", ["w_many00000070"]));
    const input = boot.inputs[0];
    expect(input?.todos[0]?.date).toBe("2027-01-01");
    expect(input?.watches).toHaveLength(50);
    expect(input?.watchTotal).toBe(70);
    expect(boot.watches().filter((watch) => watch.status === "ended").map((watch) => watch.id)).toEqual(["w_many00000070"]);
  });
});
