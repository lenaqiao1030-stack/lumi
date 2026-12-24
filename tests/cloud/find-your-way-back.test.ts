import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { accessFromEnv, createSupabaseAccess, type CloudAccess, type InviteState } from "../../src/cloud/access.js";
import type { CloudDb, JoinInviteInput } from "../../src/cloud/db.js";
import { createClosedHandler } from "../../src/cloud/ended.js";
import { CODE, CloudClient, memoryDb, NOW, withCloud } from "../helpers/cloud-harness.js";
import { makeActiveWatch, makeLinkedTodo } from "../helpers/watch-check-harness.js";
import { makeGoal } from "../helpers/chat-harness.js";

/** 一份能到期、能停用的邀请；states 里可以单独让某一位到期 */
function guarded(maxVisitors = 1) {
  const real = memoryDb(maxVisitors);
  const recovery = new Map<string, string>();
  const self = { state: "open" as InviteState, states: new Map<string, InviteState>(), removed: [] as string[] };
  const of = (id: string): InviteState => self.states.get(id) ?? self.state;
  const db: CloudDb = {
    ...real,
    inviteOpen: async (code) => self.state === "open" && real.inviteOpen(code),
    async joinInvite(input: string | JoinInviteInput) {
      if (typeof input === "string") throw new Error("旧接口");
      const id = await real.joinInvite(input);
      if (id !== null) recovery.set(input.recoveryHash, id);
      return id;
    },
    async recoverVisitor(hash, token) {
      const id = recovery.get(hash);
      return id !== undefined && of(id) !== "open" ? null : real.recoverVisitor(hash, token);
    },
    async findVisitor(hash) {
      const found = await real.findVisitor(hash);
      return found !== null && of(found.id) === "open" ? found : null;
    },
    async deleteVisitor(id) {
      self.removed.push(id);
      await real.deleteVisitor(id);
    },
  };
  const known = (id: string | undefined) => (id === undefined || self.removed.includes(id) ? null : { id, state: of(id) });
  const access: CloudAccess = {
    invite: async (code) => (code === CODE ? self.state : null),
    byToken: async (hash) => known((await real.findVisitor(hash))?.id),
    byRecovery: async (hash) => known(recovery.get(hash)),
    remove: (id) => db.deleteVisitor(id),
  };
  return { self, db, access };
}

const codeOn = (html: string): string => /<code id="code"[^>]*>([a-f0-9]{64})<\/code>/.exec(html)?.[1] ?? "";

