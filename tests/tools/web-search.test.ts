import { expect, it } from "vitest";
import { createWebSearchTool } from "../../src/tools/web-search.js";
import type { SearchHit } from "../../src/tools/search-provider.js";
import { FakeSearchProvider } from "../helpers/fake-search-provider.js";

const SECRET = "sk-live-SECRETVALUE";

function context(): { runId: string; signal: AbortSignal } {
  return { runId: "run-web-search", signal: new AbortController().signal };
}

it("AC-1: 工具定义为 sideEffect read 且 timeoutMs 为 15000", () => {
  const tool = createWebSearchTool(new FakeSearchProvider(() => []));

  expect(tool.name).toBe("web_search");
  expect(tool.sideEffect).toBe("read");
  expect(tool.timeoutMs).toBe(15000);
  expect(typeof tool.description).toBe("string");
});

it("AC-1: inputSchema 拒绝空 query、超长 query 与越界 maxResults", () => {
  const provider = new FakeSearchProvider(() => []);
  const tool = createWebSearchTool(provider);
  const rejected: unknown[] = [
    { query: "" },
    {},
    { query: "a".repeat(201) },
    { query: "q", maxResults: 0 },
    { query: "q", maxResults: 11 },
    { query: "q", maxResults: -1 },
    { query: "q", maxResults: 1.5 },
  ];

  for (const input of rejected) {
    expect(tool.inputSchema.safeParse(input).success).toBe(false);
  }
  expect(provider.calls).toHaveLength(0);
});

it("AC-1: inputSchema 接受 1 到 200 字符的 query，maxResults 为 1 到 10，省略时默认为 5", () => {
  const tool = createWebSearchTool(new FakeSearchProvider(() => []));
  const accepted: { input: unknown; maxResults: number }[] = [
    { input: { query: "a" }, maxResults: 5 },
    { input: { query: "a".repeat(200) }, maxResults: 5 },
    { input: { query: "q", maxResults: 1 }, maxResults: 1 },
    { input: { query: "q", maxResults: 10 }, maxResults: 10 },
    { input: { query: "q" }, maxResults: 5 },
  ];

  for (const { input, maxResults } of accepted) {
    const parsed = tool.inputSchema.safeParse(input);
    expect(parsed.success).toBe(true);
    if (!parsed.success) {
      throw new Error("expected input to parse");
    }
    expect(parsed.data.maxResults).toBe(maxResults);
    expect(parsed.data.query.length).toBeGreaterThan(0);
    expect(parsed.data.query.length).toBeLessThanOrEqual(200);
  }
});

it("AC-2: 调用 provider 并把结果格式化为带编号的文本且 trust 为 untrusted", async () => {
  const hits: SearchHit[] = [
    {
      title: "Alpha Title",
      url: "https://alpha.example/a",
      snippet: "Alpha snippet",
    },
    {
      title: "Beta Title",
      url: "https://beta.example/b",
      snippet: "Beta snippet",
      publishedAt: "2024-01-01",
      source: "Example Source",
    },
  ];
  const provider = new FakeSearchProvider(() => hits);
  const tool = createWebSearchTool(provider);
  const signal = new AbortController().signal;

  const result = await tool.execute(
    { query: "lumi news", maxResults: 2 },
    { runId: "run-ac2", signal },
  );

  expect(provider.calls).toHaveLength(1);
  expect(provider.calls[0]?.query).toBe("lumi news");
  expect(provider.calls[0]?.maxResults).toBe(2);
  expect(provider.calls[0]?.signal).toBeInstanceOf(AbortSignal);
  expect(result.trust).toBe("untrusted");
  expect(result.isError).not.toBe(true);

  const numbered = (n: number): number =>
    result.content.search(
      new RegExp(`(?:^|\\n)\\s*(?:${n}[.)、]|\\[${n}\\])`),
    );
  const first = numbered(1);
  const second = numbered(2);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(second).toBeGreaterThan(first);
  expect(result.content.indexOf("Alpha Title")).toBeLessThan(
    result.content.indexOf("Beta Title"),
  );
  expect(result.content).toContain("https://alpha.example/a");
  expect(result.content).toContain("Alpha snippet");
  expect(result.content).toContain("https://beta.example/b");
  expect(result.content).toContain("Beta snippet");
});

it("AC-2: 省略 maxResults 时以默认值 5 调用 provider", async () => {
  const provider = new FakeSearchProvider(() => [
    {
      title: "Only Title",
      url: "https://only.example/",
      snippet: "Only snippet",
    },
  ]);
  const tool = createWebSearchTool(provider);
  const parsed = tool.inputSchema.safeParse({ query: "lumi" });
  expect(parsed.success).toBe(true);
  if (!parsed.success) {
    throw new Error("expected query to parse");
  }

  const result = await tool.execute(parsed.data, context());

  expect(provider.calls[0]?.maxResults).toBe(5);
  expect(result.trust).toBe("untrusted");
  expect(result.isError).not.toBe(true);
});

it("AC-3: provider 抛错时返回 isError 且错误信息不含堆栈与密钥", async () => {
  const error = new Error(`provider failed ${SECRET}`);
  error.stack = [
    `Error: provider failed ${SECRET}`,
    "    at FakeSearchProvider.search (src/tools/web-search.ts:10:5)",
    "    at processTicksAndRejections (node:internal/process/task_queues:95:5)",
  ].join("\n");
  const provider = new FakeSearchProvider(() => {
    throw error;
  });
  const tool = createWebSearchTool(provider);

  const result = await tool.execute(
    { query: "lumi", maxResults: 5 },
    context(),
  );

  expect(result.isError).toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(result.content.length).toBeGreaterThan(0);
  expect(result.content).not.toContain(SECRET);
  expect(result.content).not.toContain("FakeSearchProvider.search");
  expect(result.content).not.toContain("src/tools/web-search.ts");
  expect(result.content).not.toContain("node:internal");
  expect(result.content).not.toMatch(/\n\s+at /);
});

it("AC-4: provider 返回 0 条时不是错误且内容说明无结果", async () => {
  const provider = new FakeSearchProvider(() => []);
  const tool = createWebSearchTool(provider);

  const result = await tool.execute(
    { query: "nothing matches", maxResults: 5 },
    context(),
  );

  expect(provider.calls).toHaveLength(1);
  expect(result.isError).not.toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(result.content).toContain("无结果");
});
