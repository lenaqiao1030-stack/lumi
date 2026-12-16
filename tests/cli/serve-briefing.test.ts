import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { runServe } from "../../src/cli/serve.js";
import type { CliDeps } from "../../src/cli/run.js";
import { localDate } from "../../src/pa/index.js";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import { hostHeader, postForm } from "../server/helpers/harness.js";

function csrfFrom(html: string): string {
  const token = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
  if (token === undefined || token.length === 0) throw new Error("页面没有 csrf");
  return token;
}

function createDeps(now: () => Date, signal: AbortSignal): CliDeps & { fetches: { count: number } } {
  const fetches = { count: 0 };
  return {
    fetches,
    env: {},
    stdout: () => {},
    stderr: () => {},
    writeTrace: () => {},
    fetchImpl: async () => {
      fetches.count += 1;
      return new Response("");
    },
    resolveHost: async () => ["127.0.0.1"],
    signal,
    now,
    listen: async () => ({ close: async () => {} }),
  };
}

describe("serve briefing timer", () => {
  afterEach(() => {
    rmSync("data", { recursive: true, force: true });
  });

  it("AC-5: 扫描器到点来源含 briefingSource,跨过 08:00 会生成;演示快进和跳到下一个到点不调 runBriefingJob", async () => {
    const source = readFileSync("src/cli/serve.ts", "utf8");
    expect(source).toContain("sources: [...TIMER_SOURCES, briefingSource]");
    expect(source).toMatch(/clockDrive:\s*\{[\s\S]*?sources:\s*TIMER_SOURCES/);

    mkdirSync("data", { recursive: true });
    writeFileSync("data/rules.json", JSON.stringify({ timers: { scanSeconds: 1 } }));
    const scanned = await scanPastEight();
    expect(scanned.fetches).toBe(0);
    expect(scanned.items).toHaveLength(1);
    expect(scanned.items[0]).toMatchObject({ date: "2026-12-16", reportId: null });

    rmSync("data", { recursive: true, force: true });
    const skipped = await fastForwardPastEight();
    expect(skipped.fetches).toBe(0);
    expect(skipped.briefingDue).toBe(false);
    expect(skipped.briefingCount).toBe(0);
    expect(skipped.crossed).toBe(true);
    expect(skipped.actions).toEqual(["next_due", "plus_day"]);
  });
});

async function scanPastEight(): Promise<{
  fetches: number;
  items: { date: string; reportId: string | null }[];
}> {
  let current = new Date(2026, 11, 16, 7, 59, 0, 0);
  const ac = new AbortController();
  const safety = setTimeout(() => ac.abort(), 8000);
  const harness = createDeps(() => current, ac.signal);
  harness.listen = async () => {
    setTimeout(() => {
      current = new Date(2026, 11, 16, 8, 0, 1, 0);
    }, 50);
    setTimeout(() => ac.abort(), 4000);
    return { close: async () => {} };
  };
  try {
    expect(await runServe(harness)).toBe(0);
  } finally {
    clearTimeout(safety);
  }
  const briefings = JSON.parse(readFileSync("data/briefings.json", "utf8")) as {
    items: { date: string; reportId: string | null }[];
  };
  return { fetches: harness.fetches.count, items: briefings.items };
}

async function fastForwardPastEight(): Promise<{
  fetches: number;
  briefingDue: boolean;
  briefingCount: number;
  crossed: boolean;
  actions: string[];
}> {
  const ac = new AbortController();
  const safety = setTimeout(() => ac.abort(), 8000);
  const started = new Date(2026, 11, 16, 7, 0, 0, 0);
  const harness = createDeps(() => started, ac.signal);
  harness.listen = async (opts) => {
    setTimeout(() => {
      void drive(opts.handler, opts.port).then(
        () => ac.abort(),
        () => ac.abort(),
      );
    }, 100);
    return { close: async () => {} };
  };
  try {
    expect(await runServe(harness)).toBe(0);
  } finally {
    clearTimeout(safety);
  }
  const events = JSON.parse(readFileSync("data/events.json", "utf8")) as {
    items: { type: string; payload: { kind?: string; action?: string } }[];
  };
  const clock = JSON.parse(readFileSync("data/clock.json", "utf8")) as { offsetMs: number };
  let briefingCount = 0;
  try {
    const briefings = JSON.parse(readFileSync("data/briefings.json", "utf8")) as { items: unknown[] };
    briefingCount = briefings.items.length;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const actions = events.items
    .filter((item) => item.type === "clock")
    .map((item) => item.payload.action ?? "");
  expect(localDate(new Date(started.getTime() + clock.offsetMs))).toBe("2026-12-17");
  return {
    fetches: harness.fetches.count,
    briefingDue: events.items.some((item) => item.type === "timer_due" && item.payload.kind === "briefing"),
    briefingCount,
    crossed: clock.offsetMs > 24 * 60 * 60 * 1000,
    actions,
  };
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

async function drive(handler: (req: AppRequest) => Promise<AppResponse>, port: number): Promise<void> {
  const demo = await handler({
    method: "GET",
    path: "/demo",
    headers: { host: hostHeader(port) },
    body: "",
  });
  const csrf = csrfFrom(demo.body);
  const next = await handler(
    postForm("/clock", { action: "next_due", ret: "/demo", csrf, nonce: "due123456789" }, {}, port),
  );
  expect(next.status).toBe(303);
  const day = await handler(
    postForm("/clock", { action: "plus_day", ret: "/demo", csrf, nonce: "day123456789" }, {}, port),
  );
  expect(day.status).toBe(303);
  await new Promise((resolve) => setTimeout(resolve, 300));
}
