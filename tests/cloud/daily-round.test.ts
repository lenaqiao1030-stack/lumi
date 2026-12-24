import { describe, expect, it, vi } from "vitest";
import { createSupabaseDb, type CloudDb } from "../../src/cloud/db.js";
import { createDailyRound } from "../../src/cloud/round.js";
import { CLAIM_FILE } from "../../src/cloud/session.js";
import { createDemoFetch } from "../../src/demo/web.js";
import type { Run, Watch } from "../../src/schemas/index.js";
import { CloudClient, CODE, memoryDb, withCloud, type CloudFixture } from "../helpers/cloud-harness.js";
import { makeActiveWatch, makeFailedRun, makeLinkedTodo } from "../helpers/watch-check-harness.js";

const FIRST_DAY = new Date(2026, 11, 21, 10, 0);
const NEXT_0905 = new Date(2026, 11, 22, 9, 5);

interface World {
  now: Date;
  db: CloudDb;
  ids: string[];
  lines: string[];
  gate: Promise<void> | null;
  reading: number;
  options: NonNullable<Parameters<typeof withCloud>[1]>;
  runs(id: string): Promise<Run[]>;
  log(): Record<string, unknown>[];
}

function world(maxVisitors = 5): World {
  const page = createDemoFetch();
  const self: World = {
    now: FIRST_DAY, ids: [], lines: [], gate: null, reading: 0,
    db: memoryDb(maxVisitors, 5, () => self.now),
    options: {},
    async runs(id) {
      const text = (await self.db.loadFiles(id)).get("data/runs.json");
      return text === undefined ? [] : (JSON.parse(text) as { items: Run[] }).items;
    },
    log: () => self.lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.event === "daily_round"),
  };
  self.options = {
    db: self.db,
    now: () => self.now,
    log: (line) => self.lines.push(line),
    fetchImpl: async (...args) => {
      self.reading += 1;
      try {
        await self.gate;
        return await page(...args);
      } finally {
        self.reading -= 1;
      }
    },
  };
  return self;
}

/** 一位带着几条追踪的访客；昨天来过，之后没再打开 */
async function guest(at: World, fixture: Pick<CloudFixture, "port">, watches = 1): Promise<CloudClient> {
  const client = new CloudClient(fixture.port);
  await client.join();
  const id = (await at.db.recentVisitors("")).find((item) => !at.ids.includes(item)) ?? "";
  at.ids.push(id);
  const items: Watch[] = Array.from({ length: watches }, (_, index) => makeActiveWatch({
    id: `w_guest000000${String(index)}`,
    query: "开发者大会 报名时间",
    createdAt: new Date(2026, 11, 20, 10).toISOString(),
  }));
  await at.db.saveFiles(id, new Map([["data/watches.json", JSON.stringify({ version: 1, items })]]));
  return client;
}

