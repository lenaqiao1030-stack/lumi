import { afterEach, describe, expect, it, vi } from "vitest";
import { runAgent } from "../../src/agent/index.js";
import type { Message, ModelClient, ToolContext, ToolDefinition, ToolOutput } from "../../src/agent/index.js";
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
  timeoutMs = 100_000,
): ToolDefinition {
  return {
    name,
    description: name,
    inputSchema: acceptInput,
    sideEffect: "read",
    timeoutMs,
    execute,
  };
}

function toolMessages(messages: Message[]): Array<Extract<Message, { role: "tool" }>> {
  return messages.filter((message) => message.role === "tool");
}

function run(
  model: ModelClient,
  extra: {
    tools?: ToolDefinition[];
    limits?: Parameters<typeof runAgent>[0]["limits"];
    signal?: AbortSignal;
    maxTurns?: number;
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
  });
}

function rejectOnAbort(signal: AbortSignal): Promise<never> {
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

describe("runAgent budgets", () => {
  it("AC-2: 超过 limits.maxTurns 时以 max_turns 结束并返回已有 messages", async () => {
    const maxTurns = 2;
    let calls = 0;
    const tool = defineTool("echo", async () => {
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

    const result = await run(model, { tools: [tool], maxTurns: 9, limits: { maxTurns } });

    expect(result.status).toBe("max_turns");
    expect(result.turns).toBe(maxTurns);
    expect(model.requests).toHaveLength(maxTurns);
    expect(result.messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ role: "user", content: "hi" })]),
    );
    expect(toolMessages(result.messages).map((message) => message.content)).toEqual(["r1", "r2"]);
  });

  it("AC-3: 超过 maxToolCalls 时超限调用不执行并以 max_tool_calls 结束", async () => {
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
      () => {
        throw new Error("should not call the model again");
      },
    ]);

    const result = await run(model, { tools: [tool], limits: { maxToolCalls: 1 } });

    expect(executed).toEqual(["1"]);
    expect(result.status).toBe("max_tool_calls");
    expect(model.requests).toHaveLength(1);
    expect(toolMessages(result.messages).map((message) => message.callId)).toEqual(["c1"]);
  });

  it("AC-4: 累计 token 超过 maxTotalTokens 时在下一次模型调用前以 budget_exhausted 结束", async () => {
    let ran = false;
    const tool = defineTool("echo", async () => {
      ran = true;
      return { content: "partial" };
    });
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

    const result = await run(model, { tools: [tool], limits: { maxTotalTokens: 6 } });

    expect(ran).toBe(true);
    expect(result.status).toBe("budget_exhausted");
    expect(model.requests).toHaveLength(1);
    expect(toolMessages(result.messages).map((message) => message.content)).toEqual(["partial"]);
  });

  it("AC-5: 超过 maxDurationMs 时以 timeout 结束,进行中的模型调用与工具调用收到 abort", async () => {
    vi.useFakeTimers();
    const maxDurationMs = 5_000;

    let modelSignal: AbortSignal | undefined;
    const model: ModelClient = {
      complete(request) {
        modelSignal = request.signal;
        return rejectOnAbort(request.signal);
      },
    };
    const modelRun = run(model, { limits: { maxDurationMs } });
    await vi.advanceTimersByTimeAsync(0);
    expect(modelSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(maxDurationMs);
    const modelResult = await modelRun;
    expect(modelResult.status).toBe("timeout");
    expect(modelSignal?.aborted).toBe(true);

    let toolSignal: AbortSignal | undefined;
    let toolStarted = false;
    const tool = defineTool("slow", (_input, ctx) => {
      toolStarted = true;
      toolSignal = ctx.signal;
      return rejectOnAbort(ctx.signal);
    });
    const toolModel = new FakeModelClient([
      toolResponse([{ id: "c1", name: "slow", input: {} }]),
      () => {
        throw new Error("should not call the model again");
      },
    ]);
    const toolRun = run(toolModel, { tools: [tool], limits: { maxDurationMs } });
    await vi.advanceTimersByTimeAsync(0);
    expect(toolStarted).toBe(true);
    expect(toolSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(maxDurationMs);
    const toolResult = await toolRun;
    expect(toolResult.status).toBe("timeout");
    expect(toolSignal?.aborted).toBe(true);
    expect(toolModel.requests).toHaveLength(1);
  });

  it("AC-6: 外部 AbortSignal 取消进行中的模型调用与工具调用,以 aborted 结束且 Promise 会落定", async () => {
    let modelSignal: AbortSignal | undefined;
    let modelSettled = false;
    let markModelStarted: () => void = () => {};
    const modelStarted = new Promise<void>((resolve) => {
      markModelStarted = resolve;
    });
    const modelController = new AbortController();
    const model: ModelClient = {
      complete(request) {
        modelSignal = request.signal;
        markModelStarted();
        return rejectOnAbort(request.signal).then(
          () => textResponse("late"),
          (error: unknown) => {
            modelSettled = true;
            throw error;
          },
        );
      },
    };
    const modelRun = run(model, { signal: modelController.signal, limits: { maxDurationMs: 60_000 } });
    await modelStarted;
    expect(modelSignal?.aborted).toBe(false);
    modelController.abort();
    const modelResult = await modelRun;
    expect(modelResult.status).toBe("aborted");
    expect(modelSignal?.aborted).toBe(true);
    expect(modelSettled).toBe(true);

    let toolSignal: AbortSignal | undefined;
    let toolSettled = false;
    let markToolStarted: () => void = () => {};
    const toolStarted = new Promise<void>((resolve) => {
      markToolStarted = resolve;
    });
    const tool = defineTool("slow", (_input, ctx) => {
      toolSignal = ctx.signal;
      markToolStarted();
      return rejectOnAbort(ctx.signal).then(
        () => ({ content: "late" }),
        (error: unknown) => {
          toolSettled = true;
          throw error;
        },
      );
    });
    const toolController = new AbortController();
    const toolModel = new FakeModelClient([
      toolResponse([{ id: "c1", name: "slow", input: {} }]),
      textResponse("should-not-run"),
    ]);
    const toolRun = run(toolModel, {
      tools: [tool],
      signal: toolController.signal,
      limits: { maxDurationMs: 60_000 },
    });
    await toolStarted;
    expect(toolSignal?.aborted).toBe(false);
    toolController.abort();
    const toolResult = await toolRun;
    expect(toolResult.status).toBe("aborted");
    expect(toolSignal?.aborted).toBe(true);
    expect(toolSettled).toBe(true);
    expect(toolModel.requests).toHaveLength(1);
  });

  it("AC-6: 调用前已经 abort 的信号以 aborted 结束,不调用模型,也不留下未完成的运行", async () => {
    const controller = new AbortController();
    controller.abort();
    const model = new FakeModelClient([textResponse("不会被调用")]);

    const result = await run(model, { signal: controller.signal });

    expect(result.status).toBe("aborted");
    expect(model.requests).toHaveLength(0);
    expect(result.turns).toBe(0);
  });
});
