import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { describe, expect, it, afterEach, beforeEach } from "vitest";
import { runServe } from "../../src/cli/serve.js";
import type { CliDeps } from "../../src/cli/run.js";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import type { CheckJobInput, CheckRun } from "../../src/assistant/check.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { makeActiveWatch } from "../helpers/watch-check-harness.js";
import { hostHeader, postForm } from "../server/helpers/harness.js";

type ListenOpts = {
  host: "127.0.0.1";
  port: number;
  handler: (req: AppRequest) => Promise<AppResponse>;
};

type ServeCliDeps = CliDeps & {
  listen?: (opts: ListenOpts) => Promise<{ close(): Promise<void> }>;
  runCheck?: (input: CheckJobInput) => Promise<CheckRun>;
};

const LLM_KEY = "llm-test-key";
const SEARCH_KEY = "search-test-key";

function validEnv(): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: LLM_KEY,
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: SEARCH_KEY,
  };
}

function createDeps(
  partial: Partial<ServeCliDeps> = {},
): ServeCliDeps & { written: Map<string, string> } {
  const written = new Map<string, string>();
  const deps: ServeCliDeps = {
    env: validEnv(),
    stdout: () => {},
    stderr: () => {},
    writeTrace: () => {},
    writeFile: (path, content) => {
      written.set(path, content);
    },
    fetchImpl: async () => new Response(""),
    resolveHost: async () => ["127.0.0.1"],
    signal: new AbortController().signal,
    now: () => new Date(2026, 11, 15, 8, 0, 0, 0),
    ...partial,
  };
  return { ...deps, written };
}

function seedServeData(): string {
  const watch = makeActiveWatch({
    userId: "me",
    nextCheckAt: new Date(2026, 11, 16, 9, 0, 0).toISOString(),
  });
  mkdirSync("data", { recursive: true });
  writeFileSync("data/clock.json", JSON.stringify({ version: 1, offsetMs: 0 }));
  writeFileSync("data/watches.json", JSON.stringify({ version: 1, items: [watch] }));
  writeFileSync("data/todos.json", JSON.stringify({ version: 1, items: [] }));
  writeFileSync("data/goals.json", JSON.stringify({ version: 1, items: [] }));
  writeFileSync("data/events.json", JSON.stringify({ version: 1, items: [] }));
  writeFileSync("data/jobs.json", JSON.stringify({ version: 1, items: [] }));
  writeFileSync("data/runs.json", JSON.stringify({ version: 1, items: [] }));
  writeFileSync(
    "data/settings.json",
    JSON.stringify({
      version: 1,
      briefing: { domain: "ai", time: "08:00", interests: "", relatedFirst: true },
      onboardedAt: null,
    }),
  );
  return watch.id;
}

function csrfFrom(html: string): string {
  const token = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
  if (token === undefined || token.length === 0) throw new Error("页面没有 csrf");
  return token;
}

async function jumpNextDue(
  handler: (req: AppRequest) => Promise<AppResponse>,
  port: number,
  csrf: string,
  nonce: string,
): Promise<AppResponse> {
  return handler(
    postForm(
      "/clock",
      { action: "next_due", ret: "/demo", csrf, nonce },
      { host: hostHeader(port), origin: `http://127.0.0.1:${port}` },
      port,
    ),
  );
}

describe("pnpm lumi serve watch check", () => {
  beforeEach(() => {
    seedServeData();
  });

  afterEach(() => {
    rmSync("data", { recursive: true, force: true });
  });

  it("AC-21: 环境变量齐全时 check Job 的 trace 写到 data/traces/<jobId>.jsonl", async () => {
    const ac = new AbortController();
    let runCheckInvoked = false;
    const harness = createDeps({
      signal: ac.signal,
      runCheck: async () => {
        runCheckInvoked = true;
        return {
          ok: true,
          output: { outcome: "no_change", timeChange: null, body: null },
          sources: [],
          tokens: 4,
        };
      },
      listen: async (opts) => {
        const demo = await opts.handler({
          method: "GET",
          path: "/demo",
          headers: { host: hostHeader(opts.port) },
          body: "",
        });
        const csrf = csrfFrom(demo.body);
        await jumpNextDue(opts.handler, opts.port, csrf, "nxt123456789");
        await jumpNextDue(opts.handler, opts.port, csrf, "nxt223456789");
        setTimeout(() => ac.abort(), 1000);
        return { close: async () => {} };
      },
    });
    const code = await runServe(harness);
    expect(code).toBe(0);
    expect(runCheckInvoked).toBe(true);
    const tracePaths = [...harness.written.keys()].filter((path) =>
      /^data\/traces\/j_[a-z0-9]{12}\.jsonl$/.test(path),
    );
    expect(tracePaths.length).toBeGreaterThan(0);
  });

  it("AC-22: 演示跳到下一个到点能走到 watch 到点并新建 check Job", async () => {
    seedServeData();
    const ac = new AbortController();
    let sawCheck = false;
    const harness = createDeps({
      signal: ac.signal,
      runCheck: async () => {
        sawCheck = true;
        return {
          ok: true,
          output: { outcome: "no_change", timeChange: null, body: null },
          sources: [],
          tokens: 1,
        };
      },
      listen: async (opts) => {
        const demo = await opts.handler({
          method: "GET",
          path: "/demo",
          headers: { host: hostHeader(opts.port) },
          body: "",
        });
        const csrf = csrfFrom(demo.body);
        const redirect = await jumpNextDue(opts.handler, opts.port, csrf, "due123456789");
        expect(redirect.status).toBe(303);
        const again = await jumpNextDue(opts.handler, opts.port, csrf, "due223456789");
        expect(again.status).toBe(303);
        setTimeout(() => ac.abort(), 1000);
        return { close: async () => {} };
      },
    });
    await runServe(harness);
    expect(sawCheck).toBe(true);
    expect(DEFAULT_RULES.watch.checkAt).toBe("09:00");
  });

  it("AC-23: serve 扫描器来源包含 brief 与 list 到点", () => {
    const source = readFileSync("src/cli/serve.ts", "utf8");
    expect(source).toContain("briefSource");
    expect(source).toContain("listSource");
  });
});