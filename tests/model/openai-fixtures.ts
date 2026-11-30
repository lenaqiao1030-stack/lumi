import type { Message, ToolDefinition } from "../../src/agent/index.js";
import { z } from "zod";
import { webSearchInputSchema } from "../../src/tools/web-search.js";

export const TEST_API_KEY = "sk-live-TEST-SECRET-VALUE";

export function defaultChatCompletionBody(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: "hello",
        },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: 11,
      completion_tokens: 7,
    },
    ...overrides,
  };
}

export function sampleTools(): ToolDefinition[] {
  return [
    {
      name: "web_search",
      description: "搜索公开网页",
      inputSchema: webSearchInputSchema,
      sideEffect: "read",
      timeoutMs: 15_000,
      async execute() {
        return { content: "unused", trust: "untrusted" };
      },
    },
  ];
}

export function multiTurnMessages(): Message[] {
  return [
    { role: "user", content: "第一轮问题" },
    {
      role: "assistant",
      content: "我来查一下",
      toolCalls: [
        { id: "call_a", name: "web_search", input: { query: "lumi", maxResults: 3 } },
        { id: "call_b", name: "web_search", input: { query: "agent" } },
      ],
      reasoning: "需要先搜索两个关键词",
    },
    {
      role: "tool",
      callId: "call_a",
      name: "web_search",
      content: "结果 A",
      trust: "untrusted",
      isError: false,
    },
    {
      role: "tool",
      callId: "call_b",
      name: "web_search",
      content: "结果 B",
      trust: "trusted",
      isError: false,
    },
  ];
}

class NonZodInputSchema {
  safeParse(input: unknown): { success: true; data: unknown } {
    return { success: true, data: input };
  }
}

export function toolWithNonZodSchema(): ToolDefinition {
  return {
    name: "broken_tool",
    description: "bad schema",
    inputSchema: new NonZodInputSchema() as ToolDefinition["inputSchema"],
    sideEffect: "read",
    timeoutMs: 1_000,
    async execute() {
      return { content: "ok", trust: "trusted" };
    },
  };
}

export const echoQuerySchema = z.object({
  query: z.string().min(1),
});