import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Turns } from "../../src/assistant/turns.js";
import type { CloudDb } from "../../src/cloud/db.js";
import { createSupabaseDb } from "../../src/cloud/db.js";
import { createPressure, type Pressure } from "../../src/cloud/pressure.js";
import { createSharedReports } from "../../src/cloud/reports.js";
import { createDailyRound } from "../../src/cloud/round.js";
import type { ModelClient } from "../../src/agent/index.js";
import { createDemoModel } from "../../src/demo/model.js";
import { createFileStore, createMemoryStore } from "../../src/store/index.js";
import { makeActiveWatch } from "../helpers/watch-check-harness.js";
import { NOW, memoryDb, withCloud, type CloudClient } from "../helpers/cloud-harness.js";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const seenOf = (html: string): string => /<meta name="lumi-seen" content="([^"]+)">/.exec(html)?.[1] ?? "";
const ask = (client: CloudClient, path: string, seen: string) => client.get(path, { "x-lumi-seen": seen });
const quiet: Pressure = { waitSec: () => 0, high: () => false, enter: async () => () => {}, turn: async () => {}, stop: () => {} };

/** 数一数问了几次数据库 */
function counted(db: CloudDb): { db: CloudDb; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    db: new Proxy(db, {
      get(target, name) {
        const found: unknown = Reflect.get(target, name);
        return typeof found !== "function" ? found : (...args: unknown[]): unknown => {
          calls.push(String(name));
          return Reflect.apply(found as (...all: unknown[]) => unknown, target, args);
        };
      },
    }),
  };
}

/** 回答要等放行 */
function heldModel(): { model: ModelClient; answer: () => void } {
  let answer: () => void = () => {};
  const wait = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const demo = createDemoModel({ today: () => "2026-12-22" });
  return { answer: () => answer(), model: { complete: async (request) => {
    await wait;
    return demo.complete(request);
  } } };
}

/** 存好、后台也静下来以后，再打开这一页 */
async function settled(client: CloudClient, path: string): Promise<string> {
  await sleep(550);
  const seen = seenOf((await client.get(path)).body);
  expect(seen).toMatch(/^[A-Za-z0-9_-]{22}$/);
  return seen;
}

describe("P-64 没变就不重取", () => {
  it("AC-1: 每一页都带版本号；没变回 204，不查数据库", async () => {
    const { db, calls } = counted(memoryDb());
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("你好");
      await client.waitChat(/我在/);
      for (const path of ["/chat", "/", "/watches", "/about", "/chat?ctx=goal:g_000000000000"]) {
        const seen = await settled(client, path);
        calls.length = 0;
        for (let count = 0; count < 3; count += 1) {
          const again = await ask(client, path, seen);
          expect([path, again.status, again.body]).toEqual([path, 204, ""]);
        }
        expect(calls).toEqual([]);
      }
    }, { db });
  });

  it("AC-1: 再打开同一页也不查数据库", async () => {
    const { db, calls } = counted(memoryDb());
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await settled(client, "/");
      calls.length = 0;
      expect((await client.get("/")).status).toBe(200);
      expect((await client.get("/chat")).status).toBe(200);
      expect(calls).toEqual([]);
    }, { db });
  });

  it("AC-1: 等着的时候没变；一答完就变，句数也是新的", async () => {
    const held = heldModel();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("你好");
      const seen = await settled(client, "/chat");
      expect((await ask(client, "/chat", seen)).status).toBe(204);
      held.answer();
      await vi.waitFor(async () => {
        const next = await ask(client, "/chat", seen);
        expect(next.status).toBe(200);
        expect(next.body).toContain("我在");
        expect(next.body).toContain("还能说 4 句");
      });
    }, { model: held.model });
  });

  it("AC-1: 排队还剩几位、排队中的那几件、「有点慢」那句、日期，一变就看得到", async () => {
    const held = heldModel();
    let now = NOW;
    let ahead: number | null = null;
    const lining = new Set<string>();
    const turns: Turns = { chat: (run) => run(), work: (_job, run) => run(), chatAhead: () => ahead, lining: () => lining };
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("你好");
      let seen = await settled(client, "/chat");
      const changed = async (what: RegExp): Promise<void> => {
        const next = await ask(client, "/chat", seen);
        expect(next.status).toBe(200);
        expect(next.body).toMatch(what);
        seen = seenOf(next.body);
        expect((await ask(client, "/chat", seen)).status).toBe(204);
      };
      ahead = 3;
      await changed(/前面还有 3 位/);
      ahead = 2;
      await changed(/前面还有 2 位/);
      ahead = null;
      await changed(/正在想/);
      now = new Date(NOW.getTime() + 11_000);
      await changed(/苦思冥想/);
      lining.add("w_000000000000");
      await changed(/苦思冥想/);
      now = new Date(NOW.getTime() + 24 * 3_600_000);
      await changed(/lumi-seen/);
      held.answer();
    }, { model: held.model, turns, now: () => now });
  });

  it("AC-1: 整页的对话只问变没变：变了回一句，不画页面；没有脚本时照旧整页刷新", async () => {
    const held = heldModel();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.say("你好");
      const page = (await client.get("/chat")).body;
      expect(page).toContain('<noscript><meta http-equiv="refresh" content="1"></noscript><meta name="lumi-refresh" content="1">');
      const old = await client.get("/chat", { "x-lumi-seen": "old", "x-lumi-peek": "1" });
      expect([old.status, old.body, old.headers.get("x-lumi-changed")]).toEqual([200, "", "1"]);
      held.answer();
    }, { model: held.model });
  });
});

