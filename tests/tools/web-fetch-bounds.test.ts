import { expect, it, vi } from "vitest";
import { createWebFetchTool } from "../../src/tools/web-fetch.js";

const ONE_MB = 1024 * 1024;
const CHUNK_SIZE = 64 * 1024;

function context(): { runId: string; signal: AbortSignal } {
  return { runId: "run-web-fetch-bounds", signal: new AbortController().signal };
}

function byteStream(total: number): {
  stream: ReadableStream<Uint8Array>;
  stats: { pulled: number; cancelled: boolean };
} {
  const stats = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (stats.pulled >= total) {
        controller.close();
        return;
      }
      const size = Math.min(CHUNK_SIZE, total - stats.pulled);
      stats.pulled += size;
      controller.enqueue(new Uint8Array(size).fill(97));
    },
    cancel() {
      stats.cancelled = true;
    },
  });
  return { stream, stats };
}

it("AC-8: 正文恰好 1 MB 时不是错误", async () => {
  const { stream, stats } = byteStream(ONE_MB);
  const tool = createWebFetchTool({
    fetchImpl: async () =>
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      }),
    resolveHost: async () => ["1.1.1.1"],
    now: () => new Date("2024-05-06T07:08:09.000Z"),
  });

  const result = await tool.execute(
    { url: "https://example.com/exact" },
    context(),
  );

  expect(result.isError).not.toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(stats.cancelled).toBe(false);
  expect(stats.pulled).toBe(ONE_MB);
});

it("AC-8: 正文超过 1 MB 一个字节时中止读取", async () => {
  const { stream, stats } = byteStream(ONE_MB + 1);
  const tool = createWebFetchTool({
    fetchImpl: async () =>
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      }),
    resolveHost: async () => ["1.1.1.1"],
    now: () => new Date("2024-05-06T07:08:09.000Z"),
  });

  const result = await tool.execute(
    { url: "https://example.com/over" },
    context(),
  );

  expect(result.isError).toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(stats.cancelled).toBe(true);
  expect(stats.pulled).toBeGreaterThan(0);
  expect(stats.pulled).toBeLessThanOrEqual(ONE_MB + CHUNK_SIZE);
});

it("AC-11: resolveHost 挂起时超过 timeoutMs 仍返回 isError", async () => {
  vi.useFakeTimers();
  try {
    let fetched = false;
    const tool = createWebFetchTool({
      fetchImpl: async () => {
        fetched = true;
        return new Response("nope", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        });
      },
      resolveHost: () => new Promise(() => undefined),
      now: () => new Date("2024-05-06T07:08:09.000Z"),
    });
    expect(tool.timeoutMs).toBe(15000);

    let settled = false;
    const pending = tool
      .execute({ url: "https://example.com/dns" }, context())
      .then((result) => {
        settled = true;
        return result;
      });

    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(2);
    const result = await pending;
    expect(settled).toBe(true);
    expect(result.isError).toBe(true);
    expect(result.trust).toBe("untrusted");
    expect(fetched).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("AC-11: 响应体读取挂起时超过 timeoutMs 返回 isError 并取消读取", async () => {
  vi.useFakeTimers();
  let cancelled = false;
  try {
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => undefined);
      },
      cancel() {
        cancelled = true;
      },
    });
    const tool = createWebFetchTool({
      fetchImpl: async () =>
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        }),
      resolveHost: async () => ["1.1.1.1"],
      now: () => new Date("2024-05-06T07:08:09.000Z"),
    });

    let settled = false;
    const pending = tool
      .execute({ url: "https://example.com/slow-body" }, context())
      .then((result) => {
        settled = true;
        return result;
      });

    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    expect(cancelled).toBe(false);

    await vi.advanceTimersByTimeAsync(2);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.trust).toBe("untrusted");
    expect(cancelled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