describe("P-53 没开页面也会去看", () => {
  it("AC-2: 09:00 以后打开，先看到看板，欠的那次随后补上；同一天再打开不重复", async () => {
    const at = world();
    await withCloud(async (fixture) => {
      const client = await guest(at, fixture);
      at.now = NEXT_0905;
      let open = (): void => {};
      at.gate = new Promise((resolve) => { open = resolve; });
      expect((await client.get("/")).status).toBe(200);
      await vi.waitFor(() => expect(at.reading).toBeGreaterThan(0), 5_000);
      expect(await at.runs(at.ids[0] ?? "")).toEqual([]);
      open();
      await vi.waitFor(async () => expect(await at.runs(at.ids[0] ?? "")).toHaveLength(1), 5_000);
      await fixture.handler.close();
      at.now = new Date(2026, 11, 22, 18, 0);
      expect((await client.get("/watches")).body).toContain("今天 09:05 查过：");
      await fixture.handler.close();
      expect(await at.runs(at.ids[0] ?? "")).toHaveLength(1);
    }, at.options);
  });

  it("AC-3: 没打开页面也会查；不扣句数，不算来过，做完就收起", async () => {
    const at = world();
    const touch = vi.spyOn(at.db, "touchVisitor");
    await withCloud(async (fixture) => {
      const client = await guest(at, fixture, 2);
      at.now = new Date(2026, 11, 22, 8, 59);
      await fixture.round.tick();
      expect(await at.runs(at.ids[0] ?? "")).toEqual([]);
      at.now = NEXT_0905;
      const load = vi.spyOn(at.db, "touchVisitor");
      await fixture.round.tick();
      await fixture.round.tick();
      expect(await at.runs(at.ids[0] ?? "")).toHaveLength(2);
      expect(load).not.toHaveBeenCalled();
      expect(touch).not.toHaveBeenCalled();
      expect(at.log()).toHaveLength(1);
      const page = await client.get("/watches");
      expect(page.body.match(/今天 09:05 查过：/g)).toHaveLength(2);
      expect(page.body).toContain("还能说 5 句");
      expect(touch).toHaveBeenCalledTimes(1);
    }, at.options);
  });

  it("AC-3: 事前备资料也一起补上，再打开时已经在等你看", async () => {
    const at = world();
    await withCloud(async (fixture) => {
      const client = await guest(at, fixture);
      const id = at.ids[0] ?? "";
      const todo = { ...makeLinkedTodo(), title: "去开发者大会", date: "2026-12-24" };
      const files = await at.db.loadFiles(id);
      await at.db.saveFiles(id, new Map([
        ["data/todos.json", JSON.stringify({ version: 1, items: [todo] })],
        ["data/watches.json", (files.get("data/watches.json") ?? "").replace('"todoId":null', `"todoId":"${todo.id}"`)],
      ]));
      at.now = NEXT_0905;
      await fixture.round.tick();
      const saved = await at.db.loadFiles(id);
      expect(saved.get("data/materials.json")).toContain('"type": "brief"');
      expect(at.log()[0]).toMatchObject({ visitors: 1, watches: 1, failed: 0, finished: true });
      expect((await client.get("/")).body).toContain("去开发者大会");
    }, at.options);
  });

  it("AC-4: 只看 14 天内来过、邀请还能用、今天有事的访客", async () => {
    const at = world();
    await withCloud(async (fixture) => {
      await guest(at, fixture);
      at.now = new Date(2027, 0, 5, 9, 5); // 离上次来 15 天
      await fixture.round.tick();
      expect(await at.runs(at.ids[0] ?? "")).toEqual([]);
      expect(at.log()[0]).toMatchObject({ visitors: 0, watches: 0, finished: true });
    }, at.options);

    const id = (n: number): string => `3f1c2b6a-9d4e-4f7a-8b1c-2d3e4f5a6b7${String(n)}`;
    const row = (n: number, disabled: boolean, expires_at: string | null) => ({ id: id(n), invites: { disabled, expires_at } });
    const urls: string[] = [];
    const db = createSupabaseDb({
      url: "https://demo.supabase.co", secretKey: "sb_secret_test_value_0000", now: () => NEXT_0905,
      fetchImpl: async (url) => {
        urls.push(String(url));
        return Response.json([row(1, false, null), row(2, true, null), row(3, false, "2026-12-01T00:00:00Z")]);
      },
    });
    expect(await db.recentVisitors("2026-12-08T01:05:00.000Z")).toEqual([id(1)]);
    expect(urls[0]).toContain("last_seen_at=gte.2026-12-08T01%3A05%3A00.000Z");
  });

  it("AC-5: 最多同时 2 位；有人出错不影响下一位；正在用的访客不会被挤掉", async () => {
    const at = world();
    const load = at.db.loadVersionedFiles.bind(at.db);
    at.db.loadVersionedFiles = async (id, paths) => {
      if (id === at.ids[1] && at.now >= NEXT_0905) throw new Error("读不到");
      return load(id, paths);
    };
    await withCloud(async (fixture) => {
      const reader = await guest(at, fixture, 0);
      for (let count = 0; count < 4; count += 1) await guest(at, fixture);
      at.now = NEXT_0905;
      const opened = vi.spyOn(at.db, "touchVisitor");
      let open = (): void => {};
      at.gate = new Promise((resolve) => { open = resolve; });
      const round = fixture.round.tick();
      await vi.waitFor(() => expect(at.reading).toBeGreaterThanOrEqual(2), 5_000);
      // 全站只有一个位置：正在照看的两位不占它，来的人照样打得开
      expect((await reader.get("/")).status).toBe(200);
      open();
      await round;
      expect((await reader.get("/")).status).toBe(200);
      expect(opened).toHaveBeenCalledTimes(1);
      expect(await Promise.all([2, 3, 4].map(async (n) => (await at.runs(at.ids[n] ?? "")).length))).toEqual([1, 1, 1]);
      expect(at.log()[0]).toMatchObject({ visitors: 3, watches: 3, failed: 1, finished: false });
    }, { ...at.options, maxSessions: 1 });
  });

  it("AC-5: 五位访客排队，同时照看的不超过 2 位", async () => {
    const at = world();
    await withCloud(async (fixture) => {
      for (let count = 0; count < 5; count += 1) await guest(at, fixture);
      at.now = NEXT_0905;
      let open = 0;
      let peak = 0;
      const round = createDailyRound({
        db: at.db, now: () => at.now, log: () => {}, pollMs: 5,
        async lookAfter(id, work) {
          open += 1;
          peak = Math.max(peak, open);
          try {
            return await fixture.handler.lookAfter(id, work);
          } finally {
            open -= 1;
          }
        },
      });
      await round.tick();
      expect([peak, open]).toEqual([2, 0]);
    }, at.options);
  });

  it("AC-5: 照看到一半访客自己来了，就接着用同一份，做完也不收起", async () => {
    const at = world();
    const touch = vi.spyOn(at.db, "touchVisitor");
    await withCloud(async (fixture) => {
      const client = await guest(at, fixture);
      at.now = NEXT_0905;
      let open = (): void => {};
      at.gate = new Promise((resolve) => { open = resolve; });
      const round = fixture.round.tick();
      await vi.waitFor(() => expect(at.reading).toBeGreaterThan(0), 5_000);
      expect((await client.get("/")).status).toBe(200);
      open();
      await round;
      await client.get("/watches");
      expect(touch).toHaveBeenCalledTimes(1);
      expect(await at.runs(at.ids[0] ?? "")).toHaveLength(1);
    }, at.options);
  });

  it("AC-6: 重启后只接着做没做完的", async () => {
    const at = world();
    let first: CloudClient | null = null;
    await withCloud(async (fixture) => {
      first = await guest(at, fixture);
      await guest(at, fixture);
      at.now = NEXT_0905;
      // 第一位自己打开过，已经补上了；然后服务重启
      await first.get("/");
      await vi.waitFor(async () => expect(await at.runs(at.ids[0] ?? "")).toHaveLength(1), 5_000);
    }, at.options);
    await withCloud(async (fixture) => {
      await fixture.round.tick();
      expect(at.log()[0]).toMatchObject({ visitors: 1, watches: 1, finished: true });
      expect((await at.runs(at.ids[0] ?? "")).length + (await at.runs(at.ids[1] ?? "")).length).toBe(2);
    }, at.options);
  });

  it("AC-6: 两个实例同时醒着，同一件事只做一次；占着的那个没了，过一会儿由另一个接手", async () => {
    const at = world();
    await withCloud(async (one) => {
      await withCloud(async (two) => {
        const first = await guest(at, one, 2);
        await guest(at, one, 2);
        at.now = NEXT_0905;
        await Promise.all([one.round.tick(), two.round.tick()]);
        at.now = new Date(2026, 11, 22, 9, 17);
        await Promise.all([one.round.tick(), two.round.tick()]);
        for (const id of at.ids) expect(await at.runs(id)).toHaveLength(2);
        // 不只是记录没重复，钱也只花一份
        expect(at.log().reduce((sum, line) => sum + Number(line.watches), 0)).toBe(4);
        expect(at.log().reduce((sum, line) => sum + Number(line.searches), 0)).toBe(4);

        const id = at.ids[0] ?? "";
        at.now = new Date(2026, 11, 23, 9, 5);
        const { versions } = await at.db.loadVersionedFiles(id);
        await at.db.saveVersionedFiles(id, new Map([[CLAIM_FILE, {
          content: JSON.stringify({ holder: "gone", expiresAt: new Date(2026, 11, 23, 9, 10).toISOString() }),
          expectedVersion: versions.get(CLAIM_FILE) ?? 0,
        }]]));
        await one.round.tick();
        await first.get("/");
        await new Promise((resolve) => setTimeout(resolve, 200));
        await one.handler.close();
        expect(await at.runs(id)).toHaveLength(2);
        at.now = new Date(2026, 11, 23, 9, 17);
        await one.round.tick();
        expect(await at.runs(id)).toHaveLength(4);
      }, at.options);
    }, at.options);
  });

  it("AC-9: 每轮记一行数字，没有访客编号、内容和网址", async () => {
    const at = world();
    await withCloud(async (fixture) => {
      await guest(at, fixture);
      at.now = NEXT_0905;
      await fixture.round.tick();
      const line = at.log()[0] ?? {};
      expect(Object.keys(line)).toEqual(["event", "visitors", "watches", "changed", "model_calls", "searches", "cost_micros", "duration_ms", "failed", "finished"]);
      expect(line).toMatchObject({ visitors: 1, watches: 1, failed: 0 });
      expect(line.model_calls).toBeGreaterThan(0);
      expect(line.searches).toBeGreaterThan(0);
      const text = at.lines.join("");
      for (const secret of [at.ids[0] ?? "", "开发者大会", "http", CODE]) expect(text).not.toContain(secret);
    }, at.options);
  });
});

