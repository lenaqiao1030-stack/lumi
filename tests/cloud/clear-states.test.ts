import { describe, expect, it, vi } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { BudgetError } from "../../src/cloud/budget.js";
import type { CloudDb, UsageStatus } from "../../src/cloud/db.js";
import { createDemoModel } from "../../src/demo/model.js";
import { createDemoFetch } from "../../src/demo/web.js";
import type { Goal, Job, Run, Todo, Watch } from "../../src/schemas/index.js";
import { CloudClient, memoryDb, withCloud, type CloudFixture } from "../helpers/cloud-harness.js";
import { makeGoal } from "../helpers/chat-harness.js";
import { makeActiveWatch, makeLinkedTodo } from "../helpers/watch-check-harness.js";

const FIRST_DAY = new Date(2026, 11, 21, 10, 0);
const DAY_2 = new Date(2026, 11, 22, 9, 5);
const DAY_3 = new Date(2026, 11, 23, 9, 5);
const TRIAL = "试用额度用完了，这条先停在这里。";
const TODAY = "今天的额度用完了，明天接着查。";
const LIVE = '<meta name="lumi-refresh" content="4">';

const watch = makeActiveWatch({ id: "w_guest0000000", query: "开发者大会 报名时间", createdAt: new Date(2026, 11, 20, 10).toISOString() });

interface World {
  now: Date;
  id: string;
  left: Partial<UsageStatus>;
  asked: number;
  fail: Error | null;
  gate: Promise<void> | null;
  db: CloudDb;
  items<T>(name: string): Promise<T[]>;
  rounds(): Record<string, unknown>[];
  guest(fixture: CloudFixture): Promise<CloudClient>;
}

/** 一位昨天来过、带着这些数据的访客 */
function world(seed: { watches?: Watch[]; todos?: Todo[]; goals?: Goal[] }) {
  const lines: string[] = [];
  const self: World = {
    now: FIRST_DAY, id: "", left: {}, asked: 0, fail: null, gate: null,
    db: memoryDb(5, 5, () => self.now),
    async items<T>(name: string): Promise<T[]> {
      const text = (await self.db.loadFiles(self.id)).get(`data/${name}.json`);
      return text === undefined ? [] : (JSON.parse(text) as { items: T[] }).items;
    },
    rounds: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.event === "daily_round"),
    async guest(fixture: CloudFixture): Promise<CloudClient> {
      const client = fixture.visitor();
      await client.join();
      self.id = (await self.db.recentVisitors(""))[0] ?? "";
      const file = (items: unknown[] = []): string => JSON.stringify({ version: 1, items });
      await self.db.saveFiles(self.id, new Map([["data/watches.json", file(seed.watches)], ["data/todos.json", file(seed.todos)], ["data/goals.json", file(seed.goals)]]));
      return client;
    },
  };
  const demo = createDemoModel({ today: () => "2026-12-22" });
  const model: ModelClient = {
    async complete(request) {
      self.asked += 1;
      if (self.fail !== null) throw self.fail;
      return demo.complete(request);
    },
  };
  const page = createDemoFetch();
  const options: NonNullable<Parameters<typeof withCloud>[1]> = {
    db: self.db, model, now: () => self.now, log: (line) => lines.push(line), quota: (found) => ({ ...found, ...self.left }),
    fetchImpl: async (...args) => {
      await self.gate;
      return page(...args);
    },
  };
  return { self, options };
}

async function pageWith(client: CloudClient, path: string, text: string): Promise<string> {
  let body = "";
  await vi.waitFor(async () => {
    body = (await client.get(path)).body;
    expect(body).toContain(text);
  }, 5_000);
  return body;
}

describe("P-58 正在查", () => {
  it("AC-2: 正在查和排着队的都写「正在查…」，查完变成结果，页面也不再定时看", async () => {
    const goal = makeGoal();
    const todo: Todo = { ...makeLinkedTodo(), title: "去开发者大会", date: "2027-01-20" };
    const second = { ...watch, id: "w_guest0000001", query: "开发者大会 演讲名单", goalId: goal.id };
    const third = { ...watch, id: "w_guest0000002", query: "开发者大会 场地", todoId: todo.id };
    const { self, options } = world({ watches: [watch, second, third], goals: [goal], todos: [todo] });
    await withCloud(async (fixture) => {
      let open = (): void => {};
      self.gate = new Promise<void>((resolve) => { open = resolve; });
      const client = await self.guest(fixture);
      self.now = DAY_2;
      await client.get("/");
      const page = await pageWith(client, "/watches", "正在查…");
      expect(page.match(/<p>正在查…/g)).toHaveLength(3);
      expect(page).not.toContain("还没查过");
      expect(page).toContain(LIVE);
      const about = (await client.get(`/goals/${goal.id}`)).body;
      expect(about).toContain("正在追踪 · 1 项 · 正在查…");
      expect(about).toContain(LIVE);
      const detail = (await client.get(`/todos/${todo.id}`)).body;
      expect(detail).toContain("<p>正在查…</p>");
      expect(detail).toContain(LIVE);
      const board = (await client.get("/")).body;
      expect(board).toMatch(/我在盯 3 件。正在查…<\/p>/);
      expect(board).toContain(LIVE);
      open();
      await vi.waitFor(async () => {
        for (const path of ["/", "/watches", `/goals/${goal.id}`, `/todos/${todo.id}`]) {
          const body = (await client.get(path)).body;
          expect(body).not.toContain("正在查…");
          expect(body).not.toContain("lumi-refresh");
        }
      }, 5_000);
      expect((await client.get("/watches")).body.match(/今天 09:05 查过：/g)).toHaveLength(3);
    }, options);
  });
});

