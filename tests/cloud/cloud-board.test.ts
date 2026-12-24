import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { markCallNotSent } from "../../src/billing/call-boundary.js";
import type { CloudDb, JoinInviteInput } from "../../src/cloud/db.js";
import { runSchema, suggestionSchema, suggestionsFileSchema, todosFileSchema, type Suggestion, type Todo } from "../../src/schemas/index.js";
import { GOAL_A, makeGoal, makeTodo } from "../helpers/chat-harness.js";
import { CloudClient, CODE, memoryDb, NOW, withCloud, type CloudFixture } from "../helpers/cloud-harness.js";

const TALK = "t_talk00000001";
const REVIEW = "t_review000001";
const LATE = "t_late00000001";
const CARD = "s_talk00000001";
const RUN = "r_talk00000001";
const NONCE = "abcdef012345";

const never: ModelClient = {
  async complete() {
    throw new Error("看板上的动作不该问模型");
  },
};

const unsent: ModelClient = {
  async complete() {
    throw markCallNotSent(new Error("没有连上"));
  },
};

interface Space {
  db: CloudDb;
  id: () => string;
  todo: (id: string) => Promise<Todo | undefined>;
  cards: () => Promise<Suggestion[]>;
}

/** 一位已经用过一阵子的访客：一条变了时间、一条撞上它、一条昨天就该做完 */
async function space(messages = 5): Promise<Space> {
  const real = memoryDb(5, messages);
  let id = "";
  const db: CloudDb = {
    ...real,
    async joinInvite(input: JoinInviteInput | string) {
      const joined = typeof input === "string" ? null : await real.joinInvite(input);
      if (joined === null) return null;
      id = joined;
      const at = "2026-12-21T00:00:00.000Z";
      await real.saveFiles(id, new Map([
        ["data/todos.json", {
          version: 1,
          items: [
            makeTodo({ id: TALK, title: "看线上分享", date: "2026-12-23", time: null, goalId: null, order: 1 }),
            makeTodo({ id: REVIEW, title: "记忆方案评审", date: "2026-12-24", time: "14:00", goalId: GOAL_A, order: 2 }),
            makeTodo({ id: LATE, title: "整理用户访谈", date: "2026-12-20", time: null, goalId: null, order: 3 }),
          ],
        }],
        ["data/goals.json", { version: 1, items: [makeGoal({ id: GOAL_A })] }],
        ["data/runs.json", {
          version: 1,
          items: [runSchema.parse({
            id: RUN, userId: "me", watchId: "w_talk00000001", scheduledFor: at, status: "ok", outcome: "relevant",
            timeChange: { date: "2026-12-24", time: "14:00" }, body: "改到周四 14:00，会后有回放",
            sources: [{ id: "s1", url: "https://example.com/a", title: "活动页" }], retryOf: null, jobId: null, createdAt: at,
          })],
        }],
        ["data/suggestions.json", {
          version: 1,
          items: [suggestionSchema.parse({
            id: CARD, userId: "me", kind: "time_change", todoId: TALK, goalId: null, materialId: null, runId: RUN, headline: "线上分享改到周四 14:00",
            proposedDate: "2026-12-24", proposedTime: "14:00", status: "shown", queuedFor: null, resolution: null, createdAt: at, shownAt: at, resolvedAt: null,
          })],
        }],
      ].map(([path, value]) => [path as string, JSON.stringify(value, null, 2)])));
      return joined;
    },
  };
  const read = async (path: string): Promise<unknown> => JSON.parse((await db.loadFiles(id)).get(path) ?? "{}");
  return {
    db,
    id: () => id,
    todo: async (todoId) => todosFileSchema.parse(await read("data/todos.json")).items.find((item) => item.id === todoId),
    cards: async () => suggestionsFileSchema.parse(await read("data/suggestions.json")).items,
  };
}

async function enter(fixture: CloudFixture): Promise<CloudClient> {
  const client = fixture.visitor();
  expect(await client.join()).toBe(303);
  return client;
}

