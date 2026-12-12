import { describe, expect, it } from "vitest";
import { runServe } from "../../src/cli/serve.js";
import type { CliDeps } from "../../src/cli/run.js";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import { FakeModelClient, textResponse } from "../helpers/fake-model.js";
import { validTodoOutput } from "../helpers/chat-harness.js";
import { hostHeader, originHeader, postForm } from "../server/helpers/harness.js";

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
  return {
    LUMI_LLM_API_KEY: LLM_KEY,
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: SEARCH_KEY,
    ...overrides,
  };
}

function createDeps(partial: Partial<ServeCliDeps> = {}): ServeCliDeps & {
  stdoutLines: string[];
  stderrLines: string[];
  written: Map<string, string>;
} {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const written = new Map<string, string>();
  const deps: ServeCliDeps = {
    env: validEnv(),
    stdout: (text) => {
      stdoutLines.push(text);
    },
    stderr: (text) => {
      stderrLines.push(text);
    },
    writeTrace: () => {},
    writeFile: (path, content) => {
      written.set(path, content);
    },
    fetchImpl: async () => new Response(""),
    resolveHost: async () => ["127.0.0.1"],
    signal: new AbortController().signal,
    now: () => new Date(2026, 11, 12, 8, 0, 0, 0),
    ...partial,
  };
  return { ...deps, stdoutLines, stderrLines, written };
}

function csrfFrom(html: string): string {
  const token = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
  if (token === undefined || token.length === 0) throw new Error("页面没有 csrf");
  return token;
}

function freshNonce(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let index = 0; index < 12; index += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)] ?? "a";
  }
  return out;
}

describe("pnpm lumi serve chat", () => {
  it("AC-28: 环境变量齐全时写入 chat Job 的 trace 文件", async () => {
    let handler!: (req: AppRequest) => Promise<AppResponse>;
    const ac = new AbortController();
    const harness = createDeps({
      signal: ac.signal,
      model: new FakeModelClient([textResponse(JSON.stringify(validTodoOutput()))]),
      listen: async (opts) => {
        handler = opts.handler;
        setTimeout(async () => {
          const form = await handler({
            method: "GET",
            path: "/chat",
            headers: { host: hostHeader(opts.port) },
            body: "",
          });
          const csrf = csrfFrom(form.body);
          await handler(
            postForm(
              "/chat",
              { text: "测试对话", csrf, nonce: freshNonce() },
              { host: hostHeader(opts.port), origin: originHeader(opts.port) },
              opts.port,
            ),
          );
          await new Promise((resolve) => {
            setTimeout(resolve, 1800);
          });
          ac.abort();
        }, 20);
        return { close: async () => {} };
      },
    });
    const code = await runServe(harness);
    expect(code).toBe(0);
    const tracePaths = [...harness.written.keys()].filter((path) => /^data\/traces\/j_[a-z0-9]{12}\.jsonl$/.test(path));
    expect(tracePaths.length).toBeGreaterThan(0);
  });

  it("AC-28: 环境变量不全时仍启动并在对话流程后显示卡住话术", async () => {
    let handler!: (req: AppRequest) => Promise<AppResponse>;
    const ac = new AbortController();
    const harness = createDeps({
      env: validEnv({ LUMI_LLM_API_KEY: undefined }),
      signal: ac.signal,
      listen: async (opts) => {
        handler = opts.handler;
        setTimeout(async () => {
          const form = await handler({
            method: "GET",
            path: "/chat",
            headers: { host: hostHeader(opts.port) },
            body: "",
          });
          const csrf = csrfFrom(form.body);
          await handler(
            postForm(
              "/chat",
              { text: "说不通的话", csrf, nonce: freshNonce() },
              { host: hostHeader(opts.port), origin: originHeader(opts.port) },
              opts.port,
            ),
          );
          await new Promise((resolve) => {
            setTimeout(resolve, 1800);
          });
          const page = await handler({
            method: "GET",
            path: "/chat",
            headers: { host: hostHeader(opts.port) },
            body: "",
          });
          expect(page.body).toContain("这句我没想明白，卡住了。");
          ac.abort();
        }, 20);
        return { close: async () => {} };
      },
    });
    const code = await runServe(harness);
    expect(code).toBe(0);
    expect(harness.stdoutLines.join("")).toContain("Lumi 已启动");
    expect(harness.stderrLines.join("").length).toBeGreaterThan(0);
  });
});