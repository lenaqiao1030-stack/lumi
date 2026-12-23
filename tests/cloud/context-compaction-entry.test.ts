import { describe, expect, it } from "vitest";
import type { ModelClient } from "../../src/agent/index.js";
import { parseCloudContextCompaction } from "../../src/cloud/context-compaction.js";
import type { ResearchContextAggregate } from "../../src/assistant/harness/pipeline.js";
import type { ToolContextCompactionPolicy } from "../../src/assistant/harness/tool-context.js";
import { runServe } from "../../src/cli/serve.js";
import type { CliDeps } from "../../src/cli/run.js";
import type { ModelTask } from "../../src/model/index.js";
import { eventsFileSchema, watchesFileSchema } from "../../src/schemas/index.js";
import { createMemoryStore } from "../../src/store/index.js";
import { FakeModelClient } from "../helpers/fake-model.js";
import { FakeSearchProvider } from "../helpers/fake-search-provider.js";
import { fetchTool, searchTool, textStep } from "../helpers/harness-test-kit.js";
import { jobsOf, makeActiveWatch, runsOf } from "../helpers/watch-check-harness.js";
import { hostHeader, postForm } from "../server/helpers/harness.js";
import { memoryDb, withCloud } from "../helpers/cloud-harness.js";

const NOW = new Date(2026, 11, 14, 8, 0, 0, 0);
const QUERY = "Northwind 产品经理截止日期";
const URL_A = "https://official.example/northwind/job";
const URL_B = "https://news.example/northwind/job";
const POLICY = { enabled: true, maxChars: 1600, minSavingsRatio: 0.2 } as const;

function page(label: string, date: string, conflict: boolean): string {
  const early = Array.from({ length: 50 }, (_, index) => `${label} 公司背景与团队介绍 ${String.fromCharCode(65 + (index % 20))}。`).join("\n\n");
  const fact = conflict
    ? `${label} 来源存在冲突：Northwind 产品经理截止日期为 ${date}。`
    : `${label} 最新公告：Northwind 产品经理仍开放，截止日期更新为 ${date}。`;
  const tail = Array.from({ length: 220 }, (_, index) => `${label} 通用页尾与导航 ${String.fromCharCode(65 + (index % 20))}。`).join("\n\n");
  return `${early}\n\n${fact}\n\n${tail}`;
}

function researchModel(): FakeModelClient {
  return new FakeModelClient([
    searchTool("q1", QUERY),
    fetchTool("f1", URL_A),
    fetchTool("f1-duplicate", URL_A),
    searchTool("q2", `${QUERY} 独立来源`),
    fetchTool("f2", URL_B),
    searchTool("q3", "Northwind 岗位日期交叉核验"),
    textStep("官方与报道的日期存在冲突"),
  ]);
}

function writerModel(): FakeModelClient {
  return new FakeModelClient([
    textStep(JSON.stringify({
      outcome: "relevant",
      timeChange: null,
      body: "官方写 2026-12-30，报道写 2027-01-05，日期冲突[s1][s2]",
    })),
  ]);
}

type RecordedModel = Pick<FakeModelClient, "requests">;

function bytes(model: RecordedModel): number {
  return model.requests.reduce(
    (sum, request) => sum + Buffer.byteLength(JSON.stringify({
      system: request.system,
      messages: request.messages,
      tools: request.tools,
    })),
    0,
  );
}

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

function localWordUnits(text: string): number {
  return [...segmenter.segment(text)].filter((part) => part.isWordLike).length;
}

function requestLocalWordUnits(model: RecordedModel): number {
  return model.requests.reduce((sum, request) => sum + localWordUnits(JSON.stringify({
    system: request.system,
    messages: request.messages,
    tools: request.tools,
  })), 0);
}

function stableRequests(model: RecordedModel): string {
  return JSON.stringify(model.requests).replace(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu,
    "<audit-task-id>",
  );
}

function reusablePrefixBytes(model: RecordedModel): number {
  let total = 0;
  for (let index = 1; index < model.requests.length; index += 1) {
    const previous = model.requests[index - 1];
    const current = model.requests[index];
    if (previous === undefined || current === undefined) continue;
    if (previous.system === current.system) total += Buffer.byteLength(JSON.stringify(previous.system));
    const length = Math.min(previous.messages.length, current.messages.length);
    for (let messageIndex = 0; messageIndex < length; messageIndex += 1) {
      const left = JSON.stringify(previous.messages[messageIndex]);
      const right = JSON.stringify(current.messages[messageIndex]);
      if (left !== right) break;
      total += Buffer.byteLength(left);
    }
  }
  return total;
}

