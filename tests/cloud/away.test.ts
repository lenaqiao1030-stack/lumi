import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import type { CloudDb } from "../../src/cloud/db.js";
import type { Goal, Notice, Suggestion, Todo } from "../../src/schemas/index.js";
import { makeGoal, makeTodo } from "../helpers/chat-harness.js";
import { CloudClient, memoryDb, withCloud, type CloudFixture } from "../helpers/cloud-harness.js";

/** 12 月 22 日是周二 */
const at = (day: number, hour: number, minute = 0): Date => new Date(2026, 11, day, hour, minute);
const OLD = at(20, 9).toISOString();
const once = (id: string, over: Partial<Todo>): Todo =>
  makeTodo({ id: `t_${id.padEnd(12, "0")}`, goalId: null, remind: "same_day_0800", createdAt: OLD, lastTouchedAt: OLD, ...over });
const repeating = (over: Partial<Todo> = {}): Todo =>
  once("water", { title: "起来喝水", kind: "repeat", date: null, time: null, remind: "none", repeat: { everyMinutes: 60, from: "09:00", to: "18:00", days: "everyday" }, ...over });

interface World {
  now: Date;
  db: CloudDb;
  /** 问过几次模型和搜索 */
  spent: number;
  options: NonNullable<Parameters<typeof withCloud>[1]>;
  enter(fixture: CloudFixture): Promise<CloudClient>;
  items<T>(name: string): Promise<T[]>;
}

function world(seed: { todos?: Todo[]; goals?: Goal[]; notices?: Notice[]; suggestions?: Suggestion[] }, now: Date): World {
  const id = async (): Promise<string> => (await self.db.recentVisitors(""))[0] ?? "";
  const model: ModelClient = {
    async complete() {
      self.spent += 1;
      throw new Error("不该问模型");
    },
  };
  const search = {
    async search() {
      self.spent += 1;
      return [];
    },
  };
  const self: World = {
    now,
    spent: 0,
    db: memoryDb(5, 5, () => self.now),
    options: { model, search, now: () => self.now },
    async enter(fixture) {
      const client = fixture.visitor();
      await client.join();
      await self.db.saveFiles(await id(), new Map(Object.entries(seed).map(([name, items]) => [`data/${name}.json`, JSON.stringify({ version: 1, items })])));
      return client;
    },
    async items<T>(name: string): Promise<T[]> {
      const text = (await self.db.loadFiles(await id())).get(`data/${name}.json`);
      return text === undefined ? [] : (JSON.parse(text) as { items: T[] }).items;
    },
  };
  self.options.db = self.db;
  return self;
}

const rows = (html: string): string[] => [...html.matchAll(/<div class="reminder"><span class="muted">提醒<\/span><p>(.*?)<\/p>/g)].map((match) => match[1] ?? "");
const cards = (html: string, kind: string): number => html.split(`data-kind="${kind}"`).length - 1;
const csrfOf = (html: string): string => /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
let turn = 0;
async function tap(client: CloudClient, path: string, fields: Record<string, string> = {}): Promise<void> {
  turn += 1;
  const csrf = csrfOf((await client.get("/")).body);
  expect((await client.post(path, { csrf, nonce: `away${String(turn).padStart(8, "0")}`, ret: "/", ...fields })).status).toBe(303);
}
const closeFirst = async (client: CloudClient): Promise<void> => {
  const path = /action="(\/notices\/n_[a-z0-9]{12}\/dismiss)"/.exec((await client.get("/")).body)?.[1] ?? "";
  await tap(client, path);
};