describe("P-64 该看到的最多晚一会儿", () => {
  it("AC-2: 邀请停用后，看页面的过了那段时间就进不去；说话当场就拦下", async () => {
    const db = memoryDb();
    const find = db.findVisitor;
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const page = (await client.get("/chat")).body;
      const seen = await settled(client, "/");
      db.findVisitor = async () => null;
      expect((await client.post("/chat", { text: "你好", nonce: "abcdefabcdef", csrf: /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? "" })).body).toBe("DEMO");
      await sleep(650);
      expect((await ask(client, "/", seen)).body).toBe("DEMO");
      db.findVisitor = find;
    }, { db, recheckMs: 600 });
  });

  it("AC-2: 在别处用恢复码登录，这边的旧口令马上不认", async () => {
    const db = memoryDb();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const code = /id="code"[^>]*>([a-f0-9]{64})</.exec((await client.get("/recovery-code")).body)?.[1] ?? "";
      const seen = await settled(client, "/");
      const other = visitor();
      expect((await other.post("/recover", { code })).status).toBe(303);
      expect((await ask(client, "/", seen)).body).toBe("DEMO");
    }, { db });
  });

  it("AC-2: 本人删了数据，马上看不到", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const seen = await settled(client, "/");
      const twin = client.at(Number(new URL(client.origin).port));
      await client.post("/my-data/delete");
      expect((await ask(twin, "/", seen)).body).toBe("DEMO");
    });
  });

  it("AC-2: 别的实例改了数据，过了那段时间就换成新的；旧版本号到了新实例一律算变了", async () => {
    const db = memoryDb();
    await withCloud(async (one) => {
      const client = one.visitor();
      await client.join();
      const seen = await settled(client, "/chat");
      await withCloud(async (two) => {
        const there = client.at(two.port);
        expect((await ask(there, "/chat", seen)).status).toBe(200);
        await there.say("你好");
        await there.waitChat(/我在/);
        await sleep(550);
      }, { db });
      const next = await ask(client, "/chat", seen);
      expect(next.status).toBe(200);
      expect(next.body).toContain("我在");
    }, { db, recheckMs: 300 });
  });

  it("AC-2: 额度用完停下、页面开着：加了钱，拿旧版本号来问也会接着查；没加时隔 10 秒才问一次额度", async () => {
    let left = 100_000;
    let ahead = 0;
    const clock = performance.now.bind(performance);
    const later = vi.spyOn(performance, "now").mockImplementation(() => clock() + ahead);
    const { db, calls } = counted(memoryDb());
    const now = new Date(NOW).toISOString();
    try {
      await withCloud(async ({ visitor }) => {
        const client = visitor();
        await client.join();
        await sleep(550);
        const id = (await db.recentVisitors(""))[0] ?? "";
        const { versions } = await db.loadVersionedFiles(id);
        const file = (items: unknown[]): string => JSON.stringify({ version: 1, items });
        const watch = makeActiveWatch();
        await db.saveVersionedFiles(id, new Map([
          ["data/watches.json", { content: file([watch]), expectedVersion: versions.get("data/watches.json") ?? 0 }],
          ["data/stops.json", { content: file([{ userId: "me", targetId: watch.id, reason: "trial", at: now }]), expectedVersion: versions.get("data/stops.json") ?? 0 }],
        ]));
        ahead += 16_000;
        const page = await client.get("/watches");
        expect(page.body).toContain("试用额度用完了");
        const seen = seenOf(page.body);
        expect((await ask(client, "/watches", seen)).status).toBe(204);
        calls.length = 0;
        for (let count = 0; count < 3; count += 1) expect((await ask(client, "/watches", seen)).status).toBe(204);
        expect(calls).toEqual([]);
        left = 3_000_000;
        ahead += 11_000;
        const next = await ask(client, "/watches", seen);
        expect(next.status).toBe(200);
        expect(next.body).not.toContain("试用额度用完了");
      }, { db, quota: (found) => ({ ...found, costRemainingMicros: left }) });
    } finally {
      later.mockRestore();
    }
  });

  it("AC-2: 拿别人的版本号来问，得到的还是自己的页面，和乱写一个没有差别", async () => {
    await withCloud(async ({ visitor }) => {
      const [mine, other] = [visitor(), visitor()];
      await mine.join();
      await other.join();
      const seen = await settled(other, "/");
      expect(await settled(mine, "/")).not.toBe(seen);
      const [stolen, made] = [await ask(mine, "/", seen), await ask(mine, "/", "x".repeat(22))];
      expect([stolen.status, made.status]).toEqual([200, 200]);
      expect(seenOf(stolen.body)).toBe(seenOf(made.body));
      expect((await visitor().get("/", { "x-lumi-seen": seen })).body).toBe("DEMO");
    });
  });

  it("AC-2: 说话时访客、句数、额度每次都当场问数据库，不用留着的", async () => {
    const { db, calls } = counted(memoryDb());
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      await client.get("/");
      calls.length = 0;
      await client.say("你好");
      await client.waitChat(/我在/);
      // 说一句：访客、额度都当场问过数据库
      expect(calls.filter((name) => name === "findVisitor").length).toBeGreaterThanOrEqual(1);
      expect(calls.filter((name) => name === "usageStatus").length).toBeGreaterThanOrEqual(1);
      expect(calls).toContain("reserveMessage");
      expect(calls).toContain("reserveUsage");
    }, { db });
  });

  it("AC-2: 只问版本时不取内容", async () => {
    const urls: string[] = [];
    const db = createSupabaseDb({ url: "https://db.example.com", secretKey: "sb_secret_test_value_0000", now: () => NOW, fetchImpl: async (url) => {
      urls.push(String(url));
      return Response.json([{ path: "data/todos.json", version: 3 }]);
    } });
    expect([...((await db.fileVersions?.("6b5bd1b4-0000-4000-8000-000000000001")) ?? [])]).toEqual([["data/todos.json", 3]]);
    expect(urls[0]).toContain("select=path,version&");
  });
});