async function withClosed(access: CloudAccess, run: (port: number) => Promise<void>): Promise<void> {
  const handler = createClosedHandler({ access, demo: async (_req, res) => void res.end("DEMO") });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("P-63 找得到回来的路", () => {
  it("AC-1: 恢复码页写明怎么用；邀请页主按钮不变，旁边能用恢复码继续；换浏览器后内容都在", async () => {
    const { db, access } = guarded();
    await withCloud(async ({ visitor }) => {
      const old = visitor();
      const invite = (await old.get(`/i/${CODE}`)).body;
      expect(invite).toContain('<button class="btn-primary" type="submit">开始使用</button>');
      expect(invite).toContain('<a class="btn-secondary" href="/recover" target="_top">用恢复码继续</a>');
      await old.post(`/i/${CODE}`);
      const page = (await old.get("/recovery-code")).body;
      expect(page).toContain("换手机或浏览器时用得上：在新的那边打开你的邀请链接，点「用恢复码继续」");
      const fresh = visitor();
      expect((await fresh.post("/recover", { code: codeOn(page) })).status).toBe(303);
      expect((await fresh.get("/")).body).toContain("真实试用");
    }, { db, access });
  });

  it("AC-2: 名额用完时先说在别的浏览器里用过了，给恢复入口，再说找发链接的人", async () => {
    const { db, access } = guarded();
    await withCloud(async ({ visitor }) => {
      await visitor().join();
      const other = visitor();
      await other.get(`/i/${CODE}`);
      const full = await other.post(`/i/${CODE}`);
      expect(full.status).toBe(403);
      const at = ["这份邀请已经在别的浏览器里用过了", 'href="/recover" target="_top">用恢复码继续', "请找发给你链接的人再要一份"].map((text) => full.body.indexOf(text));
      expect(at.every((value) => value > 0)).toBe(true);
      expect([...at].sort((left, right) => left - right)).toEqual(at);
    }, { db, access });
  });

  it("AC-3: 跳过恢复码的人在「关于 Lumi」里能再拿一份，旧的失效；别的网站提交不算", async () => {
    const { db, access } = guarded();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const first = codeOn((await client.get("/recovery-code")).body);
      expect((await client.get("/about")).body).toContain('action="/recovery-code"');
      expect((await client.post("/recovery-code", {}, "https://evil.example")).status).toBe(403);
      expect((await client.post("/recovery-code")).headers.get("location")).toBe("/recovery-code");
      const second = codeOn((await client.get("/recovery-code")).body);
      expect(second).toMatch(/^[a-f0-9]{64}$/);
      expect(second).not.toBe(first);
      expect((await visitor().post("/recover", { code: first })).status).toBe(403);
      expect((await visitor().post("/recover", { code: second })).status).toBe(303);
    }, { db, access });
  });

  it("AC-4: 用过的人在到期、停用后看到原因和内容还在，状态码照实；能看演示，重开邀请链接回到说明", async () => {
    for (const [state, status, title] of [["expired", 410, "你的试用到期了"], ["disabled", 403, "你的试用已经停用"]] as const) {
      const { self, db, access } = guarded();
      await withCloud(async ({ visitor }) => {
        const client = visitor();
        await client.join();
        self.state = state;
        for (const page of [await client.get("/"), await client.get("/chat"), await client.post("/chat", { text: "你好" }), await client.get(`/i/${CODE}`)]) {
          expect(page.status).toBe(status);
          for (const text of [title, "你的内容还在，没有删", 'href="/see-demo"', 'href="/my-data/delete"']) expect(page.body).toContain(text);
          expect(page.body).not.toMatch(/会话|访客|配置/);
        }
        expect((await client.get("/see-demo")).headers.get("location")).toBe("/");
        await client.get("/see-demo");
        const again = await client.get(`/i/${CODE}`);
        expect(again.status).toBe(status);
        self.state = "open";
        expect((await client.get("/")).body).toContain("真实试用");
      }, { db, access });
    }
  });

  it("AC-5: 到期和停用后也能删，确实删掉；跨站提交不删；拿着恢复码换了浏览器的人也能删，永远先确认", async () => {
    for (const state of ["expired", "disabled"] as const) {
      const { self, db, access } = guarded();
      await withCloud(async ({ visitor }) => {
        const client = visitor();
        await client.join();
        const code = codeOn((await client.get("/recovery-code")).body);
        self.state = state;
        expect((await client.get("/my-data/delete")).body).toContain("不能恢复");
        expect((await client.post("/my-data/delete", {}, "https://evil.example")).status).toBe(403);

        const other = visitor();
        const ended = await other.post("/recover", { code });
        expect(ended.status).toBe(state === "expired" ? 410 : 403);
        expect(ended.body).toContain("内容还在，没有删");
        expect(ended.body).toContain('action="/recover/delete"');
        const sure = await other.post("/recover/delete", { code });
        expect(sure.body).toContain("删除这个恢复码对应的内容");
        expect((await other.post("/recover/delete", { code, sure: "1" }, "https://evil.example")).status).toBe(403);
        expect(self.removed).toEqual([]);

        const gone = state === "expired" ? await client.post("/my-data/delete") : await other.post("/recover/delete", { code, sure: "1" });
        expect(gone.status).toBe(200);
        expect(gone.body).toContain("已经全部删除");
        expect(gone.body).toContain("看演示");
        expect(self.removed).toHaveLength(1);
        expect((await (state === "expired" ? client : other).get("/")).body).toBe("DEMO");
      }, { db, access });
    }
  });

  it("AC-5: 邀请还能用时，凭恢复码不能在这条路上删数据", async () => {
    const { self, db, access } = guarded();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const code = codeOn((await client.get("/recovery-code")).body);
      for (const who of [visitor(), client]) expect((await who.post("/recover/delete", { code, sure: "1" })).status).toBe(403);
      expect(self.removed).toEqual([]);
    }, { db, access });
  });

  it("AC-12: 浏览器里已经有另一份时，凭恢复码只删恢复码那一份；现在这份和它的 cookie 都不动", async () => {
    for (const mineEnded of [false, true]) {
      const { self, db, access } = guarded(5);
      await withCloud(async ({ visitor }) => {
        const old = visitor();
        await old.join();
        const code = codeOn((await old.get("/recovery-code")).body);
        const oldId = (await db.recentVisitors(""))[0] ?? "";
        const mine = visitor();
        await mine.join();
        for (const id of await db.recentVisitors("")) if (mineEnded || id === oldId) self.states.set(id, "expired");

        const ended = await mine.post("/recover", { code });
        expect(ended.status).toBe(410);
        expect(ended.body).toContain("回到看板");
        expect(ended.body).not.toContain("看演示");
        // 带着恢复码走到删「现在这份」的地址，也不能删错
        expect((await mine.post("/my-data/delete", { code })).status).toBe(400);
        const sure = await mine.post("/recover/delete", { code });
        expect(sure.body).toContain("这个浏览器里现在的那份不受影响");
        expect(self.removed).toEqual([]);
        const gone = await mine.post("/recover/delete", { code, sure: "1" });
        expect(self.removed).toEqual([oldId]);
        expect(gone.headers.getSetCookie()).toEqual([]);
        expect(gone.body).toContain("回到看板");
        expect(gone.body).not.toContain("看演示");
        const board = await mine.get("/");
        expect(board.status).toBe(mineEnded ? 410 : 200);
        expect(board.body).toContain(mineEnded ? "你的试用到期了" : "真实试用");
      }, { db, access });
    }
  });

  it("AC-12: 恢复码就是现在这份时，删完清掉 cookie，给「看演示」", async () => {
    const { self, db, access } = guarded();
    await withCloud(async ({ visitor }) => {
      const mine = visitor();
      await mine.join();
      const code = codeOn((await mine.get("/recovery-code")).body);
      self.state = "expired";
      expect((await mine.post("/recover", { code })).body).toContain("看演示");
      expect((await mine.post("/recover/delete", { code, sure: "1" })).body).toContain("看演示");
      expect((await mine.get("/")).body).toBe("DEMO");
    }, { db, access });
  });

  it("AC-13: 用恢复码换走以后，原来的浏览器写明已经退出；能看演示，能换回来，打开邀请链接照旧能领取", async () => {
    const { db, access } = guarded(2);
    await withCloud(async ({ visitor }) => {
      const old = visitor();
      await old.join();
      const code = codeOn((await old.get("/recovery-code")).body);
      const next = visitor();
      expect((await next.post("/recover", { code })).status).toBe(303);
      for (const page of [await old.get("/"), await old.get("/chat"), await old.post("/chat", { text: "你好" })]) {
        expect(page.status).toBe(403);
        for (const text of ["这个浏览器已经退出", "请去那边继续", '<a class="btn-primary" href="/recover"', 'href="/see-demo"']) expect(page.body).toContain(text);
        expect(page.headers.getSetCookie()).toEqual([]);
      }
      expect((await old.get(`/i/${CODE}`)).body).toContain("开始使用");
      const seen = await old.get("/see-demo");
      expect(seen.headers.getSetCookie().join()).toContain("lumi_see_demo=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600");
      expect((await old.get("/")).body).toBe("DEMO");
      expect((await old.post("/recover", { code })).status).toBe(303);
      expect((await old.get("/")).body).toContain("真实试用");
      expect((await next.get("/")).body).toContain("这个浏览器已经退出");
      expect(await next.join()).toBe(303);
      expect((await visitor().get("/")).body).toBe("DEMO");
    }, { db, access });
  });

  it("AC-14: 浏览器里正有一份能用的，恢复页提醒会换掉；没有或已经到期时不写", async () => {
    const { self, db, access } = guarded();
    const warning = "这个浏览器里现在的那份会换掉，要留着就先去「关于 Lumi」里拿它的恢复码。";
    await withCloud(async ({ visitor }) => {
      const mine = visitor();
      await mine.join();
      expect((await mine.get("/recover")).body).toContain(warning);
      expect((await mine.post("/recover", { code: "短" })).body).toContain(warning);
      expect((await visitor().get("/recover")).body).not.toContain(warning);
      self.state = "expired";
      expect((await mine.get("/recover")).body).not.toContain(warning);
    }, { db, access });
  });

  it("AC-6: 没用过的人打开到期、停用的邀请，说明原因并给演示；不认识的邀请仍是 404", async () => {
    for (const [state, status, title] of [["expired", 410, "这份邀请到期了"], ["disabled", 403, "这份邀请已经停用"]] as const) {
      const { self, db, access } = guarded();
      self.state = state;
      await withCloud(async ({ visitor }) => {
        const page = await visitor().get(`/i/${CODE}`);
        expect(page.status).toBe(status);
        for (const text of [title, "请找发给你链接的人再要一份", 'href="/see-demo"']) expect(page.body).toContain(text);
        expect(page.body).not.toContain("删除我的数据");
        expect((await visitor().get("/i/not-a-real-invite-code")).status).toBe(404);
        expect((await visitor().get("/")).body).toBe("DEMO");
      }, { db, access });
    }
  });

  it("AC-7: 真实版关着时，用过的人、邀请链接和恢复页都说清楚；没用过的人照旧看演示", async () => {
    const { self, db, access } = guarded();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await withClosed(access, async (port) => {
        const mine = client.at(port);
        const page = await mine.get("/");
        expect(page.status).toBe(503);
        for (const text of ["Lumi 暂时关着", "你的内容还在，没有删", 'href="/see-demo"', 'href="/my-data/delete"']) expect(page.body).toContain(text);
        const guest = new CloudClient(port);
        expect((await guest.get("/")).body).toBe("DEMO");
        const invite = await guest.get(`/i/${CODE}`);
        expect(invite.status).toBe(503);
        expect(invite.body).toContain("你的邀请还留着");
        expect((await guest.get("/recover")).status).toBe(503);
        expect((await guest.get("/i/not-a-real-invite-code")).status).toBe(404);
        await mine.get("/see-demo");
        self.state = "expired";
        const late = await mine.get(`/i/${CODE}`);
        expect(late.status).toBe(410);
        expect(late.body).toContain("你的试用到期了");
        expect((await mine.post("/my-data/delete")).body).toContain("已经全部删除");
        expect(self.removed).toHaveLength(1);
      });
    }, { db, access });
  });

  it("AC-7: 数据库没配置时没有这一层；查不到时说暂时打不开，不掉进演示", async () => {
    expect(accessFromEnv({}, () => NOW)).toBeNull();
    const broken = createSupabaseAccess({ url: "https://db.example", secretKey: "sb_secret_for_tests_only", now: () => NOW, fetchImpl: async () => new Response("", { status: 500 }) });
    await withClosed(broken, async (port) => {
      expect((await new CloudClient(port).get(`/i/${CODE}`)).status).toBe(503);
      expect((await new CloudClient(port).get("/")).body).toBe("DEMO");
    });
  });

  it("AC-8: 只读查询分得出能用、到期、停用和撤回，没有就是 null", async () => {
    const rows: unknown[] = [];
    const asked: string[] = [];
    const access = createSupabaseAccess({
      url: "https://db.example/", secretKey: "sb_secret_for_tests_only", now: () => NOW,
      fetchImpl: async (url, init) => {
        asked.push(`${init?.method ?? "GET"} ${String(url)}`);
        return Response.json(rows);
      },
    });
    const past = new Date(NOW.getTime() - 1000).toISOString();
    const next = new Date(NOW.getTime() + 1000).toISOString();
    expect(await access.invite(CODE)).toBeNull();
    for (const [row, state] of [
      [{ disabled: false, expires_at: null, revoked_at: null }, "open"],
      [{ disabled: false, expires_at: next, revoked_at: null }, "open"],
      [{ disabled: false, expires_at: past, revoked_at: null }, "expired"],
      [{ disabled: true, expires_at: past, revoked_at: null }, "disabled"],
      [{ disabled: false, expires_at: null, revoked_at: past }, "disabled"],
    ] as const) {
      rows.splice(0, 1, row);
      expect(await access.invite(CODE)).toBe(state);
    }
    const id = "3f0c5a52-6d0e-4b57-9a3c-1f2e3d4c5b6a";
    rows.splice(0, 1, { id, invites: { disabled: false, expires_at: past } });
    expect(await access.byToken("a")).toEqual({ id, state: "expired" });
    expect(await access.byRecovery("b")).toEqual({ id, state: "expired" });
    expect(asked.every((line) => line.startsWith("GET "))).toBe(true);
  });

  it("AC-10: 搜索全失败时，追踪和事前资料都说这次没查成；真实版的目标页不写晚点再查", async () => {
    let now = new Date(2026, 11, 21, 10, 0);
    const db = memoryDb(5, 5, () => now);
    const goal = makeGoal();
    const todo = { ...makeLinkedTodo(), title: "去开发者大会", date: "2026-12-23" };
    const watch = makeActiveWatch({ id: "w_guest0000000", query: "开发者大会 报名时间", todoId: todo.id, createdAt: new Date(2026, 11, 20, 10).toISOString() });
    const file = (items: unknown[]): string => JSON.stringify({ version: 1, items });
    const failed = (targetId: string, id: string) => ({
      id, userId: goal.userId, kind: "material", status: "failed", progress: { stage: "failed", pagesRead: 0 }, messageId: null, targetId, attempt: 1,
      startedAt: now.toISOString(), endedAt: now.toISOString(), tokens: 0,
    });
    await withCloud(async (fixture) => {
      const client = fixture.visitor();
      await client.join();
      const id = (await db.recentVisitors(""))[0] ?? "";
      await db.saveFiles(id, new Map([
        ["data/watches.json", file([watch, { ...watch, id: "w_guest0000001", source: "with_goal", todoId: null, goalId: goal.id }])],
        ["data/todos.json", file([todo])], ["data/goals.json", file([goal])], ["data/jobs.json", file([failed(goal.id, "j_failed000001")])],
      ]));
      now = new Date(2026, 11, 22, 9, 5);
      await fixture.round.tick();
      await vi.waitFor(async () => {
        const page = (await client.get("/watches")).body;
        expect(page).toContain("今天 09:05 没查成，晚点再查。");
        expect(page).not.toContain("暂时没有新消息");
        expect((await client.get(`/todos/${todo.id}`)).body).toContain("<p>这次没查成，晚点再查。</p>");
        // 真实版不补目标清单，不能说晚点再查
        expect((await client.get(`/goals/${goal.id}`)).body).not.toContain("<p>这次没查成，晚点再查。</p>");
      }, { timeout: 5000, interval: 40 });
    }, { db, now: () => now, search: { search: async () => { throw new Error("搜索 429"); } } });
  });
});

