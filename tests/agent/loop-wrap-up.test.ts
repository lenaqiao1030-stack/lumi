import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentEventSchema,
  runAgent,
  type AgentEvent,
  type EventSink,
  type ModelClient,
  type ModelResponse,
  type ToolCall,
  type ToolContext,
  type ToolDefinition,
  type ToolOutput,
} from "../../src/agent/index.js";
import { FakeModelClient, textResponse, toolResponse } from "../helpers/fake-model.js";

afterEach(() => {
  vi.useRealTimers();
});

const INSTRUCTION = "请只根据已有材料回答";
const UNEXECUTED = "未执行:已达到工具调用上限";

const acceptInput = {
  safeParse(input: unknown) {
    return { success: true as const, data: input };
  },
};

function defineTool(
  name: string,
  execute: (input: unknown, ctx: ToolContext) => Promise<ToolOutput>,
): ToolDefinition {
  return {
    name,
    description: name,
    inputSchema: acceptInput,
    sideEffect: "read",
    timeoutMs: 100_000,
    execute,
  };
}

function collect(): { events: AgentEvent[]; sink: EventSink } {
  const events: AgentEvent[] = [];
  return {
    events,
    sink: {
      emit(event) {
        events.push(event);
      },
    },
  };
}

function run(
  model: ModelClient,
  extra: {
    tools?: ToolDefinition[];
    limits?: Parameters<typeof runAgent>[0]["limits"];
    signal?: AbortSignal;
    maxTurns?: number;
    wrapUp?: { instruction: string };
    sink?: EventSink;
    clock?: { now(): Date };
  } = {},
) {
  return runAgent({
    model,
    system: "system",
    tools: extra.tools ?? [],
    input: "hi",
    maxTurns: extra.maxTurns ?? 4,
    limits: extra.limits,
    signal: extra.signal,
    sink: extra.sink,
    clock: extra.clock,
    ...(extra.wrapUp !== undefined ? { wrapUp: extra.wrapUp } : {}),
  });
}

function hang(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const fail = (): void => {
      reject(signal.reason ?? new Error("aborted"));
    };
    if (signal.aborted) {
      fail();
      return;
    }
    signal.addEventListener("abort", fail, { once: true });
  });
}

function response(text: string, toolCalls: ToolCall[], inputTokens: number, outputTokens: number): ModelResponse {
  return { text, toolCalls, usage: { inputTokens, outputTokens } };
}