describe("P-64 开一次页面更便宜", () => {
  it("AC-3: 脚本带标签，一样就回 304，不重发；代理加了 W/ 也认", async () => {
    let reads = 0;
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      const first = await client.get("/assets/lumi.js");
      const etag = first.headers.get("etag") ?? "";
      expect([first.status, first.body, first.headers.get("cache-control")]).toEqual([200, "脚本", "no-cache"]);
      for (const tag of [etag, `W/${etag}`, `"别的", ${etag}`.replace("别的", "x")]) {
        const again = await client.get("/assets/lumi.js", { "if-none-match": tag });
        expect([again.status, again.body]).toEqual([304, ""]);
      }
      expect((await client.get("/assets/lumi.js", { "if-none-match": '"old"' })).status).toBe(200);
      expect((await client.get("/assets/sfx/add.mp3")).headers.get("etag")).not.toBeNull();
      expect(reads).toBe(2);
    }, { readAsset: () => {
      reads += 1;
      return new TextEncoder().encode("脚本");
    } });
  });

  it("AC-3: 同一份内容只解析一次；读出来的改不动，写了新的马上读到", () => {
    const files = new Map<string, string>();
    const store = createFileStore("data", {
      readFileSync: (path) => {
        const text = files.get(path);
        if (text === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return text;
      },
      writeFileSync: (path, text) => void files.set(path, text),
      renameSync: (from, to) => {
        files.set(to, files.get(from) ?? "");
        files.delete(from);
      },
      mkdirSync: () => {},
    });
    let checks = 0;
    const schema = z.object({ items: z.array(z.number()) }).refine(() => {
      checks += 1;
      return true;
    });
    store.write("todos", schema, { items: [1] });
    expect(checks).toBe(1);
    const read = store.read("todos", schema, { items: [] });
    expect(store.read("todos", schema, { items: [] })).toBe(read);
    expect(checks).toBe(1);
    expect(() => read.items.push(2)).toThrow(TypeError);
    // 另存的那份变了，也要重新读
    files.set("data/todo_extras.json", '{"version":1,"items":[]}');
    expect(store.read("todos", schema, { items: [] })).not.toBe(read);
    expect(checks).toBe(2);
    // 别处写进来的照样校验
    files.set("data/todos.json", '{"items":[1,2]}');
    expect(store.read("todos", schema, { items: [] })).toEqual({ items: [1, 2] });
    expect(checks).toBe(3);
    files.set("data/todos.json", '{"items":["坏"]}');
    expect(() => store.read("todos", schema, { items: [] })).toThrow(/todos\.json/);
    expect(createMemoryStore().read("todos", schema, { items: [9] })).toEqual({ items: [9] });
  });

  it("AC-3: 今天还没有早报时，15 秒内只问一次数据库", async () => {
    let asked = 0;
    const reports = createSharedReports({
      db: { recentReports: async () => [], saveReport: async () => {}, reportState: async () => {
        asked += 1;
        return null;
      } },
      deps: { now: () => NOW } as never, model: { complete: async () => { throw new Error("不该问"); } }, search: { search: async () => [] } as never, secrets: [], askAgainMs: 40,
    });
    for (let count = 0; count < 5; count += 1) expect(await reports.todayState()).toBeNull();
    expect(asked).toBe(1);
    await sleep(50);
    await reports.todayState();
    expect(asked).toBe(2);
  });
});

