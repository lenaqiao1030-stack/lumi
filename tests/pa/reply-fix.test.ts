import { describe, expect, it } from "vitest";
import { claimsIn, honestReply, type Claim } from "../../src/pa/honest.js";
import { keepCondition, numberRuleOf } from "../../src/pa/number-rule.js";
import { forgetName, plainDates, withoutSettled } from "../../src/pa/reply-fix.js";
import { insertMemory, EMPTY_MEMORY_MD } from "../../src/pa/memory-md.js";
import { readMemoryMd, writeMemoryMd } from "../helpers/memory-md-kit.js";
import { makeGoal, makeTodo, seedStore } from "../helpers/chat-harness.js";
import { doesBoot, draft } from "../helpers/does-harness.js";

const TODAY = "2026-12-12";
const dates = (text: string, known: string[] = []): string => plainDates(text, TODAY, known);

describe("P-73 回复里的日期", () => {
  it.each([
    ["记成待办，下周三 12-16 截止。", "记成待办，下周三 12月16日截止。"],
    ["这张只记 2027-01-01 交房租这一次。", "这张只记 2027年1月1日交房租这一次。"],
    ["按腊月二十八（2027-02-03）记下来。", "按腊月二十八（2027年2月3日）记下来。"],
    ["这次先记在今天 12-12，只记这一次。", "这次先记在今天 12月12日，只记这一次。"],
    ["先只记明天 12-13 这一次。", "先只记明天 12月13日这一次。"],
    ["截止写成 2026-12-20 08:00。", "截止写成 12月20日 08:00。"],
    ["12-16 周三去看牙。", "12月16日 周三去看牙。"],
    ["12-16（周三）去看牙。", "12月16日（周三）去看牙。"],
    ["从周一 12-14 到 12-20 都空着。", "从周一 12月14日到 12月20日都空着。"],
  ])("AC-18: 「%s」", (reply, expected) => {
    expect(dates(reply)).toBe(expected);
  });
  it("AC-18: 看不出是不是日期的，和卡片、看板上的日期对得上才换", () => {
    expect(dates("改到 12-18。", ["2026-12-18"])).toBe("改到 12月18日。");
    expect(dates("改到 12-18。")).toBe("改到 12-18。");
  });
  it.each(["适合 12-16 岁的孩子。", "上午 10-12 点有空。", "大概 3-5 天能到。", "要 10-12 天。", "要 10-12 周。", "电话是 010-12-16。", "电话 12-16。", "订单编号 2026-12-16。", "编号 A-12-16 的那件。", "单号 12-16-88。", "第 12-16 页。", "比分 11-10。", "2026-13-40 不是日子。", "看 example.org/2026-12-16/a。", "「2026-12-16 的票」已经在看板上。"])("AC-18: 不是日期的不动：%s", (reply) => {
    expect(dates(reply, ["2026-12-16", "2026-10-12", "2026-11-10", "2027-03-05"])).toBe(reply);
  });
  it("AC-18: 对话里真的换了", async () => {
    const said = await doesBoot().say("下周三之前交表", { reply: "确认后我就记下，下周三 12-16 截止。", intent: "todo", card: draft("交表", { date: "2026-12-16" }) });
    expect(said[0]?.text).toBe("确认后我就记下，下周三 12月16日截止。");
  });
});

describe("P-73 只去掉说做了的那半句", () => {
  const honest = (reply: string, pendingCard = true): string => honestReply({ reply, said: "每天晚上十点背单词", titles: [], backed: () => false, pendingCard });
  it.each([
    ["记下了，每天晚上十点背单词，确认后我就加入待办。", "每天晚上十点背单词，确认后我就加入待办。"],
    ["已记下。确认后我就加入待办。", "确认后我就加入待办。"],
    ["每天晚上十点背单词，已经记下了。", "每天晚上十点背单词。确认后才算数。"],
    ["已记下。", "确认后才算数。"],
    ["确认后我就记下。", "确认后我就记下。"],
  ])("AC-16: 「%s」", (reply, expected) => {
    expect(honest(reply)).toBe(expected);
  });
  it("AC-16: 问号只管自己那个分句；最后只问对不对的，整句不算", () => {
    const said = "记一下买牛奶";
    const claims = (text: string): Claim[] => claimsIn(text, said, []);
    for (const text of ["已经帮你把牛奶加到待办了，要不要也盯一下价格？", "已经记下了，还有别的要记吗"]) expect(claims(text)).toEqual(["save"]);
    for (const tag of ["对吗", "是吗", "对不对", "是不是", "可以吗"]) expect(claims(`已经记下了，${tag}？`)).toEqual([]);
    for (const text of ["需要我帮你记下吗？", "是已经记下了，还是没有？", "已经记下了？"]) expect(claims(text)).toEqual([]);
  });
  it("AC-16: 没有卡片等着确认时，整句照旧去掉，说清没有记下", () => {
    expect(honest("记下了，到时候提醒你。", false)).toBe("这句还没有记下来。要记成待办的话，再跟我说一遍要做什么、哪天做。");
  });
});

