import { describe, expect, it } from "vitest";
import { countDays, sameThing, type SignalData, type VisitorDay } from "../../src/pa/signals.js";
import type { Event, Message, Suggestion, Todo } from "../../src/schemas/index.js";

const NOW = new Date(2026, 11, 22, 20, 0, 0);
const DAY = "2026-12-22";
const at = (hour: number, minute = 0, second = 0, day = 22): string => new Date(2026, 11, day, hour, minute, second).toISOString();
const id = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(12, "0")}`;

type Reply = { text?: string; card?: { kind: string; status?: "pending" | "confirmed" | "declined"; data?: unknown } };

/** 编一段对话：一句话、听成了什么、怎么回的 */
function talk() {
  const data = { messages: [] as Message[], events: [] as Event[], suggestions: [] as Suggestion[], todos: [] as Todo[] };
  let count = 0;
  const base = { userId: "me", context: null };
  return {
    data,
    say(when: string, text: string, intent: string | null, replies: Reply[] = [{ text: "好的" }]): string[] {
      const jobId = id("j", ++count);
      data.messages.push({ ...base, id: id("c", ++count), role: "user", text, card: null, jobId, createdAt: when });
      const ids = replies.map((reply) => {
        const messageId = id("c", ++count);
        const card = reply.card === undefined ? null : { status: "pending" as const, data: {}, resultIds: [], ...reply.card };
        data.messages.push({ ...base, id: messageId, role: "lumi", text: reply.text ?? "看看对不对", card, jobId, createdAt: when });
        return messageId;
      });
      if (intent !== null) data.events.push({ id: id("e", ++count), userId: "me", type: "job_done", payload: { job: "chat", jobId, ok: true, result: { output: { intent } } }, dedupeKey: jobId, status: "done", createdAt: when } as unknown as Event);
      return ids;
    },
    confirm(when: string, messageId: string): void {
      const card = data.messages.find((message) => message.id === messageId)?.card;
      if (card != null) card.status = "confirmed";
      data.events.push({ id: id("e", ++count), userId: "me", type: "card_confirm", payload: { messageId, edits: null }, dedupeKey: messageId, status: "done", createdAt: when } as unknown as Event);
    },
    ask(more: Partial<Suggestion>): void {
      data.suggestions.push({
        id: id("s", ++count), userId: "me", kind: "time_change", todoId: id("t", 1), goalId: null, materialId: null, runId: null, headline: "时间改了", proposedDate: null, proposedTime: null,
        status: "shown", queuedFor: null, resolution: null, createdAt: at(9), shownAt: at(9), resolvedAt: null, ...more,
      });
    },
  };
}
const count = (data: SignalData, now = NOW): VisitorDay | undefined => countDays(data, now).find((item) => item.day === DAY);
const todo = (title: string): Reply => ({ card: { kind: "todo", data: { title, date: "2026-12-26", time: null, remind: "none", repeat: null, goalId: null, watchQuery: null } } });

describe("P-75 采纳率", () => {
  it("AC-1: 没改就确认的算采纳；没点的、24 小时后才点的只算给出", () => {
    const t = talk();
    const [first = ""] = t.say(at(9), "周六去看牙", "todo", [todo("看牙")]);
    t.confirm(at(9, 1), first);
    t.say(at(10), "买猫粮", "todo", [todo("买猫粮")]);
    const [late = ""] = t.say(at(8, 0, 0, 21), "交电费", "todo", [todo("交电费")]);
    t.confirm(at(9), late);
    expect(count(t.data)).toMatchObject({ cardsGiven: 2, cardsAccepted: 1 });
    expect(countDays(t.data, NOW)[0]).toMatchObject({ day: "2026-12-21", cardsGiven: 1, cardsAccepted: 0 });
  });

  it("AC-2: 改了口再确认的不算；重新给的那张也不算", () => {
    const t = talk();
    t.say(at(9), "周六去看牙", "todo", [todo("看牙")]);
    const [again = ""] = t.say(at(9, 1), "不是周六，是周日", "todo", [todo("看牙")]);
    t.confirm(at(9, 2), again);
    expect(count(t.data)).toMatchObject({ cardsGiven: 2, cardsAccepted: 0 });
  });

  it("AC-2: 改口只点名了一张，另一张照算；确认以后再改是另一件事", () => {
    const t = talk();
    const [cat = "", tooth = ""] = t.say(at(9), "买猫粮，还有看牙", "todo", [todo("买猫粮"), todo("看牙")]);
    t.say(at(9, 1), "改成周日看牙", "todo", [todo("看牙")]);
    t.confirm(at(9, 2), cat);
    t.confirm(at(9, 2), tooth);
    expect(count(t.data)).toMatchObject({ cardsGiven: 3, cardsAccepted: 1 });
    const later = talk();
    const [done = ""] = later.say(at(9), "周六去看牙", "todo", [todo("看牙")]);
    later.confirm(at(9, 1), done);
    later.say(at(9, 2), "改成周日", "edit", [{ card: { kind: "edit" } }]);
    expect(count(later.data)).toMatchObject({ cardsGiven: 2, cardsAccepted: 1 });
  });

  it("AC-1: 点「全部加入」，里面每张都算；总按钮和已经做完的不算卡片", () => {
    const t = talk();
    const ids = t.say(at(9), "买猫粮，还有看牙", "todo", [todo("买猫粮"), todo("看牙")]);
    const last = t.data.messages.at(-1);
    const all = id("c", 900);
    if (last !== undefined) t.data.messages.push({ ...last, id: all, card: { kind: "todo_all", status: "confirmed", data: { messageIds: ids }, resultIds: [] } });
    for (const message of t.data.messages) if (message.card?.kind === "todo") message.card.status = "confirmed";
    t.confirm(at(9, 1), all);
    t.say(at(10), "看牙那件做完了", "done", [{ card: { kind: "acted", status: "confirmed" } }]);
    expect(count(t.data)).toMatchObject({ cardsGiven: 2, cardsAccepted: 2 });
  });
});

it("P-73: 结束目标的卡算要你点的卡；几张修改卡一次都确认，每张都算采纳", () => {
  const t = talk();
  const [end = ""] = t.say(at(8), "吉他那个不做了", "stop", [{ card: { kind: "goal_end", data: { how: "abandoned", items: [{ id: id("g", 1), title: "学会弹吉他", watches: [], todos: [] }] } } }]);
  t.confirm(at(8, 1), end);
  const change = (n: number): Reply => ({ card: { kind: "edit", data: { target: "todo", id: id("t", n), changes: { date: "2026-12-24" } } } });
  const ids = t.say(at(9), "明天的都往后挪一天", "edit", [change(1), change(2)]);
  const last = t.data.messages.at(-1);
  if (last !== undefined) t.data.messages.push({ ...last, id: id("c", 901), card: { kind: "edit_all", status: "confirmed", data: { messageIds: ids }, resultIds: [] } });
  for (const message of t.data.messages) if (message.card?.kind === "edit") message.card.status = "confirmed";
  t.confirm(at(9, 1), id("c", 901));
  expect(count(t.data)).toMatchObject({ cardsGiven: 3, cardsAccepted: 3 });
});

describe("P-75 重说率", () => {
  const turns = (second: string, gapSec = 40, before: { intent: string | null; replies?: Reply[] } = { intent: "refuse" }, first = "帮我盯着演唱会开票"): VisitorDay | undefined => {
    const t = talk();
    t.say(at(9), first, before.intent, before.replies ?? [{ text: "这个我还不会" }]);
    t.say(at(9, 0, gapSec), second, "watch", [{ card: { kind: "watch", data: { query: "演唱会开票" } } }]);
    return count(t.data);
  };

  it("AC-3: 两分钟内、上一轮没办成、说的是同一件事，算一次", () => {
    expect(turns("演唱会开票了告诉我")).toMatchObject({ turnsClear: 2, turnsRephrased: 1 });
    expect(turns("我说的是那个乐队的")).toMatchObject({ turnsRephrased: 1 });
    expect(turns("演唱会开票了告诉我", 40, { intent: null })).toMatchObject({ turnsClear: 2, turnsRephrased: 1 });
  });

  it("AC-3: 拿不准的都不算", () => {
    expect(turns("演唱会开票了告诉我", 130)).toMatchObject({ turnsRephrased: 0 });
    expect(turns("买猫粮")).toMatchObject({ turnsRephrased: 0 });
    // 一字不差，多半是重发
    expect(turns("帮我盯着演唱会开票。")).toMatchObject({ turnsRephrased: 0 });
    // 上一轮办成了
    expect(turns("演唱会开票了告诉我", 40, { intent: "remember", replies: [{ card: { kind: "memory_saved", status: "confirmed" } }] })).toMatchObject({ turnsRephrased: 0 });
    // Lumi 问了一句，你在回答
    expect(turns("演唱会开票的北京场", 40, { intent: "answer", replies: [{ text: "哪一场？" }] })).toMatchObject({ turnsRephrased: 0 });
    // 「不是很急」不是在说你听错了
    expect(turns("不是很急")).toMatchObject({ turnsRephrased: 0 });
  });

  it.each(["是", "不是", "不是，是取蛋糕那件", "取包裹拿了"])("P-77 AC-3: Lumi 问是不是那一件，答「%s」是在回答，不算重说", (said) => {
    const t = talk();
    t.say(at(9), "包裹拿了", "done", [{ text: "是哪一条？说「第一个」「第二个」就行。\n1. 取包裹\n2. 寄包裹", card: { kind: "which", status: "declined", data: { do: "done", ids: ["t_a", "t_b"] } } }]);
    t.say(at(9, 1), said, "answer");
    expect(count(t.data)).toMatchObject({ cardsGiven: 0, turnsRephrased: 0 });
  });
  it("P-77 AC-7: 做不到但递了待办卡：确认了就算办成，没确认照旧能算重说", () => {
    const run = (tap: boolean): number | undefined => {
      const t = talk();
      const [card = ""] = t.say(at(9), "给牙科打电话约时间", "refuse", [todo("给牙科打电话")]);
      if (tap) t.confirm(at(9, 1), card);
      t.say(at(9, 1, 30), "牙科打电话约时间呀", "refuse");
      return count(t.data)?.turnsRephrased;
    };
    expect([run(true), run(false)]).toEqual([0, 1]);
  });
  it("AC-3: 只有日子一样的两件事不算同一件", () => {
    expect(sameThing("周六下午三点看牙", "周六下午三点买猫粮")).toBe(false);
    expect(sameThing("周六去医院看牙", "周日去医院看牙")).toBe(true);
  });

  it("AC-3: 离上一轮的回答不到两分钟才算重说，正好两分钟不算", () => {
    for (const [minute, second, times] of [[1, 59, 1], [2, 0, 0]] as const) {
      const t = talk();
      t.say(at(9), "周六去医院看牙", "todo", [todo("看牙")]);
      t.say(at(9, minute, second), "不对，周日去医院看牙", "todo", [todo("看牙")]);
      expect(count(t.data)).toMatchObject({ turnsRephrased: times });
    }
  });

  it("AC-3: 闲聊不进分母，问句进", () => {
    const t = talk();
    t.say(at(9), "你好呀", "answer");
    t.say(at(10), "我今天有什么事？", "answer");
    t.say(at(11), "买猫粮", "todo", [todo("买猫粮")]);
    expect(count(t.data)).toMatchObject({ turnsClear: 2, turnsRephrased: 0 });
  });
});

describe("P-75 主动触达", () => {
  it("AC-4: 接受、看了算该问；不用管算不该问；没理的单独留着", () => {
    const t = talk();
    t.ask({ status: "resolved", resolution: "changed", resolvedAt: at(10) });
    t.ask({ kind: "ready", status: "resolved", resolution: "viewed", resolvedAt: at(10) });
    t.ask({ status: "resolved", resolution: "kept", resolvedAt: at(10) });
    t.ask({});
    t.ask({ status: "expired" });
    t.ask({ status: "queued", queuedFor: "2026-12-23", shownAt: null });
    expect(count(t.data)).toMatchObject({ asksTotal: 5, asksWanted: 2, asksUnwanted: 1 });
  });

  it("AC-4: 问了「过期了」以后把那件做完，算该问", () => {
    const t = talk();
    t.ask({ kind: "overdue", status: "expired" });
    t.data.todos.push({ id: id("t", 1), status: "done", doneAt: at(12) } as unknown as Todo);
    expect(count(t.data)).toMatchObject({ asksTotal: 1, asksWanted: 1, asksUnwanted: 0 });
  });
});

it("AC-5: 只出数字和日期；只算最近 7 天", () => {
  const t = talk();
  t.say(at(9), "周六去看牙", "todo", [todo("看牙")]);
  t.say(at(9, 0, 0, 10), "交电费", "todo", [todo("交电费")]);
  const days = countDays(t.data, NOW);
  expect(days.map((item) => item.day)).toEqual([DAY]);
  expect(Object.entries(days[0] ?? {}).filter(([, value]) => typeof value !== "number")).toEqual([["day", DAY]]);
});