describe("runAgent wrap-up", () => {
  it("AC-1: 不传 wrapUp 时撞到上限不补消息、不多调模型、不发 wrap_up_started", async () => {
    const executed: string[] = [];
    const tool = defineTool("echo", async (input) => {
      const id = typeof input === "object" && input !== null && "id" in input ? String(input.id) : "";
      executed.push(id);
      return { content: `done:${id}` };
    });
    const { events, sink } = collect();
    const limited = new FakeModelClient([
      toolResponse([
        { id: "c1", name: "echo", input: { id: "1" } },
        { id: "c2", name: "echo", input: { id: "2" } },
      ]),
      textResponse("不应再调用"),
    ]);
    const byCalls = await run(limited, { tools: [tool], limits: { maxToolCalls: 1 }, sink });
    expect(byCalls.status).toBe("max_tool_calls");
    expect(byCalls.finalText).toBeUndefined();
    expect(byCalls.wrappedUp).toBeUndefined();
    expect(executed).toEqual(["1"]);
    expect(limited.requests).toHaveLength(1);
    expect(byCalls.messages.filter((message) => message.role === "tool").map((message) => message.callId)).toEqual([
      "c1",
    ]);
    expect(byCalls.messages.some((message) => message.role === "user" && message.content === INSTRUCTION)).toBe(
      false,
    );
    expect(events.some((event) => event.type === "wrap_up_started")).toBe(false);

    const byTurns = new FakeModelClient([
      toolResponse([{ id: "t1", name: "echo", input: { id: "a" } }]),
      toolResponse([{ id: "t2", name: "echo", input: { id: "b" } }]),
      textResponse("不应再调用"),
    ]);
    const turns = await run(byTurns, { tools: [tool], maxTurns: 2 });
    expect(turns.status).toBe("max_turns");
    expect(turns.turns).toBe(2);
    expect(turns.wrappedUp).toBeUndefined();
    expect(byTurns.requests).toHaveLength(2);
    expect(turns.messages.some((message) => message.content === UNEXECUTED)).toBe(false);
  });

  it("AC-2: 撞到 max_tool_calls 时按顺序补未执行调用,并以空工具列表收尾", async () => {
    const executed: string[] = [];
    const tool = defineTool("echo", async (input) => {
      const id = typeof input === "object" && input !== null && "id" in input ? String(input.id) : "";
      executed.push(id);
      return { content: `done:${id}` };
    });
    const model = new FakeModelClient([
      toolResponse([
        { id: "c1", name: "echo", input: { id: "1" } },
        { id: "c2", name: "echo", input: { id: "2" } },
        { id: "c3", name: "echo", input: { id: "3" } },
      ]),
      textResponse("根据已有材料,结论见 https://example.com/a"),
    ]);

    const result = await run(model, {
      tools: [tool],
      limits: { maxToolCalls: 1 },
      wrapUp: { instruction: INSTRUCTION },
    });

    expect(executed).toEqual(["1"]);
    expect(result.status).toBe("max_tool_calls");
    expect(result.finalText).toBe("根据已有材料,结论见 https://example.com/a");
    expect(result.wrappedUp).toBe(true);
    expect(result.turns).toBe(1);
    expect(model.requests).toHaveLength(2);
    const first = model.requests[0];
    const wrap = model.requests[1];
    expect(first?.tools.map((item) => item.name)).toEqual(["echo"]);
    expect(wrap?.tools).toEqual([]);
    expect(wrap?.system).toBe(first?.system);
    expect(wrap?.signal).toBe(first?.signal);
    expect(wrap?.messages.at(-1)).toEqual({ role: "user", content: INSTRUCTION });
    expect(result.messages).toEqual([
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "c1", name: "echo", input: { id: "1" } },
          { id: "c2", name: "echo", input: { id: "2" } },
          { id: "c3", name: "echo", input: { id: "3" } },
        ],
      },
      { role: "tool", callId: "c1", name: "echo", content: "done:1", trust: "untrusted", isError: false },
      { role: "tool", callId: "c2", name: "echo", content: UNEXECUTED, trust: "trusted", isError: true },
      { role: "tool", callId: "c3", name: "echo", content: UNEXECUTED, trust: "trusted", isError: true },
      { role: "user", content: INSTRUCTION },
      {
        role: "assistant",
        content: "根据已有材料,结论见 https://example.com/a",
        toolCalls: [],
      },
    ]);
  });

  it("AC-3: 撞到 max_turns 时收尾,turns 等于 maxTurns", async () => {
    const tool = defineTool("echo", async () => ({ content: "ok" }));
    const model = new FakeModelClient([
      toolResponse([{ id: "t1", name: "echo", input: {} }]),
      toolResponse([{ id: "t2", name: "echo", input: {} }]),
      textResponse("两轮之后的回答"),
    ]);
    const { events, sink } = collect();

    const result = await run(model, {
      tools: [tool],
      maxTurns: 2,
      wrapUp: { instruction: INSTRUCTION },
      sink,
    });

    expect(result.status).toBe("max_turns");
    expect(result.turns).toBe(2);
    expect(result.finalText).toBe("两轮之后的回答");
    expect(result.wrappedUp).toBe(true);
    expect(model.requests).toHaveLength(3);
    expect(model.requests[2]?.tools).toEqual([]);
    expect(model.requests[2]?.messages.at(-1)).toEqual({ role: "user", content: INSTRUCTION });
    expect(result.messages.some((message) => message.content === UNEXECUTED)).toBe(false);
    expect(events.filter((event) => event.type === "turn_started")).toHaveLength(2);
    expect(events.filter((event) => event.type === "wrap_up_started")).toEqual([
      expect.objectContaining({ reason: "max_turns" }),
    ]);
  });

  it("AC-4: 超时与外部取消不收尾,也不多调模型", async () => {
    vi.useFakeTimers();
    const { events, sink } = collect();
    let calls = 0;
    const model: ModelClient = {
      complete(request) {
        calls += 1;
        return hang(request.signal);
      },
    };
    const pending = run(model, {
      limits: { maxDurationMs: 1_000 },
      wrapUp: { instruction: INSTRUCTION },
      sink,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    const timedOut = await pending;
    expect(timedOut.status).toBe("timeout");
    expect(timedOut.wrappedUp).toBeUndefined();
    expect(calls).toBe(1);
    expect(events.some((event) => event.type === "wrap_up_started")).toBe(false);

    vi.useRealTimers();
    const controller = new AbortController();
    let started: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    let abortCalls = 0;
    const abortModel: ModelClient = {
      complete(request) {
        abortCalls += 1;
        started();
        return hang(request.signal);
      },
    };
    const aborting = run(abortModel, {
      signal: controller.signal,
      limits: { maxDurationMs: 60_000 },
      wrapUp: { instruction: INSTRUCTION },
    });
    await ready;
    controller.abort();
    const aborted = await aborting;
    expect(aborted.status).toBe("aborted");
    expect(aborted.wrappedUp).toBeUndefined();
    expect(abortCalls).toBe(1);
  });

  it("AC-4: budget_exhausted 与 error 不收尾;token 超过上限时不收尾,等于上限时仍收尾", async () => {
    const tool = defineTool("echo", async () => ({ content: "partial" }));
    const over = new FakeModelClient([
      response("", [{ id: "c1", name: "echo", input: {} }], 4, 3),
      () => {
        throw new Error("不应再调用");
      },
    ]);
    const exhausted = await run(over, {
      tools: [tool],
      limits: { maxTotalTokens: 6 },
      wrapUp: { instruction: INSTRUCTION },
    });
    expect(exhausted.status).toBe("budget_exhausted");
    expect(exhausted.wrappedUp).toBeUndefined();
    expect(over.requests).toHaveLength(1);

    const failing = new FakeModelClient([() => {
      throw new Error("model down");
    }]);
    const errored = await run(failing, { wrapUp: { instruction: INSTRUCTION } });
    expect(errored.status).toBe("error");
    expect(errored.wrappedUp).toBeUndefined();
    expect(errored.finalText).toBeUndefined();
    expect(failing.requests).toHaveLength(1);

    const atLimit = new FakeModelClient([
      response("", [{ id: "c1", name: "echo", input: {} }], 4, 3),
      textResponse("不应收尾"),
    ]);
    const stopped = await run(atLimit, {
      tools: [tool],
      maxTurns: 1,
      limits: { maxTotalTokens: 6 },
      wrapUp: { instruction: INSTRUCTION },
    });
    expect(stopped.status).toBe("max_turns");
    expect(stopped.wrappedUp).toBeUndefined();
    expect(stopped.finalText).toBeUndefined();
    expect(atLimit.requests).toHaveLength(1);
    expect(stopped.messages.some((message) => message.content === INSTRUCTION)).toBe(false);

    const equal = new FakeModelClient([
      response("", [{ id: "c1", name: "echo", input: {} }], 3, 3),
      textResponse("刚好等于上限仍可收尾"),
    ]);
    const wrapped = await run(equal, {
      tools: [tool],
      maxTurns: 1,
      limits: { maxTotalTokens: 6 },
      wrapUp: { instruction: INSTRUCTION },
    });
    expect(wrapped.status).toBe("max_turns");
    expect(wrapped.wrappedUp).toBe(true);
    expect(wrapped.finalText).toBe("刚好等于上限仍可收尾");
    expect(equal.requests).toHaveLength(2);
  });

  it("AC-5: 收尾轮同时返回非空文本和工具调用时采用文本,不执行也不回填", async () => {
    const executed: string[] = [];
    const tool = defineTool("echo", async (input) => {
      const id = typeof input === "object" && input !== null && "id" in input ? String(input.id) : "";
      executed.push(id);
      return { content: id };
    });
    const model = new FakeModelClient([
      toolResponse([
        { id: "c1", name: "echo", input: { id: "1" } },
        { id: "c2", name: "echo", input: { id: "2" } },
      ]),
      response("已有材料够用 https://example.com/b", [{ id: "late", name: "echo", input: { id: "late" } }], 1, 1),
    ]);

    const result = await run(model, {
      tools: [tool],
      limits: { maxToolCalls: 1 },
      wrapUp: { instruction: INSTRUCTION },
    });

    expect(result.status).toBe("max_tool_calls");
    expect(result.finalText).toBe("已有材料够用 https://example.com/b");
    expect(result.wrappedUp).toBe(true);
    expect(executed).toEqual(["1"]);
    expect(model.requests).toHaveLength(2);
    const toolIds = result.messages.filter((message) => message.role === "tool").map((message) => message.callId);
    expect(toolIds).toEqual(["c1", "c2"]);
    expect(result.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "已有材料够用 https://example.com/b",
      toolCalls: [{ id: "late", name: "echo", input: { id: "late" } }],
    });
  });

  it("AC-5: 收尾轮只返回工具调用、空文本或抛异常时保持原状态且不抛出", async () => {
    const tool = defineTool("echo", async () => ({ content: "ok" }));
    const callsOnly = new FakeModelClient([
      toolResponse([
        { id: "c1", name: "echo", input: {} },
        { id: "c2", name: "echo", input: {} },
      ]),
      response("", [{ id: "again", name: "echo", input: {} }], 2, 2),
      textResponse("不应有第三次"),
    ]);
    const onlyTools = await run(callsOnly, {
      tools: [tool],
      limits: { maxToolCalls: 1 },
      wrapUp: { instruction: INSTRUCTION },
    });
    expect(onlyTools.status).toBe("max_tool_calls");
    expect(onlyTools.finalText).toBeUndefined();
    expect(onlyTools.wrappedUp).toBeUndefined();
    expect(callsOnly.requests).toHaveLength(2);
    expect(onlyTools.messages.filter((message) => message.role === "tool").map((message) => message.callId)).toEqual([
      "c1",
      "c2",
    ]);

    const empty = new FakeModelClient([
      toolResponse([{ id: "a", name: "echo", input: {} }, { id: "b", name: "echo", input: {} }]),
      response("", [], 1, 1),
    ]);
    const noText = await run(empty, {
      tools: [tool],
      limits: { maxToolCalls: 1 },
      wrapUp: { instruction: INSTRUCTION },
    });
    expect(noText.status).toBe("max_tool_calls");
    expect(noText.finalText).toBeUndefined();
    expect(noText.wrappedUp).toBeUndefined();

    const exploding = new FakeModelClient([
      toolResponse([{ id: "a", name: "echo", input: {} }, { id: "b", name: "echo", input: {} }]),
      () => {
        throw new Error("wrap-up failed");
      },
    ]);
    const thrown = await run(exploding, {
      tools: [tool],
      limits: { maxToolCalls: 1 },
      wrapUp: { instruction: INSTRUCTION },
    });
    expect(thrown.status).toBe("max_tool_calls");
    expect(thrown.finalText).toBeUndefined();
    expect(thrown.wrappedUp).toBeUndefined();
    expect(thrown.error).toBeUndefined();
    expect(exploding.requests).toHaveLength(2);
  });

  it("AC-5: 收尾轮进行中被取消时保持原状态且不抛出", async () => {
    const controller = new AbortController();
    const tool = defineTool("echo", async () => ({ content: "ok" }));
    const { events, sink } = collect();
    const model = new FakeModelClient([
      toolResponse([
        { id: "c1", name: "echo", input: {} },
        { id: "c2", name: "echo", input: {} },
      ]),
      (request) => {
        controller.abort();
        return hang(request.signal);
      },
    ]);

    const result = await run(model, {
      tools: [tool],
      limits: { maxToolCalls: 1, maxDurationMs: 60_000 },
      signal: controller.signal,
      wrapUp: { instruction: INSTRUCTION },
      sink,
    });

    expect(result.status).toBe("max_tool_calls");
    expect(result.finalText).toBeUndefined();
    expect(result.wrappedUp).toBeUndefined();
    expect(model.requests).toHaveLength(2);
    expect(events.map((event) => event.type)).toEqual([
      "run_started",
      "turn_started",
      "assistant_message",
      "tool_call_started",
      "tool_call_finished",
      "wrap_up_started",
      "run_finished",
    ]);
    expect(events.at(-1)).toMatchObject({ type: "run_finished", status: "max_tool_calls" });
  });

  it("AC-6: wrap_up_started 在收尾 assistant_message 之前,run_finished 最后且 usage 含收尾轮", async () => {
    const tool = defineTool("echo", async () => ({ content: "ok" }));
    const { events, sink } = collect();
    const model = new FakeModelClient([
      response(
        "",
        [
          { id: "c1", name: "echo", input: {} },
          { id: "c2", name: "echo", input: {} },
        ],
        2,
        3,
      ),
      response("收尾回答", [], 5, 7),
    ]);

    const result = await run(model, {
      tools: [tool],
      limits: { maxToolCalls: 1 },
      wrapUp: { instruction: INSTRUCTION },
      sink,
    });

    expect(result.wrappedUp).toBe(true);
    expect(events.map((event) => event.type)).toEqual([
      "run_started",
      "turn_started",
      "assistant_message",
      "tool_call_started",
      "tool_call_finished",
      "wrap_up_started",
      "assistant_message",
      "run_finished",
    ]);
    const wrapIndex = events.findIndex((event) => event.type === "wrap_up_started");
    const answerIndex = events.findIndex(
      (event, index) => event.type === "assistant_message" && index > wrapIndex,
    );
    expect(events[wrapIndex]).toMatchObject({ type: "wrap_up_started", reason: "max_tool_calls" });
    expect(answerIndex).toBeGreaterThan(wrapIndex);
    expect(events[answerIndex]).toMatchObject({
      type: "assistant_message",
      textLength: "收尾回答".length,
      toolCallCount: 0,
      usage: { inputTokens: 5, outputTokens: 7 },
    });
    expect(events.filter((event) => event.type === "run_finished")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: "run_finished",
      status: "max_tool_calls",
      turns: 1,
      toolCalls: 1,
      usage: { inputTokens: 7, outputTokens: 10 },
    });
    const toolEvents = events.filter(
      (event) =>
        event.type === "tool_call_started" ||
        event.type === "tool_call_finished" ||
        event.type === "tool_call_denied",
    );
    expect(toolEvents).toHaveLength(2);
    expect(toolEvents.every((event) => "callId" in event && event.callId === "c1")).toBe(true);
    for (const event of events) {
      expect(agentEventSchema.parse(event)).toEqual(event);
    }
  });

  it("AC-9: agentEventSchema 接受 wrap_up_started,拒绝非法 reason", () => {
    const base = { runId: "run-1", seq: 1, ts: "2026-11-30T00:00:00.000Z" };
    const turns = { ...base, type: "wrap_up_started" as const, reason: "max_turns" as const };
    const calls = { ...base, type: "wrap_up_started" as const, reason: "max_tool_calls" as const };
    expect(agentEventSchema.parse(turns)).toEqual(turns);
    expect(agentEventSchema.parse(calls)).toEqual(calls);
    expect(agentEventSchema.safeParse({ ...base, type: "wrap_up_started" }).success).toBe(false);
    for (const reason of ["timeout", "aborted", "budget_exhausted", "error", "completed", "MAX_TURNS"]) {
      expect(agentEventSchema.safeParse({ ...base, type: "wrap_up_started", reason }).success).toBe(false);
    }
  });
});