const csrfOf = (html: string): string => /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
const undoIn = (headers: Headers): string => /undo=(u_[a-z0-9]{12})/.exec(headers.get("location") ?? "")?.[1] ?? "";
let turn = 0;
async function tap(client: CloudClient, path: string, extra: Record<string, string> = {}): Promise<{ status: number; headers: Headers; body: string }> {
  turn += 1;
  return client.post(path, { csrf: csrfOf((await client.get("/")).body), nonce: `tap${String(turn).padStart(9, "0")}`, ret: "/", ...extra });
}

describe("P-49 真实版接上新版看板", () => {
  it("AC-1: 改日期、保持不变、改看回放、完成、删除、撤销都能从真实入口办成，并且回答之前已经存好", async () => {
    const own = await space();
    await withCloud(async (fixture) => {
      const client = await enter(fixture);
      const board = (await client.get("/")).body;
      expect(board).toContain('data-kind="clash"');
      expect(board).toContain('data-kind="overdue"');
      const undo = async (headers: Headers): Promise<void> => {
        expect((await client.get(headers.get("location") ?? "")).body).toContain('class="toast"');
        expect((await tap(client, `/undo/${undoIn(headers)}`)).status).toBe(303);
      };

      const replay = await tap(client, `/suggestions/${CARD}/replay`);
      expect(replay.status).toBe(303);
      expect(await own.todo(TALK)).toMatchObject({ title: "看线上分享（回放）", date: "2026-12-24", time: null });
      await undo(replay.headers);
      const keep = await tap(client, `/suggestions/${CARD}/keep`);
      expect((await own.cards()).find((item) => item.id === CARD)).toMatchObject({ status: "resolved", resolution: "kept" });
      await undo(keep.headers);
      const date = await tap(client, `/todos/${TALK}/date`, { date: "2026-12-25", time: "09:30" });
      expect(await own.todo(TALK)).toMatchObject({ date: "2026-12-25", time: "09:30" });
      await undo(date.headers);
      expect(await own.todo(TALK)).toMatchObject({ title: "看线上分享", date: "2026-12-23", time: null });
      const done = await tap(client, `/todos/${LATE}/done`);
      expect((await own.todo(LATE))?.status).toBe("done");
      await undo(done.headers);
      expect((await own.todo(LATE))?.status).toBe("open");
      const gone = await tap(client, `/todos/${LATE}/delete`);
      expect((await own.todo(LATE))?.status).toBe("deleted");
      await undo(gone.headers);
      expect((await own.todo(LATE))?.status).toBe("open");
    }, { db: own.db, model: never });
  });

  it("AC-2: 看板上的动作要从本站提交，并带对口令", async () => {
    const own = await space();
    await withCloud(async (fixture) => {
      const client = await enter(fixture);
      const csrf = csrfOf((await client.get("/")).body);
      const fields = { csrf, nonce: NONCE, ret: "/" };
      expect((await client.post(`/todos/${LATE}/done`, fields, "https://evil.example")).status).toBe(403);
      expect((await client.post(`/todos/${LATE}/done`, { ...fields, csrf: "0".repeat(32) })).status).toBe(403);
      expect((await own.todo(LATE))?.status).toBe("open");
    }, { db: own.db });
  });

  it("AC-3: 看板上的动作不扣句数和额度；句数或额度用完后照样能用", async () => {
    const own = await space(1);
    await withCloud(async (fixture) => {
      const client = await enter(fixture);
      expect((await tap(client, `/todos/${LATE}/done`)).status).toBe(303);
      expect((await client.get("/")).body).toContain("还能说 1 句");
      expect((await client.say("帮我给 HR 发封邮件")).status).toBe(303);
      await client.waitChat(/这个我做不到/);
      expect((await client.say("再说一句")).body).toContain("句数用完了");
      expect((await tap(client, `/todos/${TALK}/date`, { date: "2026-12-26", time: "" })).status).toBe(303);
      await own.db.addUsage("2026-12-22", 1_000_000);
      expect((await tap(client, `/suggestions/${CARD}/keep`)).status).toBe(303);
      expect((await tap(client, `/todos/${REVIEW}/delete`)).status).toBe(303);
      expect((await own.todo(REVIEW))?.status).toBe("deleted");
    }, { db: own.db });
  });

  it("AC-4: 回答「怎么样了？」是说一句话，扣一句；点跳过不扣", async () => {
    const own = await space();
    await withCloud(async (fixture) => {
      const client = await enter(fixture);
      const done = await tap(client, `/todos/${REVIEW}/done`);
      const asked = (await client.get(done.headers.get("location") ?? "")).body;
      expect(asked).toContain("怎么样了");
      expect((await client.get("/")).body).toContain("还能说 5 句");
      const ctx = /name="ctx" value="([^"]+)"/.exec(asked)?.[1] ?? "";
      const said = await client.post("/chat", { csrf: csrfOf(asked), nonce: NONCE, text: "挺顺利的", ctx });
      expect(said.status).toBe(303);
      await client.waitChat(/还能说 4 句/);
    }, { db: own.db });
  });

  it("AC-5: 没有交给模型的话不算一句：太长、口令不对、上一句还没答完、调用没发出去", async () => {
    const own = await space(1);
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let calls = 0;
    const slow: ModelClient = {
      async complete() {
        calls += 1;
        await gate;
        return { text: "知道了", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    await withCloud(async (fixture) => {
      const client = await enter(fixture);
      const page = await client.get("/chat");
      const csrf = csrfOf(page.body);
      expect((await client.post("/chat", { csrf, nonce: "aaaaaaaaaaa1", text: "长".repeat(501) })).status).toBe(400);
      expect((await client.post("/chat", { csrf: "0".repeat(32), nonce: "aaaaaaaaaaa2", text: "你好" })).status).toBe(403);
      expect((await client.get("/")).body).toContain("还能说 1 句");
      const first = { csrf, nonce: "aaaaaaaaaaa3", text: "你好" };
      expect((await client.post("/chat", first)).status).toBe(303);
      // 同一句再交一次（面板退回整页提交时会这样）：不多占，也不会把正在问的那句还掉
      expect((await client.post("/chat", first)).status).toBe(303);
      expect((await client.post("/chat", { ...first, nonce: "aaaaaaaaaaa4" })).status).toBe(429);
      expect(calls).toBe(1);
      open();
      await client.waitChat(/还能说 0 句/);
    }, { db: own.db, model: slow });
  });

  it("AC-6: 一次调用也没发出去时，这一句会还回来，同一个编号还能再交", async () => {
    const own = await space(1);
    await withCloud(async (fixture) => {
      const client = await enter(fixture);
      const nonce = "bbbbbbbbbbb1";
      const key = `chat:${nonce}`;
      expect(await own.db.reserveMessage(own.id(), key, NOW.toISOString())).toBe(0);
      await own.db.releaseMessage(own.id(), key);
      const said = await client.post("/chat", { csrf: csrfOf((await client.get("/chat")).body), nonce, text: "你好" });
      expect(said.status).toBe(303);
      await client.waitChat(/卡住了/);
      expect((await client.get("/")).body).toContain("还能说 1 句");
      expect(await own.db.reserveMessage(own.id(), "chat:bbbbbbbbbbb2", NOW.toISOString())).toBe(0);
    }, { db: own.db, model: unsent });
  });

  it("AC-7: 到期没做的，收起后重新打开或服务重启都会补上，只问一次", async () => {
    const own = await space();
    let clock = NOW;
    const now = (): Date => clock;
    let client: CloudClient | undefined;
    const late = async (): Promise<Suggestion[]> => (await own.cards()).filter((item) => item.kind === "overdue");
    await withCloud(async (fixture) => {
      client = await enter(fixture);
      // 9 点已经过了才第一次打开：不用等到明天
      expect((await client.get("/")).body).toContain("整理用户访谈");
      for (let count = 0; count < 2; count += 1) {
        clock = new Date(clock.getTime() + 30 * 60_000);
        await fixture.handler.sweep();
        expect((await client.get("/")).status).toBe(200);
      }
      expect(await late()).toHaveLength(1);
    }, { db: own.db, now, model: never });
    clock = new Date(NOW.getTime() + 24 * 3_600_000);
    await withCloud(async ({ port }) => {
      expect((await client?.at(port).get("/"))?.body).toContain('data-kind="overdue"');
    }, { db: own.db, now, model: never });
    expect((await late()).filter((item) => item.todoId === LATE)).toHaveLength(1);
  });

  it("AC-8: 会话收起或服务重启后点撤销，说清楚撤不了，数据不动", async () => {
    const own = await space();
    let clock = NOW;
    let client: CloudClient | undefined;
    let id = "";
    let csrf = "";
    await withCloud(async (fixture) => {
      client = await enter(fixture);
      csrf = csrfOf((await client.get("/")).body);
      id = undoIn((await tap(client, `/todos/${LATE}/delete`)).headers);
      clock = new Date(clock.getTime() + 30 * 60_000);
      await fixture.handler.sweep();
      const late = await client.post(`/undo/${id}`, { csrf, nonce: NONCE, ret: "/" });
      expect([late.status, late.headers.get("location")]).toEqual([303, "/?undone=late"]);
      expect((await client.get("/?undone=late")).body).toContain("已经过了撤销的时间");
    }, { db: own.db, now: () => clock });
    await withCloud(async ({ port }) => {
      const next = client?.at(port);
      expect((await next?.post(`/undo/${id}`, { csrf, nonce: NONCE, ret: "/" }))?.headers.get("location")).toBe("/?undone=late");
      // 重启前打开的页面，按钮照样能点
      expect((await next?.post(`/todos/${REVIEW}/done`, { csrf, nonce: "ccccccccccc1", ret: "/" }))?.status).toBe(303);
    }, { db: own.db, now: () => clock });
    expect((await own.todo(LATE))?.status).toBe("deleted");
    expect((await own.todo(REVIEW))?.status).toBe("done");
  });

  it("AC-9: 两个服务同时改同一份数据：后改的在最新数据上重做，两边都不丢", async () => {
    const own = await space();
    await withCloud(async (one) => {
      await withCloud(async (two) => {
        const a = await enter(one);
        const b = a.at(two.port);
        await a.get("/");
        await b.get("/");
        expect((await tap(a, `/todos/${LATE}/done`)).status).toBe(303);
        expect((await tap(b, `/todos/${TALK}/date`, { date: "2026-12-26", time: "" })).status).toBe(303);
        expect((await own.todo(LATE))?.status).toBe("done");
        expect((await own.todo(TALK))?.date).toBe("2026-12-26");
        expect((await b.get("/")).body).toContain("已保存");
        // 说话前先拿最新的数据，不会问完了才发现存不上
        expect((await a.say("帮我给 HR 发封邮件")).status).toBe(303);
        await a.waitChat(/这个我做不到/);
        await one.handler.close();
        expect((await b.say("帮我给 HR 发封邮件")).status).toBe(303);
        await b.waitChat(/还能说 3 句/);
      }, { db: own.db });
    }, { db: own.db });
  });

  it("AC-10: 一直有别处在改、怎么都存不上时，说清楚没有存上", async () => {
    const own = await space();
    const real = own.db.saveVersionedFiles.bind(own.db);
    let busy = false;
    own.db.saveVersionedFiles = async (id, files) => {
      const todos = files.get("data/todos.json");
      const stored = (await own.db.loadFiles(id)).get("data/todos.json");
      // 每次存之前，别处都抢先存了一版
      if (busy && todos !== undefined && stored !== undefined) await real(id, new Map([["data/todos.json", { ...todos, content: stored }]]));
      return real(id, files);
    };
    await withCloud(async (fixture) => {
      const client = await enter(fixture);
      const csrf = csrfOf((await client.get("/")).body);
      busy = true;
      const lost = await client.post(`/todos/${TALK}/date`, { csrf, nonce: NONCE, ret: "/", date: "2026-12-26", time: "" });
      expect(lost.status).toBe(409);
      expect(lost.body).toContain("这一步没有存上");
      busy = false;
      expect((await client.get("/")).status).toBe(200);
    }, { db: own.db });
  });

  it("AC-11: 状态条平时只有三件事；说不了话时才说，并且不出现后台用语", async () => {
    const own = await space();
    await withCloud(async (fixture) => {
      const client = await enter(fixture);
      const bar = (html: string): string => /<div class="lumi-cloud-bar"[^>]*><span>([^<]*)<\/span>/.exec(html)?.[1] ?? "";
      expect(bar((await client.get("/")).body)).toBe("真实试用 · 还能说 5 句 · 已保存");
      await own.db.addUsage("2026-12-22", 1_000_000);
      const page = (await client.get("/")).body;
      expect(bar(page)).toBe("真实试用 · 这次试用聊到这里了 · 已保存");
      const blocked = await client.say("你好");
      expect(blocked.status).toBe(429);
      for (const text of [bar(page), blocked.body]) expect(text).not.toMatch(/模型|额度|全站|后台/);
    }, { db: own.db, recheckMs: 0 }); // 别处把全站的量用完了：线上最多晚 15 秒看到
  });

  it("AC-12: 邀请页先说能做什么，再说会存什么；恢复码能一键复制，并写明丢了会怎样", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      const invite = (await client.get(`/i/${CODE}`)).body;
      expect(invite.indexOf("说出你想做成的事")).toBeLessThan(invite.indexOf("会存下什么"));
      expect(invite).toContain("约 95 秒");
      for (const match of invite.matchAll(/<button[^>]*>([^<]*)<\/button>/g)) expect(match[1]).not.toMatch(/\d/);
      await client.post(`/i/${CODE}`);
      const code = (await client.get("/recovery-code")).body;
      expect(code).toContain(">复制恢复码</button>");
      expect(code).toContain("没存或者丢了，就在这个浏览器的「关于 Lumi」里拿一份新的");
      const nonce = /script-src 'nonce-([^']+)'/.exec(code)?.[1] ?? "";
      expect(nonce).not.toBe("");
      expect(code).toContain(`<script nonce="${nonce}">`);
      expect(invite).not.toContain("script-src");
    });
  });
});