describe("P-56 每天那一行日志", () => {
  const FIELDS = ["event", "visitors", "watches", "changed", "model_calls", "searches", "cost_micros", "duration_ms", "failed", "finished"];

  function bare(recentVisitors: () => Promise<string[]>, loadVersionedFiles: CloudDb["loadVersionedFiles"]) {
    const lines: Record<string, unknown>[] = [];
    let now = NEXT_0905;
    const round = createDailyRound({
      db: { recentVisitors, loadVersionedFiles }, now: () => now, pollMs: 5,
      lookAfter: async () => { throw new Error("不该照看"); },
      log: (text) => void lines.push(JSON.parse(text) as Record<string, unknown>),
    });
    return { lines, round, later: (minutes: number) => { now = new Date(now.getTime() + minutes * 60_000); } };
  }

  it("AC-8: 前一趟没做完、后一趟没事可做时，补一行 finished:true；之后不再记", async () => {
    let broken = true;
    const at = bare(async () => ["one"], async () => {
      if (broken) throw new Error("读不到");
      return { files: new Map(), versions: new Map() };
    });
    await at.round.tick();
    at.later(12);
    await at.round.tick();
    broken = false;
    at.later(12);
    await at.round.tick();
    at.later(60);
    await at.round.tick();
    expect(at.lines.map((line) => [line.failed, line.finished])).toEqual([[1, false], [1, false], [0, true]]);
  });

  it("AC-8: 名单没读到时字段写全，也算一趟，一天最多 8 趟；第二天重新算", async () => {
    const list = vi.fn(async (): Promise<string[]> => { throw new Error("不通"); });
    const at = bare(list, async () => ({ files: new Map(), versions: new Map() }));
    for (let count = 0; count < 12; count += 1) {
      await at.round.tick();
      at.later(6);
    }
    expect(list).toHaveBeenCalledTimes(8);
    expect(at.lines).toHaveLength(8);
    for (const line of at.lines) {
      expect(Object.keys(line)).toEqual(FIELDS);
      expect(line).toMatchObject({ visitors: 0, failed: 1, finished: false });
    }
    list.mockResolvedValue([]);
    at.later(24 * 60);
    await at.round.tick();
    expect(at.lines.at(-1)).toMatchObject({ failed: 0, finished: true });
  });
});

