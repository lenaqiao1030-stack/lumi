import { describe, expect, it } from "vitest";
import { fitWatches, onceNote, sameWatch, withoutDaily, withoutMemory } from "../../src/pa/chat-fix.js";
import { nameSaid, namesAnother, pickFrom, rivalsOf, saysAll, saysNo, saysNotDone, saysYes, type ActKind } from "../../src/pa/said.js";
import type { ChatOutput, DraftTodo } from "../../src/schemas/chat.js";

describe("P-77 用户那句话说的是不是这一件", () => {
  it.each<[string, ActKind, string, string]>([
    ["机票降价不用盯了", "stop", "CES 2027 的参展名单", "机票降价"],
    ["机票降价，不用盯了", "stop", "CES 2027 的参展名单", "机票降价"],
    ["护照办好了", "done", "取蛋糕", "护照"],
    ["搬家公司那条不要了，删了吧", "delete", "给绿萝浇水", "搬家公司"],
    ["洗衣机修好了", "done", "写周报", "洗衣机"],
    ["快递拿了", "done", "取包裹", "快递"],
    ["那本书看完了", "done", "读《长夏》", "那本书"],
    ["羽毛球课不用提醒我盯着了", "stop", "95 号汽油价格", "羽毛球课"],
  ])("AC-3: 「%s」说出了名字、一个字都对不上：不动，写出用户说的名字", (said, kind, title, name) => {
    expect(namesAnother(said, kind, [title])).toBe(true);
    expect(nameSaid(said, kind, title, [])).toBe(name);
  });

  it.each<[string, ActKind, string]>([
    ["CES 那条不用盯了", "stop", "CES 2027 的参展名单"],
    ["鱼喂过了", "done", "喂鱼"], ["牙看完了", "done", "看牙"], ["今天的单词背完了", "done", "背单词"], ["那盆植物的事做完了", "done", "给薄荷换盆"],
    ["第二个", "done", "取蛋糕"], ["那条不用盯了", "stop", "取蛋糕"], ["它不用盯了", "stop", "取蛋糕"], ["弄好了", "done", "取蛋糕"], ["买好了", "done", "生日蜡烛"],
    ["那个太贵了，不用盯了", "stop", "取蛋糕"], ["那条太久没动静了，别盯了", "stop", "CES 2027 的参展名单"], ["那个没意思了不用盯了", "stop", "取蛋糕"],
    ["上午十点那个取消吧", "delete", "取蛋糕"], ["周五那件删了", "delete", "取蛋糕"], ["好了，做完了", "done", "取蛋糕"], ["我不去了，那条删掉", "delete", "取蛋糕"],
  ])("AC-3: 不拦过头：「%s」", (said, kind, title) => {
    expect(namesAnother(said, kind, [title])).toBe(false);
  });

  it("AC-3: 用挂着的待办或目标来叫它，也算对得上", () => {
    expect(namesAnother("演出那个不用盯了", "stop", ["青禾剧场开票时间"])).toBe(true);
    expect(namesAnother("演出那个不用盯了", "stop", ["青禾剧场开票时间", "看演出"])).toBe(false);
  });

  it.each([
    ["蛋糕还没取，晚点再说", "取蛋糕"], ["周报晚点再写，先放着", "写周报"], ["牛奶没买到", "买牛奶"], ["先不寄快递", "寄快递"], ["电费交了没", "交电费"],
    ["牛奶买了，快递还没寄", "寄快递"], ["那个还没弄", "取蛋糕"], ["碗快洗好了", "洗碗"], ["灯泡回头再换", "换灯泡"],
  ])("AC-3: 「%s」是还没做完", (said, title) => {
    expect(saysNotDone(said, title)).toBe(true);
  });

  it.each([
    ["蛋糕取好了", "取蛋糕"], ["牛奶买了，快递还没寄", "买牛奶"], ["没想到蛋糕这么快就取好了", "取蛋糕"], ["没看完的那本书看完了", "看书"], ["快递寄了", "寄快递"],
    ["蛋糕早上还没取，刚才取了", "取蛋糕"], ["牛奶买了没喝", "买牛奶"], ["周报没问题，写完了", "写周报"], ["弄好了，别的还没动", "取蛋糕"], ["晚点到的快递取了", "取快递"],
  ])("AC-3: 不拦过头：「%s」是做完了", (said, title) => {
    expect(saysNotDone(said, title)).toBe(false);
  });

  it.each([
    ["蛋糕弄好了", "取蛋糕", ["烤蛋糕", "买牛奶"], [0]], ["CES 不用盯了", "CES 2027 的门票", ["CES 2027 的参展名单"], [0]], ["会开完了", "开周会", ["开项目会"], [0]],
    ["蛋糕取好了", "取蛋糕", ["烤蛋糕"], []], ["烤的那个", "烤蛋糕", ["取蛋糕"], []], ["科目二过了", "考科目二", ["考科目三"], []], ["鱼喂过了", "喂鱼", ["买鱼缸"], []],
    ["蛋糕取好了", "取蛋糕", ["取蛋糕模具"], []], ["今天的单词背完了", "背单词", ["整理单词本"], []], ["牛奶和快递弄完了", "买牛奶", ["寄快递", "买灯泡"], []],
    ["蛋糕取好了，烤蛋糕的模具还没洗", "取蛋糕", ["烤蛋糕"], []],
  ])("AC-3: 「%s」对「%s」：别的几件里一样对得上的", (said, title, others, expected) => {
    expect(rivalsOf(said, title, others)).toEqual(expected);
  });

  it("AC-3: 「都」「这两件」说的是几件，「成都」不是", () => {
    expect(["演唱会的都不用盯了", "这两件弄好了", "全部删掉"].map(saysAll)).toEqual([true, true, true]);
    expect(["去成都的机票不用盯了", "蛋糕弄好了", "第二件弄好了"].map(saysAll)).toEqual([false, false, false]);
  });

  it("AC-3: 「是」「不是」只认单纯的回答", () => {
    expect(["是", "对", "嗯", "就是它", "没错", "对对，是的。", "嗯嗯", "是那个"].filter((said) => !saysYes(said))).toEqual([]);
    expect(["不是", "都不是", "不对", "不是它", "不"].filter((said) => !saysNo(said))).toEqual([]);
    for (const said of ["对了", "是吗", "好像是", "不是，是寄出去的那个", "不用了", "明天取蛋糕", "是取蛋糕"]) expect([said, saysYes(said), saysNo(said)]).toEqual([said, false, false]);
  });

  it.each<[string, number, number[] | null]>([
    ["第二个", 2, [1]], ["第 2 条。", 3, [1]], ["2", 2, [1]], ["后面那个", 2, [1]], ["最后一个吧", 4, [3]], ["是前面那条", 2, [0]], ["第一个弄好了", 2, [0]], ["把第二个删了", 2, [1]],
    ["都弄好了", 2, [0, 1]], ["两个都是", 2, [0, 1]], ["第三个", 2, null], ["第二个还没", 2, null], ["烤的那个", 2, null], ["算了", 2, null], ["都不是", 2, null], ["第二天再说", 2, null],
  ])("AC-3: 问过以后答「%s」（列了 %i 件）", (said, count, expected) => {
    expect(pickFrom(said, count)).toEqual(expected);
  });
});

