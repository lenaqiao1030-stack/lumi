import { describe, expect, it } from "vitest";
import type { CliDeps } from "../../src/cli/run.js";
import { runServe } from "../../src/cli/serve.js";
import { todosFileSchema } from "../../src/schemas/index.js";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import { createFileStore } from "../../src/store/index.js";
import { makeTodo } from "../helpers/chat-harness.js";
import { createMemoryFs } from "../helpers/demo-memory-fs.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { hostHeader } from "../server/helpers/harness.js";

const ID = "t_undo00000001";

describe("P-45 撤销快照放在哪里", () => {
  it("AC-12: 真实版默认只放内存:删掉一条再撤销,数据里都没有 undo 文件", async () => {
    const { fs, files } = createMemoryFs();
    const store = createFileStore("data", fs);
    store.write("todos", todosFileSchema, { version: 1, items: [makeTodo({ id: ID, title: "整理笔记" })] });
    const stop = new AbortController();
    let started: (handler: (req: AppRequest) => Promise<AppResponse>) => void = () => {};
    const ready = new Promise<(req: AppRequest) => Promise<AppResponse>>((resolve) => {
      started = resolve;
    });
    const deps: CliDeps = {
      env: { LUMI_LLM_API_KEY: "llm-test-key", LUMI_LLM_MODEL: "kimi-test", LUMI_SEARCH_API_KEY: "search-test-key", LUMI_PORT: "4173" },
      stdout: () => {},
      stderr: () => {},
      writeTrace: () => {},
      fetchImpl: async () => new Response(""),
      resolveHost: async () => ["127.0.0.1"],
      signal: stop.signal,
      now: () => new Date(2026, 11, 21, 16, 0, 0, 0),
      model: new FakeModelClient([]),
      store,
      listen: async ({ handler }) => {
        started(handler);
        return { close: async () => {} };
      },
    };
    const running = runServe(deps);
    const handler = await ready;
    const headers = { host: hostHeader(4173) };
    const page = await handler({ method: "GET", path: "/", headers, body: "" });
    const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)?.[1] ?? "";
    const post = (path: string, nonce: string) =>
      handler({
        method: "POST",
        path,
        headers: { ...headers, origin: `http://${hostHeader(4173)}`, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ csrf, nonce, ret: "/" }).toString(),
      });
    const status = () => store.read("todos", todosFileSchema, { version: 1, items: [] }).items[0]?.status;
    const saved = () => [...files.keys()].filter((name) => name.includes("undo"));

    const removed = await post(`/todos/${ID}/delete`, "undotap00001");
    expect(status()).toBe("deleted");
    expect(saved()).toEqual([]);
    await post(`/undo/${/undo=(u_[a-z0-9]{12})/.exec(removed.headers.location ?? "")?.[1] ?? ""}`, "undotap00002");
    expect(status()).toBe("open");
    expect(saved()).toEqual([]);

    stop.abort();
    expect(await running).toBe(0);
  });
});