describe("P-66 删数据时说得准", () => {
  it("AC-8: 删的时候出错，说不确定；凭码再删说没有找到；旧标签页再点一次也说可能已经删掉了", async () => {
    const { self, db, access } = guarded(3);
    let broken = false;
    const shaky: CloudDb = { ...db, async deleteVisitor(id) { if (broken) throw new Error("断了"); await db.deleteVisitor(id); } };
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const code = codeOn((await client.get("/recovery-code")).body);
      broken = true;
      const failed = await client.post("/my-data/delete");
      expect(failed.status).toBe(503);
      expect(failed.body).toContain("不确定删掉没有");
      expect(failed.body).not.toContain("没有丢");
      broken = false;
      const old = client.at(Number(new URL(client.origin).port));
      expect((await client.post("/my-data/delete")).status).toBe(303);
      for (const tab of [old, client]) {
        const again = await tab.post("/my-data/delete");
        expect([again.status, again.body.includes("可能已经删掉了"), again.body.includes("别的手机")]).toEqual([404, true, false]);
      }
      const byCode = await visitor().post("/recover/delete", { code, sure: "1" });
      expect([byCode.status, byCode.body.includes("没有找到")]).toEqual([404, true]);
      expect(self.removed).toHaveLength(1);
    }, { db: shaky, access });
  });
});
