import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CheckJobInput, CheckRun } from "../../src/assistant/check.js";
import type { CliDeps } from "../../src/cli/run.js";
import { forwardRunCheck, runServe } from "../../src/cli/serve.js";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import type { Job, Run } from "../../src/schemas/index.js";
import { makeActiveWatch } from "../helpers/watch-check-harness.js";
import { hostHeader, postForm } from "../server/helpers/harness.js";

type ListenOpts = {
  host: "127.0.0.1";
  port: number;
  handler: (req: AppRequest) => Promise<AppResponse>;
};

type ProgressHooks = {
  onProgress?: (progress: { stage: "search" | "write" | "verify"; pagesRead: number }) => void;
};

type ServeCliDeps = CliDeps & {
  listen?: (opts: ListenOpts) => Promise<{ close(): Promise<void> }>;
  runCheck?: (input: CheckJobInput, hooks?: ProgressHooks) => Promise<CheckRun>;
};

const OK: CheckRun = {
  ok: true,
  output: { outcome: "no_change", timeChange: null, body: null },
  sources: [],
  tokens: 1,
};

const INPUT: CheckJobInput = {
  jobId: "j_progress0001",
  query: "Northwind 招聘页",
  today: "2026-12-16",
  target: null,
};

function validEnv(): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: "llm-test-key",
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: "search-test-key",
  };
}

function createDeps(partial: Partial<ServeCliDeps> = {}): ServeCliDeps {
  return {
    env: validEnv(),
    stdout: () => {},
    stderr: () => {},
    writeTrace: () => {},
    writeFile: () => {},
    fetchImpl: async () => new Response(""),
    resolveHost: async () => ["127.0.0.1"],
    signal: new AbortController().signal,
    now: () => new Date(2026, 11, 15, 8, 0, 0),
    ...partial,
  };
}

function seedServeData(): void {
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
}

function csrfFrom(html: string): string {
  const token = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
  if (token === undefined || token.length === 0) throw new Error("页面没有 csrf");
  return token;
}

describe("serve check progress", () => {
  beforeEach(() => {
    seedServeData();
  });

  afterEach(() => {
    rmSync("data", { recursive: true, force: true });
  });

  it("AC-5: hooks 原样传给注入的 runCheck；不传时第二个参数为 undefined，检查照常完成", async () => {
    const hooks: ProgressHooks = { onProgress() {} };
    let seen: unknown = "missing";
    const injected = async (_input: CheckJobInput, next?: ProgressHooks): Promise<CheckRun> => {
      seen = next;
      return OK;
    };
    const withHooks = await forwardRunCheck(injected, injected, INPUT, hooks);
    expect(seen).toBe(hooks);
    expect(withHooks).toEqual(OK);

    const without = await forwardRunCheck(injected, injected, INPUT);
    expect(seen).toBeUndefined();
    expect(without.ok).toBe(true);

    let pipelineProgress: unknown = "missing";
    const pipeline = async (_input: CheckJobInput, next?: ProgressHooks): Promise<CheckRun> => {
      pipelineProgress = next?.onProgress;
      return OK;
    };
    const progress = () => {};
    await forwardRunCheck(undefined, pipeline, INPUT, { onProgress: progress });
    expect(pipelineProgress).toBe(progress);
    await forwardRunCheck(undefined, pipeline, INPUT);
    expect(pipelineProgress).toBeUndefined();
  });

  it("AC-5: serve 开始检查时假 runCheck 收到 hooks，进度写入且检查完成", async () => {
    const ac = new AbortController();
    let seen: ProgressHooks | undefined;
    const harness = createDeps({
      signal: ac.signal,
      runCheck: async (_input, hooks) => {
        seen = hooks;
        hooks?.onProgress?.({ stage: "search", pagesRead: 2 });
        return OK;
      },
      listen: async (opts) => {
        const demo = await opts.handler({
          method: "GET",
          path: "/demo",
          headers: { host: hostHeader(opts.port) },
          body: "",
        });
        const csrf = csrfFrom(demo.body);
        const post = (nonce: string) =>
          opts.handler(
            postForm(
              "/clock",
              { action: "next_due", ret: "/demo", csrf, nonce },
              { host: hostHeader(opts.port), origin: `http://127.0.0.1:${opts.port}` },
              opts.port,
            ),
          );
        await post("nxt123456789");
        await post("nxt223456789");
        setTimeout(() => ac.abort(), 1000);
        return { close: async () => {} };
      },
    });
    const code = await runServe(harness);
    expect(code).toBe(0);
    expect(typeof seen?.onProgress).toBe("function");
    const jobs = JSON.parse(readFileSync("data/jobs.json", "utf8")) as { items: Job[] };
    const check = jobs.items.find((item) => item.kind === "check");
    expect(check?.progress.pagesRead).toBe(2);
    const runs = JSON.parse(readFileSync("data/runs.json", "utf8")) as { items: Run[] };
    expect(runs.items.some((item) => item.status === "ok" && item.jobId === check?.id)).toBe(true);
  });
});