describe("P-77 代码直接改对的几处", () => {
  const todo = (title: string, more: Partial<DraftTodo> = {}): DraftTodo => ({ kind: "todo", title, date: null, time: null, remind: null, goalId: null, watchQuery: null, ...more });
  const auto = { query: "青禾剧场《长夏》演出时间", reason: "时间会变", todoId: "t_a", goalId: null, category: "other" as const };
  const watch: ChatOutput = { reply: "好的。确认后我帮你盯着。", intent: "watch", card: { kind: "watch", query: "青禾剧场《长夏》的演出时间", until: null }, autoWatch: auto };

  it("AC-4: 追踪卡和自动追踪一样：挂得到待办就留自动的，去掉卡和「确认后」；挂不到或不让自动加，留卡", () => {
    expect(fitWatches(watch, () => true)).toMatchObject({ intent: "answer", card: null, autoWatch: auto, reply: "好的。" });
    expect(fitWatches(watch, () => false)).toMatchObject({ intent: "watch", card: { kind: "watch" }, autoWatch: null });
  });
  it("AC-4: 待办卡里已经写了要盯的，不再自动加；两件待办盯同一个，只留前一件的", () => {
    const query = "青禾剧场《长夏》演出时间";
    const both: ChatOutput = { reply: "确认后我就记下。", intent: "todo", card: todo("看话剧", { watchQuery: query }), more: [todo("约朋友", { watchQuery: query })], autoWatch: auto };
    expect(fitWatches(both, () => true)).toMatchObject({ card: { watchQuery: query }, more: [{ watchQuery: null }], autoWatch: null });
  });
  it("AC-4: 盯的不是一回事，两条都留", () => {
    expect(sameWatch("CES 2027 的参展名单", "CES 2027 的门票")).toBe(false);
    expect(sameWatch("青禾美术馆开放时间", "青禾美术馆门票价格")).toBe(false);
    const other = { ...watch, autoWatch: { ...auto, query: "星河乐队巡演日期" } };
    expect(fitWatches(other, () => true)).toEqual(other);
  });

  const once = (reply: string, said: string, when: string | null) => onceNote({ title: "", when }, said, reply, []);
  it.each([
    ["从明天到这周日每天晚上九点提醒我吃药", "确认后我会记下：从明天到周日，每天晚上九点提醒你吃药。", "确认后我就记下。现在还不能按起止日期重复，只先记明天这一次。"],
    ["接下来五天每天早上量血压", "好的。", "好的。现在还不能按起止日期重复，只先记明天这一次。"],
    ["每天晚上浇花，到月底为止", "确认后我就记下。", "确认后我就记下。现在还不能按起止日期重复，只先记明天这一次。"],
  ])("AC-5: 「%s」：说清只记这一次，去掉每天都会提醒的话", (said, reply, expected) => {
    expect(`${withoutDaily(reply)}${once(reply, said, "明天") ?? ""}`).toBe(expected);
  });
  it("AC-5: 没有起止的每天、模型已经说清的，不补", () => {
    expect(once("确认后我就记下。", "每天晚上十点背单词", null)).toBeNull();
    expect(once("确认后我就记下。", "从明天到周日出差", "明天")).toBeNull();
    expect(once("起止日期还不会，只记这一次。", "从明天到周日每天吃药", "明天")).toBeNull();
  });

  it("AC-6: 已经记进记忆的习惯，不再当成一件待办；别的照留", () => {
    const meal = todo("约小林吃饭", { date: "2026-12-17" });
    expect(withoutMemory([meal, todo("我不吃香菜")], "用户不吃香菜")).toEqual([meal]);
    expect(withoutMemory([meal, todo("买香菜")], "用户不吃香菜")).toHaveLength(2);
    // P-73：只有这一张也去掉；明说要提醒的照留
    expect(withoutMemory([todo("我不吃香菜")], "不吃香菜")).toEqual([]);
    expect(withoutMemory([todo("我不吃香菜")], "不吃香菜", "提醒我不吃香菜")).toHaveLength(1);
  });
});
