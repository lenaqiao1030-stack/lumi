import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CloudDb } from "../../src/cloud/db.js";
import { CloudClient, CODE, formOf, memoryDb, pendingCard, withCloud } from "../helpers/cloud-harness.js";

const INTERVIEW = "12月29日上午 10 点去 OpenAI 面试";

async function addInterview(client: CloudClient): Promise<void> {
  expect((await client.say(INTERVIEW)).status).toBe(303);
  const page = await client.waitChat(/\/cards\/c_[a-z0-9]{12}\/confirm/);
  const card = pendingCard(page);
  expect((await client.post(card, formOf(page, card))).status).toBe(303);
  await client.waitChat(/看了 \d+ 个网页/);
}

describe("P-37 真实版：邀请与多用户", () => {
  it("AC-1: 没有邀请的人看到演示站", async () => {
    await withCloud(async ({ visitor }) => {
      expect((await visitor().get("/")).body).toBe("DEMO");
      expect((await visitor().get("/chat")).body).toBe("DEMO");
    });
  });

  it("AC-2: 打开邀请链接只看到说明，点「开始使用」才占名额", async () => {
    await withCloud(async ({ visitor }) => {
      const first = visitor();
      for (let count = 0; count < 3; count += 1) {
        const page = await first.get(`/i/${CODE}`);
        expect(page.status).toBe(200);
        expect(page.body).toContain("开始使用");
        expect(page.body).toContain("30 天没有打开就自动删除");
        expect(page.headers.getSetCookie()[0]).toMatch(/^lumi_claim=[a-f0-9]{64};/);
        // no-referrer 会让浏览器提交时发 Origin: null，「开始使用」就点不动
        expect(page.body).toContain('<meta name="referrer" content="same-origin">');
      }
      const joined = await first.post(`/i/${CODE}`);
      expect(joined.status).toBe(303);
      expect(joined.headers.getSetCookie()[0]).toMatch(/^lumi_visitor=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
      const board = await first.get("/");
      expect(board.body).toContain("看板");
      expect(board.body).toContain("还能说 5 句");
      expect((await first.get(`/i/${CODE}`)).headers.get("location")).toBe("/");
      const recovery = await first.get("/recovery-code");
      expect(recovery.status).toBe(200);
      expect(recovery.body).toContain("它只显示这一次");
      expect((await first.get("/recovery-code")).status).toBe(404);
    }, { db: memoryDb(1) });
  });

  it("AC-3: 邀请码不存在返回 404，名额满了返回 403，跨站提交返回 403", async () => {
    await withCloud(async ({ visitor }) => {
      expect((await visitor().get("/i/not-a-real-invite-code")).status).toBe(404);
      expect((await visitor().post(`/i/${CODE}`, {}, "https://evil.example")).status).toBe(403);
      expect(await visitor().join()).toBe(303);
      expect(await visitor().join()).toBe(403);
    }, { db: memoryDb(1) });
  });

  it("AC-4: 两位访客的数据互相看不到", async () => {
    await withCloud(async ({ visitor }) => {
      const a = visitor();
      const b = visitor();
      await a.join();
      await b.join();
      await addInterview(a);
      const mine = await a.get("/");
      expect(mine.body).toContain("OpenAI 面试");
      const id = /href="\/todos\/(t_[a-z0-9]{12})"/.exec(mine.body)?.[1] ?? "";
      expect(id).not.toBe("");
      expect((await b.get("/")).body).not.toContain("OpenAI");
      expect((await b.get("/chat")).body).not.toContain("OpenAI");
      expect((await b.get(`/todos/${id}`)).status).toBe(404);
    });
  });

  it("P-47 AC-18: 邀请真实入口把对话、追踪研究和成稿送入各自任务路由", async () => {
    const tasks: string[] = [];
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await addInterview(client);
    }, { onModelTask: (task) => tasks.push(task) });
    expect(tasks).toContain("complex_reasoning");
    expect(tasks).toContain("research");
    expect(tasks).toContain("final_writing");
  });

  it("AC-5: 服务重启后数据还在", async () => {
    const db = memoryDb();
    let cookie: CloudClient | undefined;
    let token = "";
    await withCloud(async ({ visitor }) => {
      cookie = visitor();
      await cookie.get(`/i/${CODE}`);
      const joined = await cookie.post(`/i/${CODE}`);
      token = /^lumi_visitor=([a-f0-9]{64})/.exec(joined.headers.getSetCookie()[0] ?? "")?.[1] ?? "";
      await addInterview(cookie);
    }, { db });
    await withCloud(async ({ port }) => {
      const response = await fetch(`http://127.0.0.1:${String(port)}/`, { headers: { cookie: `lumi_visitor=${token}` } });
      const body = await response.text();
      expect(body).toContain("OpenAI 面试");
      expect(body).toContain("还能说 4 句");
    }, { db });
  });

  it("AC-6: 句数用完后不再调用模型，页面照常能看", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("帮我给 HR 发封邮件");
      await client.waitChat(/这个我做不到/);
      const blocked = await client.say("再说一句");
      expect(blocked.status).toBe(429);
      expect(blocked.body).toContain("体验的句数用完了");
      const chat = await client.get("/chat");
      expect(chat.body).not.toContain("再说一句");
      expect(chat.body).toContain("还能说 0 句");
      expect((await client.get("/")).status).toBe(200);
    }, { db: memoryDb(5, 1) });
  });

  it("AC-7: 全站当天额度用完后不能再说话，也不扣这个人的句数", async () => {
    const db = memoryDb();
    let visitorId = "";
    const find = db.findVisitor.bind(db);
    db.findVisitor = async (hash) => {
      const found = await find(hash);
      visitorId = found?.id ?? visitorId;
      return found;
    };
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("帮我给 HR 发封邮件");
      await client.waitChat(/这个我做不到/);
      await db.addUsage("2026-12-22", 1_000_000);
      const blocked = await client.say("再说一句");
      expect(blocked.status).toBe(429);
      expect(blocked.body).toContain("这句没有算进句数");
      expect(await db.useMessage(visitorId)).toBe(3);
    }, { db });
  });

  it("AC-8: 删除后数据没了、cookie 失效，回到演示站；只能从本站提交", async () => {
    const db = memoryDb();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await addInterview(client);
      expect((await client.post("/my-data/delete", {}, "https://evil.example")).status).toBe(403);
      expect((await client.get("/")).body).toContain("OpenAI");
      expect((await client.get("/my-data/delete")).body).toContain("不能恢复");
      expect((await client.post("/my-data/delete")).status).toBe(303);
      expect((await client.get("/")).body).toBe("DEMO");
    }, { db });
  });

  it("AC-9: 演示时钟、快进和手动生成早报在真实版里不能用", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      for (const path of ["/demo", "/clock", "/briefings/generate"]) {
        const response = path === "/demo" ? await client.get(path) : await client.post(path);
        expect(response.status).toBe(303);
        expect(response.headers.get("location")).toBe("/");
      }
    });
  });

  it("AC-10: 数据库出错时返回 503 的说明页，不进演示站，也不新建访客", async () => {
    const real = memoryDb();
    let broken = false;
    const db: CloudDb = {
      ...real,
      findVisitor: async (hash: string) => {
        if (broken) throw new Error("down");
        return real.findVisitor(hash);
      },
    };
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      broken = true;
      const down = await client.get("/");
      expect(down.status).toBe(503);
      expect(down.body).toContain("你的数据没有丢");
      expect(down.headers.getSetCookie()).toEqual([]);
      broken = false;
      expect((await client.get("/")).body).toContain("看板");
    }, { db });
  });

  it("AC-11: 存数据失败会重试，恢复后不丢", async () => {
    const real = memoryDb();
    let failures = 0;
    const db: CloudDb = {
      ...real,
      saveVersionedFiles: async (id, files) => {
        if (failures < 1) {
          failures += 1;
          throw new Error("down");
        }
        return real.saveVersionedFiles(id, files);
      },
    };
    let token = "";
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.get(`/i/${CODE}`);
      token = /^lumi_visitor=([a-f0-9]{64})/.exec((await client.post(`/i/${CODE}`)).headers.getSetCookie()[0] ?? "")?.[1] ?? "";
      await addInterview(client);
    }, { db });
    expect(failures).toBe(1);
    await withCloud(async ({ port }) => {
      const response = await fetch(`http://127.0.0.1:${String(port)}/`, { headers: { cookie: `lumi_visitor=${token}` } });
      expect(await response.text()).toContain("OpenAI 面试");
    }, { db });
  });

  it("AC-12: 建表脚本对所有表开启行级安全，并收回公开角色的权限", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/0001_lumi_cloud.sql"), "utf8");
    const tables = [...sql.matchAll(/create table public\.(\w+)/g)].map((match) => match[1] ?? "");
    expect(tables).toHaveLength(5);
    for (const table of tables) expect(sql).toContain(`alter table public.${table} enable row level security;`);
    expect(sql).toMatch(/revoke all on public\.invites.* from anon, authenticated;/);
    expect(sql).toMatch(/revoke all on function .* from public, anon, authenticated;/);
    expect(sql).not.toContain("security definer");
  });
});