describe("P-71 错过的提醒", () => {
  it("AC-1: 08:00 没开着页面，09:30 打开照样看到，写明原来的时间；关掉、收起再开、重启都不再出现", async () => {
    const own = world({ todos: [once("dinner", { title: "和朋友吃饭", date: "2026-12-22", time: "19:00" })] }, at(22, 9, 30));
    let client: CloudClient | undefined;
    await withCloud(async (fixture) => {
      client = await own.enter(fixture);
      expect(rows((await client.get("/")).body)).toEqual(["08:00 提醒过：19:00 和朋友吃饭"]);
      own.now = at(22, 10);
      await fixture.handler.sweep();
      expect(rows((await client.get("/")).body)).toHaveLength(1);
      await closeFirst(client);
      own.now = at(22, 11);
      await fixture.handler.sweep();
      expect(rows((await client.get("/")).body)).toEqual([]);
    }, own.options);
    await withCloud(async ({ port }) => {
      expect(rows((await client?.at(port).get("/"))?.body ?? "")).toEqual([]);
    }, own.options);
    expect(await own.items<Notice>("notices")).toHaveLength(1);
    expect(own.spent).toBe(0);
  });

  it("AC-2: 完成、删除、改了日期、已经过去的不出现；刚建的、刚改的，更早的时间不算错过", async () => {
    const own = world({
      todos: [
        once("done", { title: "做完的", date: "2026-12-22", time: "19:00", status: "done", doneAt: OLD }),
        once("deleted", { title: "删掉的", date: "2026-12-22", time: "19:00", status: "deleted", deletedAt: OLD }),
        once("moved", { title: "改到周五的", date: "2026-12-25", time: "19:00" }),
        once("past", { title: "上午就过去的", date: "2026-12-22", time: "09:00" }),
        once("yesterday", { title: "昨天的", date: "2026-12-21", time: "19:00" }),
        once("fresh", { title: "十点才建的", date: "2026-12-22", time: "20:00", createdAt: at(22, 10).toISOString(), lastTouchedAt: at(22, 10).toISOString() }),
        once("quiet", { title: "不提醒的", date: "2026-12-22", time: "20:00", remind: "none" }),
        once("live", { title: "只有日期的", date: "2026-12-22", time: null }),
      ],
    }, at(22, 10, 30));
    await withCloud(async (fixture) => {
      const client = await own.enter(fixture);
      expect(rows((await client.get("/")).body)).toEqual(["08:00 提醒过：今天 只有日期的"]);
    }, own.options);
  });

  it("AC-3: 重复待办只出今天最近的一次；做满了、关掉了不再出", async () => {
    const own = world({ todos: [repeating()] }, at(22, 14, 20));
    await withCloud(async (fixture) => {
      const client = await own.enter(fixture);
      expect(rows((await client.get("/")).body)).toEqual(["14:00 提醒过：起来喝水"]);
      expect(await own.items<Notice>("notices")).toHaveLength(1);
      await closeFirst(client);
      own.now = at(22, 14, 50);
      await fixture.handler.sweep();
      expect(rows((await client.get("/")).body)).toEqual([]);
      own.now = at(22, 16, 10);
      await fixture.handler.sweep();
      expect(rows((await client.get("/")).body)).toEqual(["16:00 提醒过：起来喝水"]);
      own.now = at(23, 8, 30);
      await fixture.handler.sweep();
      expect(rows((await client.get("/")).body)).toEqual([]);
    }, own.options);
    const full = world({ todos: [repeating({ repeatLog: { date: "2026-12-22", count: 9 } })] }, at(22, 14, 20));
    await withCloud(async (fixture) => {
      expect(rows((await (await full.enter(fixture)).get("/")).body)).toEqual([]);
    }, full.options);
  });

  it("AC-4: 昨晚没关的提醒，过了零点还在，写法跟着变；做完或事情过去就没有了", async () => {
    const own = world({ todos: [once("train", { title: "赶火车", date: "2026-12-23", time: "10:00", remind: "prev_day_2000" })] }, at(22, 21));
    await withCloud(async (fixture) => {
      const client = await own.enter(fixture);
      expect(rows((await client.get("/")).body)).toEqual(["20:00 提醒过：明天 10:00 赶火车"]);
      own.now = at(23, 7);
      expect(rows((await client.get("/")).body)).toEqual(["12月22日 周二 20:00 提醒过：10:00 赶火车"]);
      own.now = at(23, 10);
      expect(rows((await client.get("/")).body)).toEqual([]);
      own.now = at(23, 7);
      await tap(client, "/todos/t_train0000000/done");
      expect(rows((await client.get("/")).body)).toEqual([]);
    }, own.options);
  });
});

