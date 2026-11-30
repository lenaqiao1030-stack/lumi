import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentEventSchema,
  createJsonlSink,
  DEFAULT_LIMITS,
  runAgent,
  type AgentEvent,
  type EventSink,
  type ModelClient,
  type RunStatus,
  type SideEffect,
  type ToolContext,
  type ToolDefinition,
  type ToolOutput,
} from "../../src/agent/index.js";
import { FakeModelClient, textResponse, toolResponse } from "../helpers/fake-model.js";

afterEach(() => {
  vi.useRealTimers();
});

const acceptInput = {
  safeParse(input: unknown) {
    return { success: true as const, data: input };
  },
};

function defineTool(
  name: string,
  execute: (input: unknown, ctx: ToolContext) => Promise<ToolOutput>,
  sideEffect: SideEffect = "read",
  inputSchema: ToolDefinition["inputSchema"] = acceptInput,
): ToolDefinition {
  return { name, description: name, inputSchema, sideEffect, timeoutMs: 100_000, execute };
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
    hooks?: Parameters<typeof runAgent>[0]["hooks"];
    limits?: Parameters<typeof runAgent>[0]["limits"];
    signal?: AbortSignal;
    sink?: EventSink;
    clock?: { now(): Date };
    newRunId?: () => string;
    maxTurns?: number;
  } = {},
) {
  return runAgent({
    model,
    system: "system",
    tools: extra.tools ?? [],
    input: "hi",
    maxTurns: extra.maxTurns ?? 4,
    hooks: extra.hooks,
    limits: extra.limits,
    signal: extra.signal,
    sink: extra.sink,
    clock: extra.clock,
    newRunId: extra.newRunId,
  });
}

function expectSequence(
  events: AgentEvent[],
  status: RunStatus,
  runId: string,
  types: readonly AgentEvent["type"][],
): void {
  expect(events.map((event) => event.type)).toEqual([...types]);
  expect(events[0]).toMatchObject({ type: "run_started", seq: 1, runId });
  expect(events.filter((event) => event.type === "run_finished")).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ type: "run_finished", status, runId });
  expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index + 1));
  expect(events.every((event) => event.runId === runId)).toBe(true);
  for (const event of events) {
    expect(agentEventSchema.parse(event)).toEqual(event);
  }
}

function ofType<T extends AgentEvent["type"]>(
  events: readonly AgentEvent[],
  type: T,
): Array<Extract<AgentEvent, { type: T }>> {
  return events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);
}

function manualClock(start = 1_700_000_000_000) {
  let current = start;
  return {
    now(): Date {
      return new Date(current);
    },
    advance(ms: number): void {
      current += ms;
    },
    elapsed(): number {
      return current - start;
    },
  };
}