describe("P-73 当场办成的，不说确认后", () => {
  const did = new Set<Claim>(["done"]);
  it.each([
    ["科目二过了，恭喜。确认后我会把这件待办标成完成。约科三要不要单独记一条待办。", "科目二过了，恭喜。约科三要不要单独记一条待办。"],
    ["确认后我会把待办标成完成，并把进展记下来。", "确认后把进展记下来。"],
    ["确认后，我会标成完成。", "确认后我就记下。"],
    ["科目二过了，确认后标成完成。", "科目二过了。"],
    ["恭喜！点一下确认，我就把它标成完成。", "恭喜！"],
    ["确认后标成完成，祝顺利。", "祝顺利。"],
    ["确认后目标标成完成。", "确认后目标标成完成。"],
    ["确认后我就把进展记下。", "确认后我就把进展记下。"],
  ])("AC-17: 「%s」", (reply, expected) => {
    expect(withoutSettled(reply, did, true)).toBe(expected);
  });
  it.each([["再把周末的会挪到下午", "把周末的会挪到下午"], ["然后把会移到周三", "把会移到周三"], ["并把聚餐推到周五", "把聚餐推到周五"], ["再把闹钟调到七点", "把闹钟调到七点"], ["再把地点换成二楼", "把地点换成二楼"]])("P-78 AC-17: 改时间的那半句也留着「确认后」：%s", (rest, left) => {
    expect(withoutSettled(`确认后我就把周报标完成，${rest}。`, did, true)).toBe(`确认后${left}。`);
  });
  it("AC-17: 没有当场办的不动；停掉的也一样", () => {
    expect(withoutSettled("确认后我会标成完成。", new Set(), true)).toBe("确认后我会标成完成。");
    for (const ack of ["好", "行", "嗯", "好的"]) expect(withoutSettled(`${ack}，那条追踪确认后停掉。`, new Set<Claim>(["stop"]), false)).toBe("好的。");
    expect(withoutSettled("好的，祝顺利。确认后我就停掉那条追踪。", new Set<Claim>(["stop"]), false)).toBe("好的，祝顺利。");
  });
  it("AC-17: 那件当场标完成，进展卡旁边不再说「确认后标成完成」", async () => {
    const boot = doesBoot();
    const goal = makeGoal({ id: "g_drivedrive01", title: "拿到驾照" });
    seedStore(boot.store, { goals: [goal], todos: [makeTodo({ id: "t_drivetest001", title: "考科目二", goalId: goal.id })] });
    const said = await boot.say("科目二过了", {
      reply: "科目二过了，恭喜。确认后我会把这件待办标成完成。", intent: "progress",
      card: { kind: "progress", goalId: goal.id, contextAdd: { label: "进度", text: "科目二已通过" }, youDo: [] }, acts: [{ do: "done", name: "考科目二", ids: ["t_drivetest001"] }],
    });
    expect(boot.todos()[0]?.status).toBe("done");
    expect(said.at(-1)).toMatchObject({ text: "科目二过了，恭喜。", card: { kind: "progress", status: "pending" } });
  });
});

describe("P-73 忘掉记忆的回话", () => {
  it.each([["把我喜欢爬山那条忘了吧", "爬山"], ["忘掉我不吃香菜", "不吃香菜"], ["周末不排事别记着了", "周末不排事"], ["忘掉护照的事", "护照"], ["跟咖啡有关的都别记了", "咖啡"], ["把和早起相关的忘掉", "早起"], ["那条忘了吧", null], ["忘掉它", null], ["爬山", null]])("AC-15: 「%s」说的是「%s」", (said, name) => {
    expect(forgetName(said)).toBe(name);
  });
  const forget = (lines: number[]) => ({ reply: "好。", intent: "forget", card: null, forget: { lines, contextIds: [] } });
  const filled = (count: number): string => Array.from({ length: count }, (_, index) => `第${String(index + 1)}种茶好喝`).reduce((text, item) => insertMemory(text, item, new Date(2026, 11, 11)), EMPTY_MEMORY_MD);
  it("AC-14: 忘掉一条、两条：不带「- 」和日期，用全角标点", async () => {
    const boot = doesBoot();
    writeMemoryMd(boot.store, filled(3));
    const line = readMemoryMd(boot.store).split("\n").findIndex((text) => text.startsWith("- ")) + 1;
    expect((await boot.say("忘掉第三种茶", forget([line])))[0]?.text).toBe("已忘掉：第3种茶好喝");
    expect((await boot.say("剩下的也忘掉", forget([line, line + 1])))[0]?.text).toBe("已忘掉 2 条：第2种茶好喝、第1种茶好喝");
  });
  it("AC-15: 没找到时写用户说的名字；记忆多到没全给模型时，才说更早的在哪删", async () => {
    const boot = doesBoot();
    writeMemoryMd(boot.store, filled(3));
    expect((await boot.say("把我喜欢爬山那条忘了吧", forget([])))[0]?.text).toBe("没找到「爬山」这条记忆，所以没有删。");
    expect((await boot.say("那条忘了吧", forget([])))[0]?.text).toBe("没找到这条记忆，所以没有删。");
    writeMemoryMd(boot.store, filled(130));
    expect((await boot.say("把我喜欢爬山那条忘了吧", forget([])))[0]?.text).toBe("没找到「爬山」这条记忆，所以没有删。更早的记忆，在「关于 Lumi」里也能删。");
  });
});

describe("P-73 下调、上调", () => {
  it("AC-19: 认得是跌和涨，不再补词；「调整」「调价」照旧不算", () => {
    expect(numberRuleOf("国内油价，下调")).toMatchObject({ subject: "国内油价", dir: "down" });
    expect(numberRuleOf("国内油价，上调")).toMatchObject({ subject: "国内油价", dir: "up" });
    expect(keepCondition("国内油价，下调", "油价下调了告诉我")).toBe("国内油价，下调");
    expect(keepCondition("国内油价", "油价下调了告诉我")).toBe("国内油价，下跌");
    for (const text of ["国内油价有没有调整", "国内油价调价"]) expect(numberRuleOf(text)).toBeNull();
  });
});
