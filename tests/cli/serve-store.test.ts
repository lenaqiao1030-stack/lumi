import { describe, expect, it } from "vitest";
import { runServe } from "../../src/cli/serve.js";
import type { CliDeps } from "../../src/cli/run.js";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import { todosFileSchema } from "../../src/schemas/index.js";
import { createFileStore, type Store } from "../../src/store/index.js";
import { FakeModelClient, textResponse } from "../helpers/fake-model.js";
import { createMemoryFs } from "../helpers/demo-memory-fs.js";
import { hostHeader } from "../server/helpers/harness.js";

type ListenOpts = {
  host: "127.0.0.1";
  port: number;
  handler: (req: AppRequest) => Promise<AppResponse>;
};

type ServeCliDeps = CliDeps & {
  store?: Store;
  listen?: (opts: ListenOpts) => Promise<{ close(): Promise<void> }>;
};

const LLM_KEY = "llm-test-key";
const SEARCH_KEY = "search-test-key";
const ISO = "2026-12-21T08:00:00.000Z";

function validEnv(): Record<string, string | undefined> {
  return {
    LUMI_LLM_API_KEY: LLM_KEY,
    LUMI_LLM_MODEL: "kimi-test",
    LUMI_SEARCH_API_KEY: SEARCH_KEY,
    LUMI_PORT: "4173",
  };
}

describe("runServe 注入 store", () => {
  it("AC-3: 传入 store 时 GET / 显示内存里的进行中待办", async () => {
    const { fs } = createMemoryFs();
    const store = createFileStore("data", fs);
    store.write("todos", todosFileSchema, {
      version: 1,
      items: [
        {
          id: "t_ac3testtodo1",
          userId: "me",
          title: "AC3 测试待办",
          kind: "once",
          date: "2026-12-28",
          time: null,
          remind: "none",
          repeat: null,
          repeatLog: null,
          goalId: null,
          order: 0,
          status: "open",
          doneAt: null,
          deletedAt: null,
          lastTouchedAt: ISO,
          trimAsked: false,
          sourceMessageId: null,
          createdAt: ISO,
        },
      ],
    });

    let handler!: (req: AppRequest) => Promise<AppResponse>;
    const harness: ServeCliDeps = {
      env: validEnv(),
      stdout: () => {},
      stderr: () => {},
      writeTrace: () => {},
      fetchImpl: async () => new Response(""),
      resolveHost: async () => ["127.0.0.1"],
      signal: AbortSignal.abort(),
      now: () => new Date(2026, 11, 21, 16, 0, 0, 0),
      model: new FakeModelClient([textResponse('{"reply":"好","intent":"answer","card":null}')]),
      store,
      listen: async (opts) => {
        handler = opts.handler;
        return { close: async () => {} };
      },
    };

    const code = await runServe(harness);
    expect(code).toBe(0);
    const page = await handler({
      method: "GET",
      path: "/",
      headers: { host: hostHeader(4173) },
      body: "",
    });
    expect(page.body).toContain("AC3 测试待办");
  });
});