function reusablePrefixLocalWordUnits(model: RecordedModel): number {
  let total = 0;
  for (let index = 1; index < model.requests.length; index += 1) {
    const previous = model.requests[index - 1];
    const current = model.requests[index];
    if (previous === undefined || current === undefined) continue;
    if (previous.system === current.system) total += localWordUnits(previous.system);
    const length = Math.min(previous.messages.length, current.messages.length);
    for (let messageIndex = 0; messageIndex < length; messageIndex += 1) {
      const left = JSON.stringify(previous.messages[messageIndex]);
      const right = JSON.stringify(current.messages[messageIndex]);
      if (left !== right) break;
      total += localWordUnits(left);
    }
  }
  return total;
}

function stableFreezeProjection(original: RecordedModel, compacted: RecordedModel): RecordedModel {
  const previouslySent = new Set<string>();
  const requests = compacted.requests.map((request, requestIndex) => {
    const originalRequest = original.requests[requestIndex];
    const messages = request.messages.map((message) => {
      if (message.role !== "tool" || !previouslySent.has(message.callId)) return message;
      const originalMessage = originalRequest?.messages.find(
        (candidate) => candidate.role === "tool" && candidate.callId === message.callId,
      );
      return originalMessage ?? message;
    });
    for (const message of originalRequest?.messages ?? []) {
      if (message.role === "tool") previouslySent.add(message.callId);
    }
    return { ...request, messages };
  });
  return { requests };
}

interface Capture {
  research: FakeModelClient;
  writer: FakeModelClient;
  searches: number;
  fetches: number;
  aggregates: ResearchContextAggregate[];
  runs: ReturnType<typeof runsOf>;
  jobs: ReturnType<typeof jobsOf>;
}

async function capture(policy: ToolContextCompactionPolicy | undefined): Promise<Capture> {
  const store = createMemoryStore();
  store.write("watches", watchesFileSchema, {
    version: 1,
    items: [makeActiveWatch({
      query: QUERY,
      nextCheckAt: new Date(2026, 11, 14, 9, 0, 0, 0).toISOString(),
    })],
  });
  const research = researchModel();
  const writer = writerModel();
  const search = new FakeSearchProvider(async () => [
    { title: "官方岗位", url: URL_A, snippet: "官方" },
    { title: "独立报道", url: URL_B, snippet: "报道" },
  ]);
  const aggregates: ResearchContextAggregate[] = [];
  const controller = new AbortController();
  let fetches = 0;
  let backgroundError: unknown;
  const modelForTask = (task: ModelTask): ModelClient => task === "research" ? research : writer;
  const deps: CliDeps = {
    env: {
      LUMI_LLM_API_KEY: "test-key",
      LUMI_LLM_MODEL: "test-model",
      LUMI_LLM_BASE_URL: "https://model.example/v1",
      LUMI_SEARCH_API_KEY: "test-key",
      LUMI_SEARCH_BASE_URL: "https://search.example/v1",
    },
    stdout: () => {},
    stderr: () => {},
    writeTrace: () => {},
    writeFile: () => {},
    readFile: (path) => path === "data/rules.json"
      ? JSON.stringify({ researcher: { maxTurns: 10, maxToolCalls: 10, maxDurationSec: 180, maxTokens: 200000 } })
      : null,
    listFiles: () => [],
    fetchImpl: async (input) => {
      fetches += 1;
      const body = String(input) === URL_A
        ? page("官方", "2026-12-30", false)
        : page("报道", "2027-01-05", true);
      return new Response(body, { status: 200, headers: { "content-type": "text/plain" } });
    },
    resolveHost: async () => ["1.1.1.1"],
    signal: controller.signal,
    now: () => NOW,
    model: research,
    modelForTask,
    searchProvider: search,
    researchContextCompaction: policy,
    onResearchContextStats: (stats) => aggregates.push(stats),
    store,
    listen: async ({ port, handler }) => {
      setTimeout(() => {
        void (async () => {
          const demo = await handler({
            method: "GET",
            path: "/demo",
            headers: { host: hostHeader(port) },
            body: "",
          });
          const csrf = /name="csrf" value="([^"]+)"/.exec(demo.body)?.[1];
          if (csrf === undefined) throw new Error("缺少 csrf");
          const jumped = await handler(postForm(
            "/clock",
            { action: "next_due", ret: "/demo", csrf, nonce: "ctx000000001" },
            { host: hostHeader(port), origin: `http://127.0.0.1:${String(port)}` },
            port,
          ));
          for (let attempt = 0; attempt < 150 && writer.requests.length === 0; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          if (writer.requests.length === 0) {
            const events = store.read("events", eventsFileSchema, { version: 1, items: [] });
            throw new Error(`真实入口没有完成追踪写作 status=${String(jumped.status)} research=${String(research.requests.length)} events=${JSON.stringify(events)} runs=${JSON.stringify(runsOf(store))}`);
          }
        })().catch((error: unknown) => {
          backgroundError = error;
        }).finally(() => controller.abort());
      }, 0);
      return { close: async () => {} };
    },
  };

  expect(await runServe(deps)).toBe(0);
  if (backgroundError !== undefined) throw backgroundError;
  return {
    research,
    writer,
    searches: search.calls.length,
    fetches,
    aggregates,
    runs: runsOf(store),
    jobs: jobsOf(store),
  };
}