describe("P-71 要你拿主意的", () => {
  it("AC-5: 过期不等 09:00，也不管那时在不在线；一件只问一次", async () => {
    const own = world({ todos: [once("form", { title: "交报名表", date: "2026-12-21", time: "15:00", remind: "none" })] }, at(22, 14));
    await withCloud(async (fixture) => {
      const client = await own.enter(fixture);
      expect(cards((await client.get("/")).body, "overdue")).toBe(0);
      own.now = at(22, 15, 30);
      await fixture.handler.sweep();
      expect(cards((await client.get("/")).body, "overdue")).toBe(1);
      own.now = at(23, 9, 30);
      await fixture.handler.sweep();
      expect(cards((await client.get("/")).body, "overdue")).toBe(1);
    }, own.options);
    expect(await own.items<Suggestion>("suggestions")).toHaveLength(1);
  });

  it("AC-6: 好久没动的，09:00 没开着页面也会问；点了保留就不再问", async () => {
    const own = world({ todos: [once("shelf", { title: "整理书架", date: null, time: null, remind: "none", createdAt: at(1, 9).toISOString(), lastTouchedAt: at(1, 9).toISOString() })] }, at(22, 14));
    await withCloud(async (fixture) => {
      const client = await own.enter(fixture);
      expect((await client.get("/")).body).toContain("建议清理 · 21 天没动");
      const [card] = await own.items<Suggestion>("suggestions");
      await tap(client, `/suggestions/${card?.id ?? ""}/retain`);
      own.now = at(24, 14);
      await fixture.handler.sweep();
      expect((await client.get("/")).body).not.toContain("建议清理");
    }, own.options);
    expect(await own.items<Suggestion>("suggestions")).toHaveLength(1);
  });

  it("AC-7: 目标到期当天起问一次：三个按钮，改日期选好下个月同一天；改了以后不再问，新期限到了再问", async () => {
    const goal = makeGoal({ title: "读完十本书", deadline: "2026-12-22" });
    const own = world({ goals: [goal] }, at(21, 14));
    await withCloud(async (fixture) => {
      const client = await own.enter(fixture);
      expect(cards((await client.get("/")).body, "goal")).toBe(0);
      own.now = at(22, 14);
      await fixture.handler.sweep();
      const board = (await client.get("/")).body;
      const card = /<article class="suggestion"[^>]*data-kind="goal"[\s\S]*?<\/article>/.exec(board)?.[0] ?? "";
      expect(card).toContain("待确认 · 读完十本书");
      expect(card).toContain("今天到期。达成了吗？还要继续就改个日期。");
      expect([...card.matchAll(/class="btn-(primary|secondary)"[^>]*>([^<]+)</g)].map((match) => [match[2], match[1]])).toEqual([["改日期", "primary"], ["标记达成", "secondary"], ["结束目标", "secondary"]]);
      expect((await client.get(`/?dialog=date:${goal.id}&d=2027-01-22`)).body).toContain('type="date" value="2027-01-22"');
      expect((await client.get(`/?dialog=end:${goal.id}`)).body).toContain("会移到「已结束的目标」");
      await tap(client, `/goals/${goal.id}/date`, { date: "2027-01-22" });
      expect(cards((await client.get("/")).body, "goal")).toBe(0);
      own.now = new Date(2027, 0, 25, 10);
      await fixture.handler.sweep();
      expect(cards((await client.get("/")).body, "goal")).toBe(1);
      await tap(client, `/goals/${goal.id}/achieve`);
      expect(cards((await client.get("/")).body, "goal")).toBe(0);
    }, own.options);
    expect((await own.items<Suggestion>("suggestions")).map((item) => [item.status, item.resolution])).toEqual([["resolved", "changed"], ["resolved", "achieved"]]);
    expect(own.spent).toBe(0);
  });
});

describe("P-71 几处同时在", () => {
  it("AC-8: 两个实例同时打开同一份，提醒和要问的事各只有一份；一边关掉，另一边也没有了", async () => {
    const own = world({
      todos: [once("dinner", { title: "和朋友吃饭", date: "2026-12-22", time: "19:00" }), once("form", { title: "交报名表", date: "2026-12-20", time: null, remind: "none" }), repeating()],
    }, at(22, 9, 30));
    await withCloud(async (first) => {
      await withCloud(async (second) => {
        const left = await own.enter(first);
        const right = left.at(second.port);
        await Promise.all([left.get("/"), right.get("/")]);
        for (const client of [left, right]) {
          const board = (await client.get("/")).body;
          expect(rows(board)).toEqual(["09:00 提醒过：起来喝水", "08:00 提醒过：19:00 和朋友吃饭"]);
          expect(cards(board, "overdue")).toBe(1);
        }
        await closeFirst(left);
        await closeFirst(left);
        own.now = at(22, 9, 55);
        await second.handler.sweep();
        expect(rows((await right.get("/")).body)).toEqual([]);
      }, own.options);
    }, own.options);
    expect(await own.items<Notice>("notices")).toHaveLength(2);
    expect(await own.items<Suggestion>("suggestions")).toHaveLength(1);
  });

  it("AC-9: 每天替大家看的那一轮，不为提醒和要问的事打开任何人的数据，也不花钱", async () => {
    const own = world({ todos: [once("dinner", { title: "和朋友吃饭", date: "2026-12-22", time: "19:00" }), once("form", { title: "交报名表", date: "2026-12-20", time: null, remind: "none" })] }, at(21, 8));
    await withCloud(async (fixture) => {
      const client = await own.enter(fixture);
      own.now = at(22, 9, 5);
      await fixture.round.tick();
      expect(await own.items<Notice>("notices")).toEqual([]);
      expect(rows((await client.get("/")).body)).toHaveLength(1);
      expect(own.spent).toBe(0);
    }, own.options);
  });
});
