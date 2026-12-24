import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { onceADay } from "../../src/pa/repeat.js";
import type { Notice, Todo } from "../../src/schemas/index.js";
import { makeTodo } from "../helpers/chat-harness.js";
import { CloudClient, memoryDb, withCloud, type CloudFixture } from "../helpers/cloud-harness.js";
import { act } from "../helpers/does-harness.js";

/** 12 月 22 日是周二 */
const at = (day: number, hour: number, minute = 0): Date => new Date(2026, 11, day, hour, minute);
const OLD = at(20, 9).toISOString();
const CAKE = "t_cakecake0001";
const WORDS = "t_wordsword001";
const cake = makeTodo({ id: CAKE, title: "取蛋糕", goalId: null, date: "2026-12-22", time: "10:00", remind: "at_time", createdAt: OLD, lastTouchedAt: OLD });
const words = (time: string | null): Todo =>
  makeTodo({ id: WORDS, title: "背单词", goalId: null, kind: "repeat", date: null, time: null, remind: "none", repeat: onceADay([1, 2, 3, 4, 5, 6, 7], time), createdAt: OLD, lastTouchedAt: OLD });
const rows = (html: string): string[] => [...html.matchAll(/<div class="reminder"><span class="muted">提醒<\/span><p>(.*?)<\/p>/g)].map((match) => match[1] ?? "");

interface Stage {
  fixture: CloudFixture;
  client: CloudClient;
  go(date: Date): Promise<void>;
  reminders(): Promise<string[]>;
  tap(action: RegExp): Promise<void>;
  notices(): Promise<Notice[]>;
}

/** 到点时人不在，之后才打开。模型的回答是写好的那一句 */
async function away(todos: Todo[], now: Date, reply: unknown, run: (stage: Stage) => Promise<void>): Promise<void> {
  let current = now;
  const db = memoryDb(5, 5, () => current);
  const model: ModelClient = {
    async complete() {
      return { text: JSON.stringify(reply), toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: "end" };
    },
  };
  const visitorId = async (): Promise<string> => (await db.recentVisitors(""))[0] ?? "";
  await withCloud(async (fixture) => {
    const client = fixture.visitor();
    await client.join();
    await db.saveFiles(await visitorId(), new Map([["data/todos.json", JSON.stringify({ version: 1, items: todos })]]));
    await run({
      fixture,
      client,
      async go(date) {
        current = date;
        await fixture.handler.sweep();
      },
      reminders: async () => rows((await client.get("/")).body),
      async tap(action) {
        const pages = [(await client.get("/")).body, (await client.get("/chat")).body];
        const page = pages.find((html) => action.test(html)) ?? "";
        const form = page.slice(page.search(action));
        const field = (name: string): string => new RegExp(`name="${name}" value="([^"]*)"`).exec(form)?.[1] ?? "";
        const path = /action="([^"]+)"/.exec(form)?.[1] ?? "";
        expect((await client.post(path, { csrf: field("csrf"), nonce: field("nonce"), ret: "/" })).status).toBe(303);
      },
      async notices() {
        const text = (await db.loadFiles(await visitorId())).get("data/notices.json");
        return text === undefined ? [] : (JSON.parse(text) as { items: Notice[] }).items;
      },
    });
  }, { db, model, now: () => current });
}

const UNDO = /action="\/undo\//;
const CLOSE = /action="\/notices\/n_[a-z0-9]{12}\/dismiss"/;

describe("P-69 和 P-71 合在一起", () => {
  it("AC-11: 准时提醒的事，到点时人不在，回来看得到「10:00 提醒过」", async () => {
    await away([cake], at(22, 10, 40), null, async ({ reminders, go }) => {
      expect(await reminders()).toEqual(["10:00 提醒过：10:00 取蛋糕"]);
      await go(at(23, 8));
      expect(await reminders()).toEqual([]);
    });
  });

  it("AC-11: 每天一次的事，对话里说做完了，旧的提醒不再出现，第二天到点照常", async () => {
    await away([words("08:00")], at(22, 9), act("done", "背单词", [WORDS]), async ({ client, reminders, go }) => {
      expect(await reminders()).toEqual(["08:00 提醒过：背单词"]);
      await client.say("单词背完了");
      await client.waitChat(/已完成这次：背单词/);
      expect(await reminders()).toEqual([]);
      await go(at(22, 20));
      expect(await reminders()).toEqual([]);
      await go(at(23, 9));
      expect(await reminders()).toEqual(["08:00 提醒过：背单词"]);
    });
  });

  it("AC-11: 不填时间的每天，什么时候打开都不出提醒", async () => {
    await away([words(null)], at(22, 9), null, async ({ reminders, go, notices }) => {
      for (const date of [at(22, 9), at(22, 23, 59), at(23, 0, 5), at(23, 12)]) {
        await go(date);
        expect(await reminders()).toEqual([]);
      }
      expect(await notices()).toEqual([]);
    });
  });

  it("AC-11: 说取好了再撤销，错过的提醒还是原来那一条，不多出一条", async () => {
    await away([cake], at(22, 10, 40), act("done", "取蛋糕", [CAKE]), async ({ client, reminders, go, tap, notices }) => {
      expect(await reminders()).toHaveLength(1);
      await client.say("蛋糕取好了");
      await client.waitChat(/已完成：取蛋糕/);
      expect(await reminders()).toEqual([]);
      await tap(UNDO);
      await go(at(22, 11));
      expect(await reminders()).toEqual(["10:00 提醒过：10:00 取蛋糕"]);
      expect(await notices()).toHaveLength(1);
    });
  });

  it("AC-11: 关掉过的提醒，说取好了再撤销，不会又冒出来", async () => {
    await away([cake], at(22, 10, 40), act("done", "取蛋糕", [CAKE]), async ({ client, reminders, go, tap }) => {
      await tap(CLOSE);
      await client.say("蛋糕取好了");
      await client.waitChat(/已完成：取蛋糕/);
      await tap(UNDO);
      await go(at(22, 11));
      expect(await reminders()).toEqual([]);
      expect((await client.get("/")).body).toContain("取蛋糕");
    });
  });

  it("AC-6: 真实版的「关于 Lumi」写明页面关着时到点的，打开就能看到", async () => {
    await away([], at(22, 9), null, async ({ client }) => {
      const page = (await client.get("/about")).body;
      expect(page).toContain("不会推送到手机；页面关着时到点的，打开就能看到");
      expect(page).not.toContain("到点的不补");
    });
  });
});