describe("P-48 受邀入口的网页压缩开关", () => {
  it("AC-20: 云端配置默认关闭且只有显式 true 才启用，非法参数不静默开启", () => {
    expect(parseCloudContextCompaction({})).toEqual({ ok: true, policy: undefined });
    expect(parseCloudContextCompaction({ LUMI_RESEARCH_CONTEXT_COMPACTION_ENABLED: "false" }))
      .toEqual({ ok: true, policy: undefined });
    expect(parseCloudContextCompaction({ LUMI_RESEARCH_CONTEXT_COMPACTION_ENABLED: "true" }))
      .toEqual({ ok: true, policy: POLICY });
    expect(parseCloudContextCompaction({
      LUMI_RESEARCH_CONTEXT_COMPACTION_ENABLED: "true",
      LUMI_RESEARCH_CONTEXT_COMPACTION_MAX_CHARS: "2400",
      LUMI_RESEARCH_CONTEXT_COMPACTION_MIN_SAVINGS_RATIO: "0.35",
    })).toEqual({
      ok: true,
      policy: { enabled: true, maxChars: 2400, minSavingsRatio: 0.35 },
    });
    expect(parseCloudContextCompaction({
      LUMI_RESEARCH_CONTEXT_COMPACTION_ENABLED: "true",
      LUMI_RESEARCH_CONTEXT_COMPACTION_MAX_CHARS: "99",
    })).toMatchObject({ ok: false });
  });

  it("AC-21: 真实 serve 入口开关影响研究请求，关闭等同原版且证据、调用和计费单位不变", async () => {
    const original = await capture(undefined);
    const disabled = await capture({ ...POLICY, enabled: false });
    const enabled = await capture(POLICY);
    const stableFreeze = stableFreezeProjection(original.research, enabled.research);

    expect(stableRequests(disabled.research)).toBe(stableRequests(original.research));
    expect(stableRequests(disabled.writer)).toBe(stableRequests(original.writer));
    expect(disabled.aggregates[0]).toMatchObject({ savedBytes: 0, compactedMessages: 0 });

    expect(bytes(enabled.research)).toBeLessThan(bytes(original.research));
    expect(reusablePrefixBytes(enabled.research)).toBeLessThan(reusablePrefixBytes(original.research));
    expect(enabled.research.requests).toHaveLength(original.research.requests.length);
    expect(enabled.searches).toBe(original.searches);
    expect(enabled.fetches).toBe(2);
    expect(enabled.fetches).toBe(original.fetches);
    expect(stableRequests(enabled.writer)).toBe(stableRequests(original.writer));
    expect(enabled.runs[0]).toMatchObject({
      status: "ok",
      body: expect.stringContaining("2026-12-30"),
      sources: [
        expect.objectContaining({ url: URL_A }),
        expect.objectContaining({ url: URL_B }),
      ],
    });
    const writerRequest = JSON.stringify(enabled.writer.requests);
    expect(writerRequest).toContain("2026-12-30");
    expect(writerRequest).toContain("2027-01-05");
    expect(writerRequest).toContain("冲突");
    expect(enabled.aggregates).toHaveLength(1);
    expect(enabled.aggregates[0]).toMatchObject({
      task: "check",
      reused: false,
      requests: 7,
      compactedMessages: expect.any(Number),
    });
    expect(enabled.aggregates[0]?.savedBytes ?? 0).toBeGreaterThan(0);
    expect(enabled.aggregates[0]?.compactedMessages ?? 0).toBeGreaterThan(0);
    expect(enabled.jobs[0]?.tokens).toBe(original.jobs[0]?.tokens);
    // Every compacted tool result had already been sent in full. Freezing sent
    // prefix content therefore preserves cacheability but removes all byte savings.
    expect(stableRequests(stableFreeze)).toBe(stableRequests(original.research));
    expect(bytes(stableFreeze)).toBe(bytes(original.research));
    if (process.env.LUMI_BENCHMARK === "1") {
      process.stdout.write(`${JSON.stringify({
        modelCalls: enabled.research.requests.length,
        searches: enabled.searches,
        fetches: enabled.fetches,
        requestBytes: {
          original: bytes(original.research),
          enabled: bytes(enabled.research),
          stableFreeze: bytes(stableFreeze),
        },
        requestLocalWordUnits: {
          original: requestLocalWordUnits(original.research),
          enabled: requestLocalWordUnits(enabled.research),
          stableFreeze: requestLocalWordUnits(stableFreeze),
        },
        reusablePrefixBytesUpperBound: {
          original: reusablePrefixBytes(original.research),
          enabled: reusablePrefixBytes(enabled.research),
          stableFreeze: reusablePrefixBytes(stableFreeze),
        },
        reusablePrefixLocalWordUnitsUpperBound: {
          original: reusablePrefixLocalWordUnits(original.research),
          enabled: reusablePrefixLocalWordUnits(enabled.research),
          stableFreeze: reusablePrefixLocalWordUnits(stableFreeze),
        },
        contextStats: enabled.aggregates[0],
        realProviderCalls: 0,
        realCostCny: 0,
      })}\n`);
    }
  }, 15_000);

  it("AC-22: 两个默认关闭的降本开关四组合互不越界，HTTP 分流与研究证据各自保持语义", async () => {
    const combinations = [
      { name: "关关", compact: false, route: false },
      { name: "开关", compact: true, route: false },
      { name: "关开", compact: false, route: true },
      { name: "开开", compact: true, route: true },
    ] as const;
    const observed: Array<{ name: string; chatTask: string; savedBytes: number }> = [];

    for (const combination of combinations) {
      const policy = combination.compact ? POLICY : undefined;
      const tasks: string[] = [];
      await withCloud(async ({ visitor }) => {
        const client = visitor();
        expect(await client.join()).toBe(303);
        expect((await client.say("请简单解释什么是智能体？")).status).toBe(303);
        await client.waitChat(/我在/);
      }, {
        db: memoryDb(1, 3),
        env: { LUMI_SIMPLE_TASK_ROUTING_ENABLED: combination.route ? "true" : "false" },
        researchContextCompaction: policy,
        onModelTask: (task) => tasks.push(task),
      });

      const research = await capture(policy);
      const chatTask = tasks[0] ?? "missing";
      const savedBytes = research.aggregates[0]?.savedBytes ?? -1;
      observed.push({ name: combination.name, chatTask, savedBytes });

      expect(chatTask).toBe(combination.route ? "simple_chat" : "complex_reasoning");
      expect(research.research.requests).toHaveLength(7);
      expect(research.searches).toBe(3);
      expect(research.fetches).toBe(2);
      expect(research.runs[0]).toMatchObject({
        status: "ok",
        body: expect.stringContaining("2026-12-30"),
        sources: [
          expect.objectContaining({ url: URL_A }),
          expect.objectContaining({ url: URL_B }),
        ],
      });
      expect(JSON.stringify(research.writer.requests)).toContain("2027-01-05");
      expect(combination.compact ? savedBytes > 0 : savedBytes === 0).toBe(true);
    }

    expect(observed.map((item) => [item.name, item.chatTask])).toEqual([
      ["关关", "complex_reasoning"],
      ["开关", "complex_reasoning"],
      ["关开", "simple_chat"],
      ["开开", "simple_chat"],
    ]);
  }, 30_000);
});
