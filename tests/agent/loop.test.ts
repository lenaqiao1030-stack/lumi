import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAgent } from "../../src/agent/index.js";
import type { Message, ToolContext, ToolDefinition, ToolOutput } from "../../src/agent/index.js";
import { FakeModelClient, textResponse, toolResponse } from "../helpers/fake-model.js";

afterEach(() => {
  vi.useRealTimers();
});

type ToolMessage = Extract<Message, { role: "tool" }>;
type Query = { query: string };

class InputSchemaError extends Error {
  readonly issues: Array<{ message: string }>;

  constructor(message: string) {
    super(message);
    this.name = "InputSchemaError";
    this.issues = [{ message }];
  }
}

function receivedOf(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  return typeof value;
}

class QueryInputSchema {
  constructor(private readonly trim: boolean) {}

  parse(input: unknown): Query {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new InputSchemaError(`Expected object, received ${receivedOf(input)}`);
    }
    const record = input as Record<string, unknown>;
    if (typeof record.query !== "string") {
      throw new InputSchemaError(`Expected string, received ${receivedOf(record.query)}`);
    }
    const query = this.trim ? record.query.trim() : record.query;
    return { query };
  }

  safeParse(
    input: unknown,
  ): { success: true; data: Query } | { success: false; error: InputSchemaError } {
    try {
      return { success: true, data: this.parse(input) };
    } catch (error) {
      if (error instanceof InputSchemaError) {
        return { success: false, error };
      }
      throw error;
    }
  }
}

class EmptyInputSchema {
  parse(input: unknown): Record<string, never> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new InputSchemaError(`Expected object, received ${receivedOf(input)}`);
    }
    return {};
  }

  safeParse(
    input: unknown,
  ):
    | { success: true; data: Record<string, never> }
    | { success: false; error: InputSchemaError } {
    try {
      return { success: true, data: this.parse(input) };
    } catch (error) {
      if (error instanceof InputSchemaError) {
        return { success: false, error };
      }
      throw error;
    }
  }
}

function querySchema(options?: { trim?: boolean }): ToolDefinition<Query>["inputSchema"] {
  return new QueryInputSchema(options?.trim === true) as ToolDefinition<Query>["inputSchema"];
}

function emptySchema(): ToolDefinition<Record<string, never>>["inputSchema"] {
  return new EmptyInputSchema() as ToolDefinition<Record<string, never>>["inputSchema"];
}

function validationReason(schema: ToolDefinition<Query>["inputSchema"], input: unknown): string {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    throw new Error("fixture should fail validation");
  }
  const message = parsed.error.issues[0]?.message;
  if (message === undefined || message.length === 0) {
    throw new Error("fixture should expose a validation reason");
  }
  return message;
}

function defineTool<I>(
  name: string,
  inputSchema: ToolDefinition<I>["inputSchema"],
  execute: (input: I, ctx: ToolContext) => Promise<ToolOutput>,
  timeoutMs = 1_000,
): ToolDefinition<I> {
  return {
    name,
    description: name,
    inputSchema,
    sideEffect: "read",
    timeoutMs,
    execute,
  };
}