describe("P-43 真实试用页面", () => {
  it("AC-9: 写明剩余句数、保留多久、怎么恢复和删除；快进和预设能力不出现", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      expect((await client.get(`/i/${CODE}`)).body).toContain("30 天没有打开就自动删除");
      await client.post(`/i/${CODE}`);
      expect((await client.get("/recovery-code")).body).toContain("先保存恢复码");
      const board = (await client.get("/")).body;
      expect(board).toContain("还能说 5 句");
      expect(board).toContain('href="/my-data/delete"');
      // 窄屏时状态条是正文后面的最后一行，不浮在看板上
      expect(board.indexOf('<div class="lumi-cloud-bar"')).toBeGreaterThan(board.indexOf("</main>"));
      expect(board).toMatch(/@media \(max-width:54rem\)\{[^@]*\.lumi-cloud-bar\{position:static/);
      expect(board).not.toContain("快进");
      expect((await client.get("/demo")).headers.get("location")).toBe("/");
    });
  });

  it("P-49 AC-13: 什么都还没有时先说怎么开始；记下第一件事以后换回平常的看板", async () => {
    const own = await space();
    await withCloud(async (fixture) => {
      const fresh = await enter(fixture);
      expect((await fresh.get("/")).body).not.toContain("从一句话开始");
    }, { db: own.db });
    await withCloud(async (fixture) => {
      const board = (await (await enter(fixture)).get("/")).body;
      expect(board).toContain("从一句话开始");
      expect(board).toContain("data-talk");
      expect(board).not.toMatch(/求职|面试|换一份/);
      expect(board).not.toContain("做好的你都看过了");
    });
  });
});