describe("P-58 额度用完", () => {
  it.each([
    ["总额度", { costRemainingMicros: 499_999 }, TRIAL],
    ["今天的", { state: "visitor" as const, tomorrow: true }, TODAY],
  ])("AC-3: 开始前%s不够：一次也不问，不留失败记录，当天不再试", async (_name, left, text) => {
    const { self, options } = world({ watches: [watch] });
    await withCloud(async (fixture) => {
      const client = await self.guest(fixture);
      self.now = DAY_2;
      self.left = left;
      await fixture.round.tick();
      expect(self.rounds()).toMatchObject([{ watches: 0, failed: 0, model_calls: 0, searches: 0, finished: true }]);
      const page = await pageWith(client, "/watches", text);
      expect(page).not.toMatch(/没查成|还没查过|lumi-refresh/);
      self.now = new Date(2026, 11, 22, 11, 30);
      await fixture.round.tick();
      await client.get("/");
      expect([self.asked, (await self.items<Run>("runs")).length, (await self.items<Job>("jobs")).map((job) => job.status)]).toEqual([0, 0, ["done"]]);
    }, options);
  });

  it("AC-3: 查到一半被拦下，不算失败、不重试；额度加上去后，打开页面就接着查，第二天照常（P-66 改）", async () => {
    const { self, options } = world({ watches: [watch] });
    await withCloud(async (fixture) => {
      const client = await self.guest(fixture);
      self.now = DAY_2;
      self.fail = new BudgetError("cost");
      await fixture.round.tick();
      self.left = { costRemainingMicros: 400_000 };
      expect(self.rounds()).toMatchObject([{ watches: 0, failed: 0, finished: true }]);
      expect([self.asked, await self.items<Run>("runs")]).toEqual([1, []]);
      expect(await pageWith(client, "/watches", TRIAL)).not.toContain("没查成");

      self.fail = null;
      self.left = { costRemainingMicros: 3_000_000 };
      self.now = new Date(2026, 11, 22, 20, 0);
      await client.get("/");
      await pageWith(client, "/watches", "今天 20:00 查过：");
      const asked = self.asked;
      await client.get("/");
      expect([asked > 1, self.asked, (await self.items<Run>("runs")).length]).toEqual([true, asked, 1]);
      self.now = DAY_3;
      await fixture.round.tick();
      const page = await pageWith(client, "/watches", "今天 09:05 查过：");
      expect(page).not.toContain(TRIAL);
      expect(await self.items("stops")).toEqual([]);
    }, options);
  });

  it("AC-3: 事前备资料和目标研究也先看额度，用同样的话说明", async () => {
    const goal = makeGoal();
    const todo: Todo = { ...makeLinkedTodo(), title: "去开发者大会", date: "2026-12-23" };
    const { self, options } = world({
      goals: [goal], todos: [todo],
      watches: [{ ...watch, todoId: todo.id }, { ...watch, id: "w_guest0000001", source: "with_goal", goalId: goal.id }],
    });
    await withCloud(async (fixture) => {
      const client = await self.guest(fixture);
      self.now = DAY_2;
      self.left = { costRemainingMicros: 0 };
      await fixture.round.tick();
      expect(self.rounds()).toMatchObject([{ failed: 0, finished: true }]);
      expect(await pageWith(client, `/todos/${todo.id}`, TRIAL)).not.toMatch(/没查成|还没查过/);
      expect(await pageWith(client, `/goals/${goal.id}`, TRIAL)).not.toMatch(/没查成|还没查过/);
      const jobs = await self.items<Job>("jobs");
      expect(jobs.some((job) => job.kind === "material" && job.targetId === todo.id)).toBe(true);
      expect(jobs.every((job) => job.status === "done")).toBe(true);
      expect(self.asked).toBe(0);
    }, options);
  });

  it("AC-3: 在对话里加追踪，额度不够时步骤里也写这句话", async () => {
    const { self, options } = world({});
    await withCloud(async (fixture) => {
      const client = await self.guest(fixture);
      self.left = { state: "visitor", tomorrow: true };
      await client.say("帮我盯着 AI 开发者大会 报名时间");
      const chat = await client.waitChat(/\/cards\/c_[a-z0-9]{12}\/confirm/);
      const action = /action="(\/cards\/c_[a-z0-9]{12}\/confirm)"/.exec(chat)?.[1] ?? "";
      const form = Object.fromEntries([...chat.slice(chat.indexOf(action)).matchAll(/name="(csrf|nonce)" value="([^"]*)"/g)].slice(0, 2).map((hit) => [hit[1], hit[2] ?? ""]));
      expect((await client.post(action, form)).status).toBe(303);
      expect(await pageWith(client, "/chat", TODAY)).not.toContain("没查成");
    }, options);
  });
});