function toolMessages(messages: Message[]): ToolMessage[] {
  return messages.filter((message): message is ToolMessage => message.role === "tool");
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function run(
  model: FakeModelClient,
  options: {
    tools?: Array<ToolDefinition<Query> | ToolDefinition<Record<string, never>>>;
    hooks?: Parameters<typeof runAgent>[0]["hooks"];
    input?: string;
    maxTurns?: number;
  } = {},
) {
  return runAgent({
    model,
    system: "system",
    tools: options.tools ?? [],
    hooks: options.hooks,
    input: options.input ?? "hello",
    maxTurns: options.maxTurns ?? 4,
  });
}

describe("runAgent", () => {
  it("AC-1: 模型返回不含工具调用的文本时以 completed 结束且 finalText 等于该文本", async () => {
    const model = new FakeModelClient([textResponse("今日简报")]);

    const result = await run(model, { input: "看今天" });

    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("今日简报");
    expect(model.requests).toHaveLength(1);
  });

  it("AC-2: 按 inputSchema 解析输入并执行工具,下一轮模型请求能看到回填的 tool 消息", async () => {
    const seen: Query[] = [];
    const tool = defineTool("lookup", querySchema({ trim: true }), async (input) => {
      seen.push(input);
      return { content: "found" };
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "call-1", name: "lookup", input: { query: "  lumi  " } }]),
      textResponse("done"),
    ]);

    const result = await run(model, { tools: [tool], input: "search lumi" });

    expect(seen).toEqual([{ query: "lumi" }]);
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("done");
    expect(model.requests[1]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "user", content: "search lumi" }),
        expect.objectContaining({
          role: "tool",
          callId: "call-1",
          name: "lookup",
          content: "found",
        }),
      ]),
    );
  });

  it("AC-3: 同一轮多个调用按顺序串行执行,回填顺序与调用顺序一致", async () => {
    const events: string[] = [];
    const gateA = deferred();
    const gateB = deferred();
    const alpha = defineTool("alpha", emptySchema(), async () => {
      events.push("a-start");
      await gateA.promise;
      events.push("a-end");
      return { content: "A" };
    });
    const beta = defineTool("beta", emptySchema(), async () => {
      events.push("b-start");
      await gateB.promise;
      events.push("b-end");
      return { content: "B" };
    });
    const model = new FakeModelClient([
      toolResponse([
        { id: "call-a", name: "alpha", input: {} },
        { id: "call-b", name: "beta", input: {} },
      ]),
      textResponse("done"),
    ]);

    const pending = run(model, { tools: [alpha, beta], input: "go" });
    await vi.waitUntil(() => events.includes("a-start"));
    expect(events).toEqual(["a-start"]);
    gateA.resolve();
    await vi.waitUntil(() => events.includes("b-start"));
    expect(events).toEqual(["a-start", "a-end", "b-start"]);
    gateB.resolve();

    const result = await pending;

    expect(events).toEqual(["a-start", "a-end", "b-start", "b-end"]);
    expect(result.status).toBe("completed");
    expect(
      toolMessages(result.messages).map((message) => ({
        callId: message.callId,
        content: message.content,
      })),
    ).toEqual([
      { callId: "call-a", content: "A" },
      { callId: "call-b", content: "B" },
    ]);
  });

  it("AC-4: 未知工具名回填 isError 为 true 的 tool 消息,循环继续且不抛异常", async () => {
    let executed = false;
    const known = defineTool("known", emptySchema(), async () => {
      executed = true;
      return { content: "nope" };
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "call-x", name: "missing-tool", input: {} }]),
      textResponse("still going"),
    ]);

    const result = await run(model, { tools: [known], input: "try" });

    expect(executed).toBe(false);
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("still going");
    expect(toolMessages(result.messages)).toEqual([
      expect.objectContaining({
        role: "tool",
        callId: "call-x",
        name: "missing-tool",
        isError: true,
      }),
    ]);
    expect(model.requests[1]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "tool",
          callId: "call-x",
          name: "missing-tool",
          isError: true,
        }),
      ]),
    );
  });

  it("AC-5: 输入不满足 inputSchema 时回填校验失败原因且不执行工具", async () => {
    const schema = querySchema();
    const invalid = { query: 1 };
    const reason = validationReason(schema, invalid);
    let executed = false;
    const tool = defineTool("lookup", schema, async () => {
      executed = true;
      return { content: "should-not-run" };
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "call-bad", name: "lookup", input: invalid }]),
      textResponse("after invalid"),
    ]);

    const result = await run(model, { tools: [tool], input: "bad input" });

    expect(executed).toBe(false);
    expect(result.status).toBe("completed");
    const [message] = toolMessages(result.messages);
    expect(message).toMatchObject({ callId: "call-bad", name: "lookup" });
    expect(message?.content).toContain(reason);
    const echoed = model.requests[1]?.messages.find(
      (entry): entry is ToolMessage => entry.role === "tool" && entry.callId === "call-bad",
    );
    expect(echoed?.content).toContain(reason);
  });

  it("AC-6: 工具抛异常时回填 isError 为 true 并继续循环", async () => {
    const tool = defineTool("explode", emptySchema(), async () => {
      throw new Error("tool exploded");
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "call-err", name: "explode", input: {} }]),
      textResponse("recovered"),
    ]);

    const result = await run(model, { tools: [tool], input: "boom" });

    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("recovered");
    expect(toolMessages(result.messages)).toEqual([
      expect.objectContaining({ callId: "call-err", name: "explode", isError: true }),
    ]);
    expect(model.requests).toHaveLength(2);
  });

  it("AC-6: 超过 timeoutMs 时回填 isError 为 true 并继续循环", async () => {
    vi.useFakeTimers();
    const timeoutMs = 60_000;
    let started = false;
    const tool = defineTool(
      "slow",
      emptySchema(),
      () => {
        started = true;
        return new Promise<ToolOutput>(() => {});
      },
      timeoutMs,
    );
    const model = new FakeModelClient([
      toolResponse([{ id: "call-slow", name: "slow", input: {} }]),
      textResponse("continued"),
    ]);

    const pending = run(model, { tools: [tool], input: "wait" });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(timeoutMs);
    const result = await pending;

    expect(started).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("continued");
    expect(toolMessages(result.messages)).toEqual([
      expect.objectContaining({ callId: "call-slow", name: "slow", isError: true }),
    ]);
    expect(model.requests).toHaveLength(2);
  });

  it("AC-7: preToolUse 返回 deny 时不执行工具并回填包含 reason 的消息", async () => {
    let executed = false;
    const tool = defineTool("lookup", querySchema(), async () => {
      executed = true;
      return { content: "nope" };
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "call-deny", name: "lookup", input: { query: "secret" } }]),
      textResponse("denied-and-continued"),
    ]);

    const result = await run(model, {
      tools: [tool],
      input: "deny me",
      hooks: {
        preToolUse: async () => ({ decision: "deny", reason: "policy-deny-42" }),
      },
    });

    expect(executed).toBe(false);
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("denied-and-continued");
    const [message] = toolMessages(result.messages);
    expect(message).toMatchObject({ callId: "call-deny", name: "lookup" });
    expect(message?.content).toContain("policy-deny-42");
  });

  it("AC-7: preToolUse 返回 allow 并带 input 时使用改写后且再次通过 inputSchema 的输入", async () => {
    const seen: Query[] = [];
    const tool = defineTool("lookup", querySchema({ trim: true }), async (input) => {
      seen.push(input);
      return { content: "used" };
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "call-rewrite", name: "lookup", input: { query: "  before  " } }]),
      textResponse("rewritten"),
    ]);

    const result = await run(model, {
      tools: [tool],
      input: "rewrite",
      hooks: {
        preToolUse: async () => ({
          decision: "allow",
          input: { query: "  after  ", extra: true },
        }),
      },
    });

    expect(seen).toEqual([{ query: "after" }]);
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("rewritten");
    expect(toolMessages(result.messages)).toEqual([
      expect.objectContaining({ callId: "call-rewrite", name: "lookup", content: "used" }),
    ]);
  });

  it("AC-7: 改写后的输入未通过 inputSchema 时不执行工具并回填校验失败原因", async () => {
    const schema = querySchema();
    const rewritten = { query: 9 };
    const reason = validationReason(schema, rewritten);
    let executed = false;
    const tool = defineTool("lookup", schema, async () => {
      executed = true;
      return { content: "should-not-run" };
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "call-recheck", name: "lookup", input: { query: "ok" } }]),
      textResponse("rejected rewrite"),
    ]);

    const result = await run(model, {
      tools: [tool],
      input: "recheck",
      hooks: {
        preToolUse: async () => ({ decision: "allow", input: rewritten }),
      },
    });

    expect(executed).toBe(false);
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("rejected rewrite");
    const [message] = toolMessages(result.messages);
    expect(message).toMatchObject({ callId: "call-recheck", name: "lookup" });
    expect(message?.content).toContain(reason);
  });

  it("AC-8: preToolUse 抛异常时按 deny 处理且不执行工具", async () => {
    let executed = false;
    const tool = defineTool("danger", emptySchema(), async () => {
      executed = true;
      return { content: "ran" };
    });
    const model = new FakeModelClient([
      toolResponse([{ id: "call-hook", name: "danger", input: {} }]),
      textResponse("hook-threw"),
    ]);

    const result = await run(model, {
      tools: [tool],
      input: "hook",
      hooks: {
        preToolUse: async () => {
          throw new Error("preToolUse blew up");
        },
      },
    });

    expect(executed).toBe(false);
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("hook-threw");
    expect(model.requests).toHaveLength(2);
    expect(toolMessages(result.messages)).toEqual([
      expect.objectContaining({ role: "tool", callId: "call-hook", name: "danger" }),
    ]);
    expect(model.requests[1]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "tool", callId: "call-hook", name: "danger" }),
      ]),
    );
  });

  it("AC-8: postToolUse 在成功与失败的工具执行后被调用,其异常不影响循环", async () => {
    const seen: Array<{ name: string; content: string; isError: boolean }> = [];
    const ok = defineTool("ok", emptySchema(), async () => ({ content: "ok-result" }));
    const bad = defineTool("bad", emptySchema(), async () => {
      throw new Error("bad tool");
    });
    const model = new FakeModelClient([
      toolResponse([
        { id: "call-ok", name: "ok", input: {} },
        { id: "call-bad", name: "bad", input: {} },
      ]),
      textResponse("after-post"),
    ]);

    const result = await run(model, {
      tools: [ok, bad],
      input: "post",
      hooks: {
        postToolUse: async (call, output) => {
          seen.push({
            name: call.name,
            content: output.content,
            isError: output.isError === true,
          });
          throw new Error("post failed");
        },
      },
    });

    expect(seen.map((entry) => entry.name)).toEqual(["ok", "bad"]);
    expect(seen[0]).toEqual({ name: "ok", content: "ok-result", isError: false });
    expect(seen[1]).toMatchObject({ name: "bad", isError: true });
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("after-post");
    const messages = toolMessages(result.messages);
    expect(messages[0]).toMatchObject({ callId: "call-ok", content: "ok-result" });
    expect(messages[1]).toMatchObject({ callId: "call-bad", isError: true });
  });

  it("AC-9: tool 消息保留输出的 trust,未给出时为 untrusted", async () => {
    const trusted = defineTool("alpha", emptySchema(), async () => ({
      content: "public",
      trust: "trusted",
    }));
    const omitted = defineTool("beta", emptySchema(), async () => ({ content: "page" }));
    const model = new FakeModelClient([
      toolResponse([
        { id: "call-trusted", name: "alpha", input: {} },
        { id: "call-omitted", name: "beta", input: {} },
      ]),
      textResponse("trust-done"),
    ]);

    const result = await run(model, { tools: [trusted, omitted], input: "trust" });

    expect(
      toolMessages(result.messages).map((message) => ({
        callId: message.callId,
        content: message.content,
        trust: message.trust,
      })),
    ).toEqual([
      { callId: "call-trusted", content: "public", trust: "trusted" },
      { callId: "call-omitted", content: "page", trust: "untrusted" },
    ]);
  });

  it("AC-10: 达到 maxTurns 时返回 max_turns 与已有 messages 且不抛异常", async () => {
    const maxTurns = 2;
    let calls = 0;
    const tool = defineTool("echo", emptySchema(), async () => {
      calls += 1;
      return { content: `r${calls}` };
    });
    const model = new FakeModelClient([
      () => toolResponse([{ id: "c1", name: "echo", input: {} }]),
      () => toolResponse([{ id: "c2", name: "echo", input: {} }]),
      () => {
        throw new Error("exceeded maxTurns");
      },
    ]);

    const result = await run(model, { tools: [tool], input: "hi", maxTurns });

    expect(result.status).toBe("max_turns");
    expect(result.turns).toBe(maxTurns);
    expect(model.requests).toHaveLength(maxTurns);
    expect(result.messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ role: "user", content: "hi" })]),
    );
    expect(toolMessages(result.messages).map((message) => message.content)).toEqual(["r1", "r2"]);
  });

  it("AC-11: complete 抛异常时返回 error、已有 messages 与错误信息且不向上抛出", async () => {
    const tool = defineTool("echo", emptySchema(), async () => ({ content: "partial" }));
    const model = new FakeModelClient([
      toolResponse([{ id: "c1", name: "echo", input: {} }]),
      () => {
        throw new Error("upstream failed");
      },
    ]);

    const result = await run(model, { tools: [tool], input: "hi" });

    expect(result.status).toBe("error");
    expect(result.error).toContain("upstream failed");
    expect(result.messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ role: "user", content: "hi" })]),
    );
    expect(toolMessages(result.messages).map((message) => message.content)).toEqual(["partial"]);
  });

  it("AC-2: zod inputSchema 把解析后的数据交给工具,下一轮能看到回填", async () => {
    const seen: Query[] = [];
    const tool: ToolDefinition<Query> = {
      name: "lookup",
      description: "lookup",
      inputSchema: z.object({ query: z.string().trim() }),
      sideEffect: "read",
      timeoutMs: 1_000,
      execute: async (input) => {
        seen.push(input);
        return { content: "found" };
      },
    };
    const model = new FakeModelClient([
      toolResponse([{ id: "call-zod", name: "lookup", input: { query: "  lumi  ", extra: true } }]),
      textResponse("done"),
    ]);

    const result = await run(model, { tools: [tool], input: "search" });

    expect(seen).toEqual([{ query: "lumi" }]);
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("done");
    expect(model.requests[1]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "tool",
          callId: "call-zod",
          name: "lookup",
          content: "found",
        }),
      ]),
    );
  });

  it("AC-5: zod inputSchema 校验失败时回填 issue message 且不执行工具", async () => {
    const schema = z.object({ query: z.string() });
    const invalid = { query: 1 };
    const parsed = schema.safeParse(invalid);
    if (parsed.success) {
      throw new Error("fixture should fail validation");
    }
    const reason = parsed.error.issues[0]?.message;
    if (reason === undefined || reason.length === 0) {
      throw new Error("fixture should expose a validation reason");
    }
    let executed = false;
    const tool: ToolDefinition<Query> = {
      name: "lookup",
      description: "lookup",
      inputSchema: schema,
      sideEffect: "read",
      timeoutMs: 1_000,
      execute: async () => {
        executed = true;
        return { content: "should-not-run" };
      },
    };
    const model = new FakeModelClient([
      toolResponse([{ id: "call-zod-bad", name: "lookup", input: invalid }]),
      textResponse("after invalid"),
    ]);

    const result = await run(model, { tools: [tool], input: "bad" });

    expect(executed).toBe(false);
    expect(result.status).toBe("completed");
    const [message] = toolMessages(result.messages);
    expect(message?.content).toContain(reason);
  });
});
