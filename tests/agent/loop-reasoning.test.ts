import { describe, expect, it } from "vitest";
import {
  runAgent,
  type AgentEvent,
  type EventSink,
  type Message,
  type ModelClient,
  type ModelResponse,
  type ToolContext,
  type ToolDefinition,
  type ToolOutput,
} from "../../src/agent/index.js";
import { textResponse } from "../helpers/fake-model.js";

const acceptInput = {
  safeParse(input: unknown) {
    return { success: true as const, data: input };
  },
};

function defineTool(
  execute: (input: unknown, ctx: ToolContext) => Promise<ToolOutput>,
): ToolDefinition {
  return {
    name: "noop",
    description: "noop",
    inputSchema: acceptInput,
    sideEffect: "read",
    timeoutMs: 1_000,
    execute,
  };
}

function collectEvents(): { events: AgentEvent[]; sink: EventSink } {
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

function assistantMessages(messages: Message[]): Array<Extract<Message, { role: "assistant" }>> {
  return messages.filter(
    (message): message is Extract<Message, { role: "assistant" }> => message.role === "assistant",
  );
}

describe("runAgent reasoning", () => {
  it("AC-10: loop 把 ModelResponse.reasoning 保留进 assistant 消息并在下一次 complete 中可见", async () => {
    const requests: Array<{ messages: Message[] }> = [];
    const model: ModelClient = {
      async complete(req) {
        requests.push({ messages: req.messages.map((message) => structuredClone(message)) });
        if (requests.length === 1) {
          const response = {
            text: "",
            toolCalls: [{ id: "call_r", name: "noop", input: {} }],
            usage: { inputTokens: 3, outputTokens: 2 },
            reasoning: "先调用 noop 工具",
          } as ModelResponse;
          return response;
        }
        return { text: "完成", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const tool = defineTool(async () => ({ content: "工具输出", trust: "untrusted" }));
    const result = await runAgent({
      model,
      system: "system",
      tools: [tool],
      input: "请执行",
      maxTurns: 4,
    });

    expect(result.status).toBe("completed");
    const assistant = assistantMessages(result.messages);
    expect(assistant[0]?.reasoning).toBe("先调用 noop 工具");
    const secondUserMessages = requests[1]?.messages;
    expect(secondUserMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          reasoning: "先调用 noop 工具",
        }),
      ]),
    );
  });

  it("AC-10: 没有 reasoning 时 assistant 消息结构与改动前一致", async () => {
    const requests: Array<{ messages: Message[] }> = [];
    const model: ModelClient = {
      async complete(req) {
        requests.push({ messages: req.messages });
        return textResponse(requests.length === 1 ? "答案" : "unused");
      },
    };
    const result = await runAgent({
      model,
      system: "system",
      tools: [],
      input: "简单问题",
      maxTurns: 2,
    });

    expect(result.status).toBe("completed");
    const assistant = assistantMessages(result.messages)[0];
    expect(assistant).toEqual({
      role: "assistant",
      content: "答案",
      toolCalls: [],
    });
    expect(assistant).not.toHaveProperty("reasoning");
  });

  it("AC-10: 任何事件里都不含思考内容", async () => {
    const reasoning = "这一步只在 messages 中流转";
    const model: ModelClient = {
      async complete() {
        return {
          text: "结束",
          toolCalls: [],
          usage: { inputTokens: 1, outputTokens: 1 },
          reasoning,
        } as ModelResponse;
      },
    };
    const { events, sink } = collectEvents();
    await runAgent({
      model,
      system: "system",
      tools: [],
      input: "请思考",
      maxTurns: 1,
      sink,
      newRunId: () => "run-no-thought-in-events",
    });

    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(reasoning);
    for (const event of events) {
      expect(event).not.toHaveProperty("reasoning");
    }
  });
});