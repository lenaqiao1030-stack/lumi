import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createBudget } from "../../src/cloud/budget.js";
import { CloudDbConflictError, createMemoryDb } from "../../src/cloud/db.js";
import { createCloudHandler, type CloudHandler } from "../../src/cloud/http.js";
import type { CloudSession } from "../../src/cloud/session.js";
import { CloudClient, NOW } from "../helpers/cloud-harness.js";

function request() {
  return { system: "短说明", messages: [], tools: [], signal: new AbortController().signal };
}

describe("P-43 邀请、恢复、版本保存与百人容量", () => {
  it("AC-5: 同一次领取重试幂等，最后一个名额只给一个人，恢复不重复计数", async () => {
    const db = createMemoryDb([
      { code: "invite-a", maxVisitors: 1, messagesPerVisitor: 10 },
      { code: "invite-race", maxVisitors: 1, messagesPerVisitor: 10 },
    ]);
    const first = await db.joinInvite({ code: "invite-a", tokenHash: "token-a", recoveryHash: "recovery-a", claimHash: "claim-a" });
    const retry = await db.joinInvite({ code: "invite-a", tokenHash: "token-a", recoveryHash: "recovery-a", claimHash: "claim-a" });
    expect(retry).toBe(first);
    const race = await Promise.all([
      db.joinInvite({ code: "invite-race", tokenHash: "token-b", recoveryHash: "recovery-b", claimHash: "claim-b" }),
      db.joinInvite({ code: "invite-race", tokenHash: "token-c", recoveryHash: "recovery-c", claimHash: "claim-c" }),
    ]);
    expect(race.filter((value) => value !== null)).toHaveLength(1);
    expect(await db.recoverVisitor("recovery-a", "token-new")).toBe(first);
    expect(await db.findVisitor("token-a")).toBeNull();
    expect((await db.findVisitor("token-new"))?.id).toBe(first);
  });

  it("AC-6: 版本冲突被拒绝，不同进程不能静默覆盖", async () => {
    const db = createMemoryDb([{ code: "invite-a", maxVisitors: 1, messagesPerVisitor: 10 }]);
    const visitor = await db.joinInvite({ code: "invite-a", tokenHash: "token", recoveryHash: "recovery", claimHash: "claim" });
    expect(visitor).toBeTruthy();
    const id = visitor ?? "";
    const saved = await db.saveVersionedFiles(id, new Map([["data/memory.json", { content: "first", expectedVersion: 0 }]]));
    expect(saved.get("data/memory.json")).toBe(1);
    await db.saveVersionedFiles(id, new Map([["data/memory.json", { content: "second", expectedVersion: 1 }]]));
    await expect(db.saveVersionedFiles(id, new Map([["data/memory.json", { content: "stale", expectedVersion: 1 }]]))).rejects.toBeInstanceOf(CloudDbConflictError);
    expect((await db.loadVersionedFiles(id)).files.get("data/memory.json")).toBe("second");
  });

  it("AC-8: 100 个身份各自激活、写入和回读，没有串数据", async () => {
    const invites = Array.from({ length: 100 }, (_, index) => ({ code: `invite-${String(index).padStart(3, "0")}`, maxVisitors: 1, messagesPerVisitor: 10 }));
    const db = createMemoryDb(invites);
    const ids = await Promise.all(invites.map((invite, index) => db.joinInvite({
      code: invite.code,
      tokenHash: `token-${String(index)}`,
      recoveryHash: `recovery-${String(index)}`,
      claimHash: `claim-${String(index)}`,
    })));
    expect(new Set(ids).size).toBe(100);
    const budget = createBudget({
      db,
      dailyTokens: 18_000_000,
      visitorDailyTokens: 144_508,
      backgroundDailyTokens: 280_000,
      modelMaxOutputTokens: 32_768,
      now: () => NOW,
    });
    const complete = vi.fn(async (input: ReturnType<typeof request>) => ({
      text: `done:${input.system}`,
      toolCalls: [],
      usage: { inputTokens: 80, outputTokens: 20 },
    }));
    const results = await Promise.all(ids.map((id, index) => budget
      .wrapModel(id, "interactive", { complete })
      .complete({ ...request(), system: `visitor-${String(index)}` })));
    await Promise.all(ids.map((id, index) => db.saveVersionedFiles(id ?? "", new Map([
      ["data/completed-task.txt", { content: results[index]?.text ?? "", expectedVersion: 0 }],
    ]))));
    const read = await Promise.all(ids.map((id) => db.loadVersionedFiles(id ?? "")));
    expect(complete).toHaveBeenCalledTimes(100);
    expect(read.map((item) => item.files.get("data/completed-task.txt"))).toEqual(
      Array.from({ length: 100 }, (_, index) => `done:visitor-${String(index)}`),
    );
    if (process.env.LUMI_BENCHMARK === "1") {
      process.stdout.write(JSON.stringify({ simulatedIdentities: 100, humanUsers: 0, fakeModelCalls: 100, simulatedProviderTokens: 10_000, realProviderCalls: 0, realSearchCalls: 0, realCost: 0 }) + "\n");
    }
  });

  it("AC-7: 10/30/100 个并发请求经过有界会话队列全部完成", async () => {
    for (const total of [10, 30, 100]) {
      const invites = Array.from({ length: total }, (_, index) => ({
        code: `scale-invite-${String(index).padStart(4, "0")}`,
        maxVisitors: 1,
        messagesPerVisitor: 2,
      }));
      const db = createMemoryDb(invites);
      let open = 0;
      let peak = 0;
      const latencies: number[] = [];
      const heapBefore = process.memoryUsage().heapUsed;
      const rssBefore = process.memoryUsage().rss;
      const cpuBefore = process.cpuUsage();
      const sessions: CloudSession[] = [];
      const handler = createCloudHandler({
        db,
        budget: { open: async () => true, status: async () => ({ state: "available", globalRemaining: 1, visitorRemaining: 1, backgroundRemaining: 1 }) },
        maxSessions: 10,
        maxQueue: 100,
        queueWaitMs: 5_000,
        now: () => NOW,
        readAsset: () => null,
        demo: async (_req, res) => { res.end("DEMO"); },
        openSession: async (visitorId): Promise<CloudSession> => {
          let ownOpen = 0;
          const session: CloudSession = {
            async handle() {
              open += 1;
              ownOpen += 1;
              peak = Math.max(peak, open);
              await new Promise((resolve) => setTimeout(resolve, 4));
              open -= 1;
              ownOpen -= 1;
              return { status: 200, headers: { "content-type": "text/html" }, body: `<body>${visitorId}</body>` };
            },
            busy: () => ownOpen > 0,
            flush: async () => true,
            storageStatus: () => "saved",
            catchUp: async () => true,
            tally: () => ({ watches: 0, changed: 0, failed: 0 }),
            close: async () => {},
          };
          sessions.push(session);
          return session;
        },
      });
      const { port, close } = await serve(handler);
      try {
        const clients = Array.from({ length: total }, () => new CloudClient(port));
        expect(await Promise.all(clients.map((client, index) => client.join(invites[index]?.code ?? "")))).toEqual(
          Array.from({ length: total }, () => 303),
        );
        const started = performance.now();
        const pages = await Promise.all(clients.map(async (client) => {
          const at = performance.now();
          const page = await client.get("/");
          latencies.push(performance.now() - at);
          return page;
        }));
        const elapsed = performance.now() - started;
        expect(pages.every((page) => page.status === 200)).toBe(true);
        expect(peak).toBeLessThanOrEqual(10);
        expect(elapsed).toBeLessThan(5_000);
        if (process.env.LUMI_BENCHMARK === "1") {
          const sorted = [...latencies].sort((a, b) => a - b);
          const percentile = (ratio: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))] ?? 0;
          const metric = {
            simulatedUsers: total,
            humanUsers: 0,
            concurrency: total,
            completed: pages.filter((page) => page.status === 200).length,
            errors: pages.filter((page) => page.status !== 200).length,
            peakActive: peak,
            elapsedMs: Math.round(elapsed),
            p50Ms: Math.round(percentile(0.5)),
            p95Ms: Math.round(percentile(0.95)),
            maxMs: Math.round(percentile(1)),
            heapDeltaBytes: process.memoryUsage().heapUsed - heapBefore,
            rssDeltaBytes: process.memoryUsage().rss - rssBefore,
            cpuMicros: Object.values(process.cpuUsage(cpuBefore)).reduce((sum, value) => sum + value, 0),
          };
          process.stdout.write(JSON.stringify(metric) + "\n");
        }
      } finally {
        await close();
      }
      expect(sessions.length).toBeLessThanOrEqual(total);
    }
  });

  it("AC-10: 迁移含原子 RPC、RLS、百人批次和回退脚本", () => {
    const up = readFileSync(join(process.cwd(), "supabase/migrations/0002_lumi_trial_scale.sql"), "utf8");
    const down = readFileSync(join(process.cwd(), "supabase/rollback/0002_lumi_trial_scale.sql"), "utf8");
    for (const name of ["usage_reservations"]) {
      expect(up).toContain(`create table if not exists public.${name}`);
      expect(up).toContain(`alter table public.${name} enable row level security;`);
    }
    for (const fn of ["reserve_usage", "settle_usage", "release_usage", "claim_shared_report", "create_invite_batch", "save_visitor_files"]) {
      expect(up).toContain(`function public.${fn}`);
      expect(down).toContain(`public.${fn}`);
    }
    expect(up).toContain("p_count > 1000");
    expect(up).toContain("alter column max_visitors set default 1");
    expect(up).toContain("task_key text not null");
    expect(up).toContain("request_fingerprint text");
    expect(up).toContain("invite_capacity_exceeded");
    expect(up).toContain("pgcrypto_gen_random_bytes_missing");
    expect(up).toContain("usage_overrun");
    expect(up).toContain("return jsonb_build_object('state', 'idempotency')");
    expect(up).toContain("return jsonb_build_object('state', 'guarded')");
    expect(down).not.toContain("drop table");
    expect(down).not.toContain("drop column");
    expect(up).not.toContain("security definer");
  });
});

async function serve(handler: CloudHandler): Promise<{ port: number; close(): Promise<void> }> {
  const { createServer } = await import("node:http");
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server did not listen");
  return {
    port: address.port,
    async close() {
      await handler.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