describe("agent events", () => {
  it("AC-7: completed 的事件以 run_started 开始、以唯一的 run_finished 结束,且 runId 与 seq 连续", async () => {
    const { events, sink } = collect();
    const result = await run(new FakeModelClient([textResponse("今日简报")]), {
      sink,
      newRunId: () => "run-completed",
    });

    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("今日简报");
    expectSequence(events, "completed", "run-completed", [
      "run_started",
      "turn_started",
      "assistant_message",
      "run_finished",
    ]);
  });

  it("AC-7: max_turns 的事件以 run_started 开始、以唯一的 run_finished 结束,且 runId 与 seq 连续", async () => {
    const { events, sink } = collect();
    const tool = defineTool("echo", async () => ({ content: "r" }));
    const model = new FakeModelClient([
      toolResponse([{ id: "c1", name: "echo", input: {} }]),
      () => {
        throw new Error("should not run");
      },
    ]);

    const result = await run(model, {
      tools: [tool],
      limits: { maxTurns: 1 },
      sink,
      newRunId: () => "run-turns",
    });

    expect(result.status).toBe("max_turns");
    expectSequence(events, "max_turns", "run-turns", [
      "run_started",
      "turn_started",
      "assistant_message",
      "tool_call_started",
      "tool_call_finished",
      "run_finished",
    ]);
  });

  it("AC-7: max_tool_calls 的事件以 run_started 开始、以唯一的 run_finished 结束,且 runId 与 seq 连续", async () => {
    const { events, sink } = collect();
    const executed: string[] = [];
    const tool = defineTool("echo", async (input) => {
      executed.push(typeof input === "object" && input !== null && "id" in input ? String(input.id) : "");
      return { content: "r" };
    });
    const model = new FakeModelClient([
      toolResponse([
        { id: "c1", name: "echo", input: { id: "1" } },
        { id: "c2", name: "echo", input: { id: "2" } },
      ]),
    ]);

    const result = await run(model, {
      tools: [tool],
      limits: { maxToolCalls: 1 },
      sink,
      newRunId: () => "run-tools",
    });

    expect(result.status).toBe("max_tool_calls");
    expect(executed).toEqual(["1"]);
    expect(JSON.stringify(events)).not.toContain("c2");
    expectSequence(events, "max_tool_calls", "run-tools", [
      "run_started",
      "turn_started",
      "assistant_message",
      "tool_call_started",
      "tool_call_finished",
      "run_finished",
    ]);
  });

  it("AC-7: budget_exhausted 的事件以 run_started 开始、以唯一的 run_finished 结束,且 runId 与 seq 连续", async () => {
    const { events, sink } = collect();
    const tool = defineTool("echo", async () => ({ content: "partial" }));
    const model = new FakeModelClient([
      () => ({
        text: "mid",
        toolCalls: [{ id: "c1", name: "echo", input: {} }],
        usage: { inputTokens: 4, outputTokens: 3 },
      }),
      () => {
        throw new Error("should not call the model again");
      },
    ]);

    const result = await run(model, {
      tools: [tool],
      limits: { maxTotalTokens: 6 },
      sink,
      newRunId: () => "run-budget",
    });

    expect(result.status).toBe("budget_exhausted");
    expect(model.requests).toHaveLength(1);
    expect(ofType(events, "turn_started")).toHaveLength(1);
    expectSequence(events, "budget_exhausted", "run-budget", [
      "run_started",
      "turn_started",
      "assistant_message",
      "tool_call_started",
      "tool_call_finished",
      "run_finished",
    ]);
  });

  it("AC-7: timeout 的事件以 run_started 开始、以唯一的 run_finished 结束,且 runId 与 seq 连续", async () => {
    vi.useFakeTimers();
    const { events, sink } = collect();
    let aborted = false;
    const model: ModelClient = {
      complete(request) {
        return new Promise((_resolve, reject) => {
          const fail = (): void => {
            aborted = request.signal.aborted;
            reject(request.signal.reason ?? new Error("aborted"));
          };
          if (request.signal.aborted) {
            fail();
            return;
          }
          request.signal.addEventListener("abort", fail, { once: true });
        });
      },
    };

    const pending = run(model, {
      limits: { maxDurationMs: 5_000 },
      sink,
      newRunId: () => "run-timeout",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await pending;

    expect(result.status).toBe("timeout");
    expect(aborted).toBe(true);
    expectSequence(events, "timeout", "run-timeout", ["run_started", "turn_started", "run_finished"]);
  });

  it("AC-7: aborted 的事件以 run_started 开始、以唯一的 run_finished 结束,且 runId 与 seq 连续", async () => {
    const { events, sink } = collect();
    const controller = new AbortController();
    controller.abort();
    const model = new FakeModelClient([textResponse("不会被调用")]);

    const result = await run(model, {
      signal: controller.signal,
      sink,
      newRunId: () => "run-aborted",
    });

    expect(result.status).toBe("aborted");
    expect(model.requests).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ turns: 0, toolCalls: 0 });
    expectSequence(events, "aborted", "run-aborted", ["run_started", "run_finished"]);
  });

  it("AC-7: error 的事件以 run_started 开始、以唯一的 run_finished 结束,且 runId 与 seq 连续", async () => {
    const { events, sink } = collect();
    const model = new FakeModelClient([
      () => {
        throw new Error("upstream failed");
      },
    ]);

    const result = await run(model, { sink, newRunId: () => "run-error" });

    expect(result.status).toBe("error");
    expect(result.error).toContain("upstream failed");
    expect(ofType(events, "assistant_message")).toHaveLength(0);
    expectSequence(events, "error", "run-error", ["run_started", "turn_started", "run_finished"]);
  });

  it("AC-8: 每个 tool_call_started 之后都有相同 callId 的 finished 或 denied", async () => {
    const executed: string[] = [];
    const modeSchema = {
      safeParse(input: unknown) {
        if (typeof input === "object" && input !== null && "mode" in input && typeof input.mode === "string") {
          return { success: true as const, data: input };
        }
        return { success: false as const, error: { issues: [{ message: "mode must be string" }] } };
      },
    };
    const tool = defineTool(
      "lookup",
      async (input) => {
        executed.push(typeof input === "object" && input !== null && "mode" in input ? String(input.mode) : "");
        return { content: "used", trust: "trusted" };
      },
      "destructive",
      modeSchema,
    );
    const model = new FakeModelClient([
      toolResponse([
        { id: "ok", name: "lookup", input: { mode: "ok" } },
        { id: "deny", name: "lookup", input: { mode: "deny" } },
        { id: "bad", name: "lookup", input: { mode: 2 } },
        { id: "rewrite", name: "lookup", input: { mode: "rewrite" } },
        { id: "miss", name: "missing", input: {} },
      ]),
      textResponse("done"),
    ]);
    const { events, sink } = collect();

    const result = await run(model, {
      tools: [tool],
      sink,
      hooks: {
        preToolUse: async (call) => {
          if (typeof call.input === "object" && call.input !== null && "mode" in call.input && call.input.mode === "deny") {
            return { decision: "deny", reason: "policy-no" };
          }
          if (
            typeof call.input === "object" &&
            call.input !== null &&
            "mode" in call.input &&
            call.input.mode === "rewrite"
          ) {
            return { decision: "allow", input: { mode: 1 } };
          }
          return { decision: "allow" };
        },
      },
    });

    expect(result.status).toBe("completed");
    expect(executed).toEqual(["ok"]);
    const toolEvents = events.filter(
      (event) =>
        event.type === "tool_call_started" ||
        event.type === "tool_call_finished" ||
        event.type === "tool_call_denied",
    );
    expect(toolEvents.map((event) => [event.type, event.callId])).toEqual([
      ["tool_call_started", "ok"],
      ["tool_call_finished", "ok"],
      ["tool_call_started", "deny"],
      ["tool_call_denied", "deny"],
      ["tool_call_started", "bad"],
      ["tool_call_finished", "bad"],
      ["tool_call_started", "rewrite"],
      ["tool_call_finished", "rewrite"],
      ["tool_call_denied", "miss"],
    ]);
    expect(ofType(events, "tool_call_started").every((event) => event.sideEffect === "destructive")).toBe(true);
    expect(ofType(events, "tool_call_denied").map((event) => [event.callId, event.reason])).toEqual([
      ["deny", "policy-no"],
      ["miss", "unknown_tool"],
    ]);
    expect(ofType(events, "tool_call_finished").map((event) => [event.callId, event.ok, event.trust])).toEqual([
      ["ok", true, "trusted"],
      ["bad", false, "untrusted"],
      ["rewrite", false, "untrusted"],
    ]);
  });

  it("AC-8: 未知工具只产生 tool_call_denied,没有孤立的 tool_call_finished", async () => {
    const { events, sink } = collect();
    const known = defineTool("known", async () => ({ content: "nope" }));
    const model = new FakeModelClient([
      toolResponse([{ id: "miss", name: "missing", input: {} }]),
      textResponse("still going"),
    ]);

    const result = await run(model, { tools: [known], sink });

    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("still going");
    expect(result.messages.filter((message) => message.role === "tool")).toEqual([
      expect.objectContaining({ callId: "miss", name: "missing", isError: true }),
    ]);
    expect(ofType(events, "tool_call_denied")).toEqual([
      expect.objectContaining({ callId: "miss", name: "missing", reason: "unknown_tool" }),
    ]);
    expect(ofType(events, "tool_call_started")).toHaveLength(0);
    expect(ofType(events, "tool_call_finished")).toHaveLength(0);
  });

  it("AC-7: 传入 maxTurns 覆盖时 run_started.limits.maxTurns 等于实际使用的值", async () => {
    const maxTurns = 2;
    const { events, sink } = collect();
    const tool = defineTool("echo", async () => ({ content: "r" }));
    const model = new FakeModelClient([
      toolResponse([{ id: "c1", name: "echo", input: {} }]),
      toolResponse([{ id: "c2", name: "echo", input: {} }]),
      () => {
        throw new Error("should not run");
      },
    ]);

    const result = await run(model, { tools: [tool], sink, maxTurns, newRunId: () => "run-cap" });

    expect(result.status).toBe("max_turns");
    expect(result.turns).toBe(maxTurns);
    expect(model.requests).toHaveLength(maxTurns);
    const started = ofType(events, "run_started");
    expect(started).toHaveLength(1);
    expect(started[0]?.limits.maxTurns).toBe(maxTurns);
    expect(started[0]?.limits.maxToolCalls).toBe(DEFAULT_LIMITS.maxToolCalls);
    expect(started[0]?.limits.maxTotalTokens).toBe(DEFAULT_LIMITS.maxTotalTokens);
    expect(started[0]?.limits.maxDurationMs).toBe(DEFAULT_LIMITS.maxDurationMs);
  });

  it("AC-8: 工具执行抛错时以 tool_call_finished(ok: false) 闭合,循环继续且事件不含错误正文", async () => {
    const { events, sink } = collect();
    const tool = defineTool("explode", async () => {
      throw new Error("tool-exploded-body");
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "c1", name: "explode", input: {} }]),
      textResponse("recovered"),
    ]);

    const result = await run(model, { tools: [tool], sink, newRunId: () => "run-throw" });

    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("recovered");
    expect(result.messages.filter((message) => message.role === "tool")).toEqual([
      expect.objectContaining({ callId: "c1", isError: true, content: "tool-exploded-body" }),
    ]);
    const finished = ofType(events, "tool_call_finished");
    expect(finished.map((event) => [event.callId, event.ok, event.trust, event.outputBytes])).toEqual([
      ["c1", false, "untrusted", Buffer.byteLength("tool-exploded-body")],
    ]);
    expect(JSON.stringify(events)).not.toContain("tool-exploded-body");
    expect(ofType(events, "tool_call_started").map((event) => event.callId)).toEqual(["c1"]);
  });

  it("AC-8: preToolUse 抛错时以 tool_call_denied 闭合且不执行工具", async () => {
    let executed = false;
    const { events, sink } = collect();
    const tool = defineTool("lookup", async () => {
      executed = true;
      return { content: "ran" };
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "c1", name: "lookup", input: {} }]),
      textResponse("continued"),
    ]);

    const result = await run(model, {
      tools: [tool],
      sink,
      hooks: {
        preToolUse: async () => {
          throw new Error("preToolUse blew up");
        },
      },
    });

    expect(executed).toBe(false);
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("continued");
    expect(ofType(events, "tool_call_denied")).toEqual([
      expect.objectContaining({ callId: "c1", name: "lookup", reason: "preToolUse blew up" }),
    ]);
    expect(ofType(events, "tool_call_finished")).toHaveLength(0);
  });

  it("AC-7: tool_call_started 之后的未捕获异常仍补发 finished,并以 error 返回已有 messages", async () => {
    const events: AgentEvent[] = [];
    let thrown = false;
    const sink: EventSink = {
      emit(event) {
        events.push(event);
        if (event.type === "tool_call_started" && !thrown) {
          thrown = true;
          throw new Error("after-started");
        }
      },
    };
    let executed = false;
    const tool = defineTool("echo", async () => {
      executed = true;
      return { content: "ran" };
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "c1", name: "echo", input: {} }]),
      textResponse("should-not-run"),
    ]);

    const result = await run(model, { tools: [tool], sink, newRunId: () => "run-escape" });

    expect(executed).toBe(false);
    expect(result.status).toBe("error");
    expect(result.error).toContain("after-started");
    expect(result.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(model.requests).toHaveLength(1);
    const finished = ofType(events, "tool_call_finished");
    expect(finished.map((event) => [event.callId, event.ok])).toEqual([["c1", false]]);
    expect(JSON.stringify(events)).not.toContain("after-started");
    expectSequence(events, "error", "run-escape", [
      "run_started",
      "turn_started",
      "assistant_message",
      "tool_call_started",
      "tool_call_finished",
      "run_finished",
    ]);
  });

  it("AC-9: inputSummary 截断到 200 字符并脱敏,事件不含工具返回正文", async () => {
    const secret = "s3cret-value";
    const bodies = ["正文-你好-ONE", "正文-你好-TWO"];
    let index = 0;
    const tool = defineTool("lookup", async () => {
      const content = bodies[index] ?? "missing";
      index += 1;
      return { content, trust: "untrusted" };
    });
    const shortInput = {
      api_key: secret,
      Authorization: `Bearer ${secret}`,
      nested: { client_secret: "hideme" },
      note: "password stays",
    };
    const longInput = {
      password: secret,
      Token: secret,
      nested: { api_key: secret, note: "keep" },
      plain: "password stays",
      blob: "B".repeat(400),
    };
    const model = new FakeModelClient([
      toolResponse([
        { id: "short", name: "lookup", input: shortInput },
        { id: "long", name: "lookup", input: longInput },
      ]),
      textResponse("done"),
    ]);
    const { events, sink } = collect();

    await run(model, { tools: [tool], sink });

    const started = ofType(events, "tool_call_started");
    for (const event of started) {
      expect(agentEventSchema.parse(event)).toEqual(event);
    }
    expect(started[0]?.inputSummary).toBe(
      '{"api_key":"[redacted]","Authorization":"[redacted]","nested":{"client_secret":"[redacted]"},"note":"password stays"}',
    );
    expect(started[0]?.inputSummary).not.toContain(secret);
    expect(started[0]?.inputSummary).not.toContain("hideme");
    const longSummary = started[1]?.inputSummary ?? "";
    expect(longSummary).toHaveLength(200);
    expect(longSummary.startsWith('{"password":"[redacted]","Token":"[redacted]"')).toBe(true);
    expect(longSummary).toContain("password stays");
    expect(longSummary).not.toContain(secret);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("hideme");
    for (const body of bodies) {
      expect(serialized).not.toContain(body);
    }
    expect(ofType(events, "tool_call_finished").map((event) => event.outputBytes)).toEqual(
      bodies.map((body) => Buffer.byteLength(body)),
    );
  });

  it("AC-10: createJsonlSink 每个事件输出一行合法 JSON", () => {
    const lines: string[] = [];
    const sink = createJsonlSink((line) => {
      lines.push(line);
    });
    const denied: AgentEvent = {
      type: "tool_call_denied",
      runId: "r",
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      callId: "c",
      name: "lookup",
      reason: "line1\nline2",
    };
    const finished: AgentEvent = {
      type: "run_finished",
      runId: "r",
      seq: 2,
      ts: "2026-01-01T00:00:00.000Z",
      status: "completed",
      turns: 1,
      toolCalls: 0,
      usage: { inputTokens: 1, outputTokens: 1 },
      durationMs: 0,
    };

    sink.emit(denied);
    sink.emit(finished);

    expect(lines).toHaveLength(2);
    expect(lines[0]?.endsWith("\n")).toBe(true);
    expect(lines[0]?.slice(0, -1)).not.toContain("\n");
    expect(JSON.parse(lines[0] ?? "")).toEqual(denied);
    expect(JSON.parse(lines[1] ?? "")).toEqual(finished);
  });

  it("AC-10: write 抛异常时运行仍结束,后续事件继续写出", async () => {
    const lines: string[] = [];
    let calls = 0;
    const sink = createJsonlSink((line) => {
      calls += 1;
      if (calls === 1) {
        throw new Error("disk full");
      }
      lines.push(line);
    });

    const result = await run(new FakeModelClient([textResponse("ok")]), { sink });

    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("ok");
    expect(calls).toBeGreaterThan(lines.length);
    expect(lines.some((line) => line.includes('"type":"run_finished"'))).toBe(true);
    for (const line of lines) {
      expect(line.endsWith("\n")).toBe(true);
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });

  it("AC-11: run_finished 的 usage、toolCalls、durationMs 与模型用量、实际调用和注入时钟一致", async () => {
    const clock = manualClock();
    const tool = defineTool("echo", async () => {
      clock.advance(20);
      return { content: "ran", trust: "trusted" };
    });
    const model = new FakeModelClient([
      () => {
        clock.advance(10);
        return {
          text: "",
          toolCalls: [
            { id: "run", name: "echo", input: { kind: "run" } },
            { id: "deny", name: "echo", input: { kind: "deny" } },
          ],
          usage: { inputTokens: 4, outputTokens: 5 },
        };
      },
      () => {
        clock.advance(30);
        return { text: "done", toolCalls: [], usage: { inputTokens: 6, outputTokens: 1 } };
      },
    ]);
    const { events, sink } = collect();

    const result = await run(model, {
      tools: [tool],
      sink,
      clock,
      hooks: {
        preToolUse: async (call) => {
          if (typeof call.input === "object" && call.input !== null && "kind" in call.input && call.input.kind === "deny") {
            return { decision: "deny", reason: "policy-no" };
          }
          return { decision: "allow" };
        },
      },
    });

    expect(result.status).toBe("completed");
    const messages = ofType(events, "assistant_message");
    expect(messages.map((event) => event.usage)).toEqual([
      { inputTokens: 4, outputTokens: 5 },
      { inputTokens: 6, outputTokens: 1 },
    ]);
    expect(ofType(events, "tool_call_started")).toHaveLength(2);
    const finished = ofType(events, "run_finished");
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({
      usage: { inputTokens: 10, outputTokens: 6 },
      toolCalls: 2,
      durationMs: 60,
    });
    expect(finished[0]?.durationMs).toBe(clock.elapsed());
  });

  it("AC-12: agentEventSchema 是可复用的 discriminated union,合法事件通过且非法事件失败", async () => {
    expect(agentEventSchema.def.type).toBe("union");
    expect(agentEventSchema.def.discriminator).toBe("type");
    const base = { runId: "r", seq: 1, ts: "2026-01-01T00:00:00.000Z" };
    const samples: AgentEvent[] = [
      { ...base, type: "run_started", limits: { ...DEFAULT_LIMITS } },
      { ...base, type: "turn_started", turn: 1 },
      {
        ...base,
        type: "assistant_message",
        textLength: 1,
        toolCallCount: 0,
        usage: { inputTokens: 1, outputTokens: 0 },
      },
      {
        ...base,
        type: "tool_call_started",
        callId: "c",
        name: "lookup",
        sideEffect: "read",
        inputSummary: "{}",
      },
      {
        ...base,
        type: "tool_call_finished",
        callId: "c",
        name: "lookup",
        ok: true,
        durationMs: 1,
        trust: "untrusted",
        outputBytes: 0,
      },
      { ...base, type: "tool_call_denied", callId: "c", name: "lookup", reason: "no" },
      {
        ...base,
        type: "run_finished",
        status: "completed",
        turns: 1,
        toolCalls: 0,
        usage: { inputTokens: 1, outputTokens: 0 },
        durationMs: 1,
      },
      { ...base, type: "waiting_confirm" },
    ];
    for (const sample of samples) {
      expect(agentEventSchema.parse(sample)).toEqual(sample);
    }
    expect(agentEventSchema.safeParse({ ...base, type: "nope" }).success).toBe(false);
    expect(agentEventSchema.safeParse({ ...base, type: "turn_started", seq: 0, turn: 1 }).success).toBe(false);
    expect(agentEventSchema.safeParse({ ...base, type: "run_started", limits: { maxTurns: 1 } }).success).toBe(false);
    expect(
      agentEventSchema.safeParse({
        ...base,
        type: "tool_call_started",
        callId: "c",
        name: "lookup",
        sideEffect: "nope",
        inputSummary: "",
      }).success,
    ).toBe(false);

    const { events, sink } = collect();
    await run(new FakeModelClient([textResponse("ok")]), { sink, newRunId: () => "live" });
    expect(events.map((event) => event.type)).not.toContain("waiting_confirm");
    for (const event of events) {
      expect(agentEventSchema.parse(event)).toEqual(event);
    }
  });
});
