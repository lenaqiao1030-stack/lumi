import { describe, expect, it } from "vitest";
import { ModelConfigError } from "../../src/model/openai-compatible.js";
import { isCallNotSent } from "../../src/billing/call-boundary.js";
import { createWebSearchTool } from "../../src/tools/web-search.js";
import { SearchHttpError, createKimiSearchProvider } from "../../src/tools/kimi-search.js";
import {
  createRecordingFetch,
  jsonResponse,
  parseJsonBody,
  requestUrl,
  textResponseBody,
} from "../model/fetch-recording.js";
import { TEST_API_KEY } from "../model/openai-fixtures.js";

const SEARCH_BASE = "https://api.moonshot.ai/v1";

function searchProvider(
  handler: Parameters<typeof createRecordingFetch>[0],
  overrides?: Partial<{ baseUrl: string; apiKey: string }>,
) {
  const { fetchImpl, calls } = createRecordingFetch(handler);
  const provider = createKimiSearchProvider({
    baseUrl: overrides?.baseUrl ?? SEARCH_BASE,
    apiKey: overrides?.apiKey ?? TEST_API_KEY,
    fetchImpl,
  });
  return { provider, calls };
}

describe("createKimiSearchProvider", () => {
  it("P-43 AC-14: 本地搜索参数失败在 fetch 前标记未出网", async () => {
    const { provider, calls } = searchProvider(() => jsonResponse(200, { search_results: [] }));
    let caught: unknown;
    try {
      await provider.search("q", { maxResults: 0, signal: new AbortController().signal });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ModelConfigError);
    expect(isCallNotSent(caught)).toBe(true);
    expect(calls).toHaveLength(0);
  });
  it("AC-11: 搜索请求 URL、请求头与请求体字段按 3.3", async () => {
    const signal = new AbortController().signal;
    const { provider, calls } = searchProvider(() =>
      jsonResponse(200, { search_results: [] }),
    );

    await provider.search("lumi agent", { maxResults: 4, signal });

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.init?.method).toBe("POST");
    expect(requestUrl(call?.input ?? "")).toBe(`${SEARCH_BASE}/tools/search`);
    const headers = new Headers(call?.init?.headers);
    expect(headers.get("Authorization")).toBe(`Bearer ${TEST_API_KEY}`);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(call?.init?.signal).toBe(signal);
    const body = parseJsonBody(call?.init) as Record<string, unknown>;
    expect(body).toEqual({
      text_query: "lumi agent",
      limit: 4,
      timeout_seconds: 10,
      include_content: false,
    });
  });

  it("AC-12: 搜索响应映射 title/url/snippet，空字段按空字符串，date 与 site_name 映射可选字段", async () => {
    const { provider } = searchProvider(() =>
      jsonResponse(200, {
        search_results: [
          {
            title: "Alpha",
            url: "https://alpha.test/a",
            snippet: "snippet-a",
            date: "2024-11-01",
            site_name: "AlphaSite",
          },
          {
            snippet: "only snippet",
            url: "https://beta.test/b",
          },
        ],
      }),
    );

    const hits = await provider.search("q", { maxResults: 5, signal: new AbortController().signal });

    expect(hits).toEqual([
      {
        title: "Alpha",
        url: "https://alpha.test/a",
        snippet: "snippet-a",
        publishedAt: "2024-11-01",
        source: "AlphaSite",
      },
      {
        title: "",
        url: "https://beta.test/b",
        snippet: "only snippet",
      },
    ]);
  });

  it("AC-12: url 为空的条目被丢弃，空数组时返回空数组", async () => {
    const { provider } = searchProvider(() =>
      jsonResponse(200, {
        search_results: [
          { title: "no url", url: "", snippet: "x" },
          { title: "valid", url: "https://ok.test/", snippet: "y" },
        ],
      }),
    );

    const hits = await provider.search("q", { maxResults: 5, signal: new AbortController().signal });
    expect(hits).toEqual([
      { title: "valid", url: "https://ok.test/", snippet: "y" },
    ]);

    const { provider: emptyProvider } = searchProvider(() =>
      jsonResponse(200, { search_results: [] }),
    );
    const empty = await emptyProvider.search("q", {
      maxResults: 5,
      signal: new AbortController().signal,
    });
    expect(empty).toEqual([]);
  });

  it("AC-13: HTTP 非 2xx 与结构不符抛 SearchHttpError 且错误信息不含 apiKey", async () => {
    const { provider } = searchProvider(() =>
      jsonResponse(503, { error: { type: "overloaded", message: TEST_API_KEY } }),
    );

    try {
      await provider.search("q", { maxResults: 3, signal: new AbortController().signal });
      throw new Error("expected SearchHttpError");
    } catch (error) {
      expect(error).toBeInstanceOf(SearchHttpError);
      expect((error as SearchHttpError).status).toBe(503);
      expect((error as SearchHttpError).message).not.toContain(TEST_API_KEY);
      expect((error as SearchHttpError).message).toContain("***");
    }

    const { provider: badShape } = searchProvider(() =>
      jsonResponse(200, { search_results: "not-array" }),
    );
    await expect(
      badShape.search("q", { maxResults: 3, signal: new AbortController().signal }),
    ).rejects.toBeInstanceOf(SearchHttpError);
  });

  it("AC-13: 网络错误包装为 status 0 的 SearchHttpError 且密钥脱敏", async () => {
    const { provider } = searchProvider(async () => {
      throw new Error(`search socket error ${TEST_API_KEY}`);
    });

    try {
      await provider.search("q", { maxResults: 3, signal: new AbortController().signal });
      throw new Error("expected SearchHttpError");
    } catch (error) {
      expect(error).toBeInstanceOf(SearchHttpError);
      expect((error as SearchHttpError).status).toBe(0);
      expect((error as SearchHttpError).message).not.toContain(TEST_API_KEY);
      expect((error as SearchHttpError).message).toContain("***");
    }
  });

  it("AC-13: signal 已 abort 时原样抛出 fetchImpl 的错误", async () => {
    const reason = new Error("search aborted");
    const controller = new AbortController();
    controller.abort(reason);
    const { provider } = searchProvider(async () => {
      throw reason;
    });

    await expect(
      provider.search("q", { maxResults: 3, signal: controller.signal }),
    ).rejects.toBe(reason);
  });

  it("AC-13: 创建配置非法时抛 ModelConfigError", () => {
    const { fetchImpl } = createRecordingFetch(() =>
      jsonResponse(200, { search_results: [] }),
    );
    expect(() =>
      createKimiSearchProvider({
        baseUrl: "http://bad.example/v1",
        apiKey: TEST_API_KEY,
        fetchImpl,
      }),
    ).toThrow(ModelConfigError);
    expect(() =>
      createKimiSearchProvider({
        baseUrl: SEARCH_BASE,
        apiKey: "",
        fetchImpl,
      }),
    ).toThrow(ModelConfigError);
  });

  it("AC-13: 接入 createWebSearchTool 后搜索失败且 isError 为真", async () => {
    const { provider } = searchProvider(() =>
      textResponseBody(502, "upstream fail"),
    );
    const tool = createWebSearchTool(provider);
    const result = await tool.execute(
      { query: "lumi", maxResults: 3 },
      { runId: "run-search-fail", signal: new AbortController().signal },
    );

    expect(result.isError).toBe(true);
    expect(result.content).toContain("搜索失败");
    expect(result.trust).toBe("untrusted");
  });
});