describe("P-70 盯数字的几天查一次", () => {
  /** 12月21日记过起点；网页和模型都是假的，只数搜了几次 */
  async function gold(at: World, client: CloudFixture): Promise<string> {
    await guest(at, client, 0);
    const id = at.ids[0] ?? "";
    const from = [{ value: 1012, shown: "1,012", unit: "元/克", basis: "收盘价", site: "gold.example", url: "https://gold.example/a", title: "金价", date: "2026-12-21", at: FIRST_DAY.toISOString() }];
    const watch = makeActiveWatch({ id: "w_gold00000001", query: "国际金价，下跌", createdAt: FIRST_DAY.toISOString() });
    const first = makeFailedRun(watch.id, { id: "r_gold00000001", status: "ok", outcome: "weak", body: "起点[s1]", sources: [{ id: "s1", title: "金价", url: "https://gold.example/a" }] as Run["sources"], createdAt: FIRST_DAY.toISOString() });
    const file = (items: unknown[]): string => JSON.stringify({ version: 1, items });
    await at.db.saveFiles(id, new Map([
      ["data/watches.json", file([watch])], ["data/watch_extras.json", file([{ id: watch.id, number: { subject: "国际金价", told: false, from } }])],
      ["data/runs.json", file([first])], ["data/run_extras.json", file([{ id: first.id, number: { state: "base", shown: "1,012 元/克", say: "起点" } }])],
    ]));
    return id;
  }

  it.each([[3, [0, 0, 1]], [1, [1, 2, 3]]] as const)("AC-13: 填 %i 时每天那一轮：没到日子不搜、不记、不开会话；没记到数的第二天再查", async (numberEveryDays, looked) => {
    const at = world();
    const days = new Set<string>();
    const search = { search: async () => { days.add(at.now.toDateString()); return []; } };
    await withCloud(async (fixture) => {
      const id = await gold(at, fixture);
      const seen: number[] = [];
      for (const day of [22, 23, 24]) {
        at.now = new Date(2026, 11, day, 9, 5);
        await fixture.round.tick();
        seen.push(days.size);
        expect(await at.runs(id)).toHaveLength(1 + days.size);
      }
      expect(seen).toEqual(looked);
      at.now = new Date(2026, 11, 25, 9, 5);
      await fixture.round.tick();
      expect(days.size).toBe((looked[2] ?? 0) + 1);
    }, { ...at.options, numberEveryDays, search });
  });
});
