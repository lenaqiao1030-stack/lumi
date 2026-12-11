import { describe, expect, it } from "vitest";
import { runServe } from "../../src/cli/serve.js";
import { runCli, type CliDeps } from "../../src/cli/run.js";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";

type ListenOpts = {
  host: "127.0.0.1";
  port: number;
  handler: (req: AppRequest) => Promise<AppResponse>;
};

type ServeCliDeps = CliDeps & {
  listen?: (opts: ListenOpts) => Promise<{ close(): Promise<void> }>;
};

const LLM_KEY = "llm-test-key";
const SEARCH_KEY = "search-test-key";

function validEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    LUMI_LLM_API_KEY: LLM_KEY,
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: SEARCH_KEY,
  };
  for (const [key, value] of Object.entries(overrides)) env[key] = value;
  return env;
}

function createDeps(partial: Partial<ServeCliDeps> = {}): ServeCliDeps & { stdoutLines: string[]; stderrLines: string[] } {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const deps: ServeCliDeps = {
    env: validEnv(),
    stdout: (text) => {
      stdoutLines.push(text);
    },
    stderr: (text) => {
      stderrLines.push(text);
    },
    writeTrace: () => {},
    fetchImpl: async () => new Response(""),
    resolveHost: async () => ["127.0.0.1"],
    signal: new AbortController().signal,
    now: () => new Date(2026, 11, 3, 8, 0, 0, 0),
    ...partial,
  };
  if (partial.env !== undefined) deps.env = partial.env;
  if (partial.stdout !== undefined) deps.stdout = partial.stdout;
  if (partial.stderr !== undefined) deps.stderr = partial.stderr;
  return { ...deps, stdoutLines, stderrLines };
}

describe("pnpm lumi serve", () => {
  it("AC-13: 注入 listen 时绑定 127.0.0.1 与端口并打印启动行", async () => {
    let seenHost: string | undefined;
    let seenPort: number | undefined;
    const signal = AbortSignal.abort();
    const harness = createDeps({
      env: validEnv({ LUMI_PORT: "5123" }),
      signal,
      listen: async (opts) => {
        seenHost = opts.host;
        seenPort = opts.port;
        return {
          close: async () => {},
        };
      },
    });
    const code = await runServe(harness);
    expect(code).toBe(0);
    expect(seenHost).toBe("127.0.0.1");
    expect(seenPort).toBe(5123);
    expect(harness.stdoutLines.join("")).toContain("Lumi 已启动:http://127.0.0.1:5123");
    expect(harness.stdoutLines.join("")).toContain("Ctrl+C");
  });

  it("AC-13: 未设置 LUMI_PORT 时默认 4173", async () => {
    let seenPort: number | undefined;
    const harness = createDeps({
      signal: AbortSignal.abort(),
      listen: async (opts) => {
        seenPort = opts.port;
        return { close: async () => {} };
      },
    });
    await runServe(harness);
    expect(seenPort).toBe(4173);
  });

  it("AC-13: LUMI_PORT 非法时退出码 2", async () => {
    expect(await runServe(createDeps({ env: validEnv({ LUMI_PORT: "22" }) }))).toBe(2);
    expect(await runServe(createDeps({ env: validEnv({ LUMI_PORT: "abc" }) }))).toBe(2);
    expect(await runServe(createDeps({ env: validEnv({ LUMI_PORT: "70000" }) }))).toBe(2);
  });

  it("AC-13: pnpm lumi serve extra 报用法错误", async () => {
    const harness = createDeps();
    const code = await runCli(["serve", "extra"], harness);
    expect(code).toBe(2);
    expect(harness.stderrLines.join("")).toContain("用法");
  });

  it("AC-14: rules.json 有不合法项时打印默认值提示并照常启动", async () => {
    const signal = AbortSignal.abort();
    const harness = createDeps({
      signal,
      readFile: (path) => (path === "data/rules.json" ? '{"watch":{"autoMax":"x"}}' : null),
      listen: async () => ({ close: async () => {} }),
    });
    const code = await runServe(harness);
    expect(code).toBe(0);
    expect(harness.stderrLines.join("")).toContain("rules.json 里这些项不合法，已用默认值：watch.autoMax");
    expect(harness.stdoutLines.join("")).toContain("Lumi 已启动");
  });

  it("AC-14: rules.json 不存在时不打印不合法提示", async () => {
    const harness = createDeps({
      signal: AbortSignal.abort(),
      readFile: () => null,
      listen: async () => ({ close: async () => {} }),
    });
    const code = await runServe(harness);
    expect(code).toBe(0);
    expect(harness.stderrLines.join("")).not.toContain("不合法");
  });

  it("AC-13: serve 的 /demo 有快进、跳到下一个到点、回到现在和现在生成早报", async () => {
    const harness = createDeps({
      signal: AbortSignal.abort(),
      listen: async (opts) => {
        const page = await opts.handler({
          method: "GET",
          path: "/demo",
          headers: { host: `127.0.0.1:${opts.port}` },
          body: "",
        });
        expect(page.status).toBe(200);
        expect(page.body).toContain("快进 1 天");
        expect(page.body).toContain("跳到下一个到点");
        expect(page.body).toContain("回到现在");
        expect(page.body).toContain("现在生成早报");
        return { close: async () => {} };
      },
    });
    const code = await runServe(harness);
    expect(code).toBe(0);
  });

  it("AC-13: --help 含 pnpm lumi serve 一行", async () => {
    const harness = createDeps({ env: {} });
    const code = await runCli(["--help"], harness);
    expect(code).toBe(0);
    expect(harness.stdoutLines.join("")).toContain("pnpm lumi serve");
  });
});