describe("P-64 忙不过来时自己放慢", () => {
  const made: Pressure[] = [];
  afterEach(() => {
    for (const one of made.splice(0)) one.stop();
  });
  const pressure = (): Pressure => {
    const one = createPressure({ tickMs: 20 });
    made.push(one);
    return one;
  };
  const block = (ms: number): void => {
    const end = performance.now() + ms;
    while (performance.now() < end);
  };

  it("AC-4: 主线程一直排队就让页面隔久一点；缓过来就恢复到和现在一样", async () => {
    const one = pressure();
    await sleep(60);
    expect([one.high(), one.waitSec()]).toEqual([false, 0]);
    for (let count = 0; count < 4; count += 1) {
      block(450);
      await sleep(1);
    }
    expect(one.high()).toBe(true);
    expect(one.waitSec()).toBeGreaterThan(1);
    expect(one.waitSec()).toBeLessThan(12);
    await vi.waitFor(() => expect(one.waitSec()).toBe(0), { timeout: 4000 });
  });

  it("AC-4: 重的请求同时只做几件；说话的先，新来的最后；画页面的中间让得出来", async () => {
    const one = pressure();
    const holding = await Promise.all(Array.from({ length: 6 }, () => one.enter(1)));
    const order: string[] = [];
    const all = ([[2, "新来的"], [1, "在用的"], [0, "说话"]] as const).map(async ([rank, name]) => {
      const leave = await one.enter(rank);
      order.push(name);
      leave();
      leave();
    });
    await sleep(5);
    expect(order).toEqual([]);
    for (const leave of holding) leave();
    await Promise.all(all);
    expect(order).toEqual(["说话", "在用的", "新来的"]);
    const seen: string[] = [];
    const drawing = [1, 2, 3].map(async (name) => {
      await one.turn();
      seen.push(String(name));
    });
    setImmediate(() => setImmediate(() => seen.push("插进来")));
    await Promise.all(drawing);
    expect(seen.indexOf("插进来")).toBeLessThan(seen.indexOf("3"));
  });

  it("AC-4: 忙的时候，没变和整页的回答里都写明隔几秒；不忙时不写", async () => {
    let wait = 0;
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const seen = await settled(client, "/chat");
      expect((await ask(client, "/chat", seen)).headers.get("x-lumi-wait")).toBeNull();
      wait = 4.5;
      expect((await ask(client, "/chat", seen)).headers.get("x-lumi-wait")).toBe("4.5");
      expect((await client.get("/chat")).headers.get("x-lumi-wait")).toBe("4.5");
    }, { pressure: { ...quiet, waitSec: () => wait } });
  });

  it("AC-4: 出错也会让出位置，不会越占越多", async () => {
    let active = 0;
    const db = memoryDb();
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      db.loadVersionedFiles = async () => { throw new Error("断了"); };
      expect((await client.get("/")).status).toBe(503);
      expect(active).toBe(0);
    }, { db, pressure: { ...quiet, enter: async () => {
      active += 1;
      return () => {
        active -= 1;
      };
    } } });
  });

  it("AC-5: 09:00 那一轮，忙的时候先不看下一位，缓过来接着看", async () => {
    let busy = true;
    const looked: string[] = [];
    const round = createDailyRound({
      db: { recentVisitors: async () => ["a", "b"], loadVersionedFiles: async (id) => {
        looked.push(id);
        return { files: new Map(), versions: new Map() };
      } },
      lookAfter: async () => { throw new Error("没有欠的"); },
      now: () => NOW, log: () => {}, pollMs: 5, crowded: () => busy,
    });
    const pass = round.tick();
    await sleep(40);
    expect(looked).toEqual([]);
    busy = false;
    await pass;
    expect(looked).toEqual(["a", "b"]);
  });
});
