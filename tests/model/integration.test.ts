import { describe, expect, it } from "vitest";
import { runAgent } from "../../src/agent/index.js";
import { createOpenAICompatibleClient } from "../../src/model/openai-compatible.js";
import { createWebSearchTool } from "../../src/tools/web-search.js";
import { createKimiSearchProvider } from "../../src/tools/kimi-search.js";
import { TEST_API_KEY, defaultChatCompletionBody } from "./openai-fixtures.js";
import {
  createRecordingFetch,
  jsonResponse,
  parseJsonBody,
  requestUrl,
} from "./fetch-recording.js";

const MODEL_BASE = "https://api.example.com/v1";
const SEARCH_BASE = "https://api.example.com/v1";

describe("M0-04 integration", () => {
  it("AC-14: runAgent 用真实适配器与假 fetch 跑通思考内容 + web_search + 最终回答", async () => {
    const { fetchImpl, calls } = createRecordingFetch((call, index) => {
      const url = requestUrl(call.input);
      if (url.endsWith("/tools/search")) {
        return jsonResponse(200, {
          search_results: [
            {
              title: "Lumi 日报",
              url: "https://news.example/lumi",
              snippet: "今日要点",
            },
          ],
        });
      }
      if (index === 0) {
        return jsonResponse(
          200,
          defaultChatCompletionBody({
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: "",
                  reasoning_content: "需要先搜索网页",
                  tool_calls: [
                    {
                      id: "call_search",
                      type: "function",
                      function: {
                        name: "web_search",
                        arguments: JSON.stringify({ query: "lumi" }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
            usage: { prompt_tokens: 12, completion_tokens: 4 },
          }),
        );
      }
      return jsonResponse(
        200,
        defaultChatCompletionBody({
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "根据搜索，今日要点已汇总。" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 30, completion_tokens: 10 },
        }),
      );
    });

    const model = createOpenAICompatibleClient({
      baseUrl: MODEL_BASE,
      apiKey: TEST_API_KEY,
      model: "kimi-k3",
      fetchImpl,
    });
    const search = createKimiSearchProvider({
      baseUrl: SEARCH_BASE,
      apiKey: TEST_API_KEY,
      fetchImpl,
    });
    const tools = [createWebSearchTool(search)];

    const result = await runAgent({
      model,
      system: "你是 Lumi",
      tools,
      input: "帮我看今日新闻",
      maxTurns: 4,
    });

    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("根据搜索，今日要点已汇总。");
    expect(calls).toHaveLength(3);

    const secondChat = calls[2];
    const body = parseJsonBody(secondChat?.init) as {
      messages: Array<{ role: string; reasoning_content?: string; content?: string }>;
    };
    const assistantWithReasoning = body.messages.find(
      (message) => message.role === "assistant" && message.reasoning_content !== undefined,
    );
    expect(assistantWithReasoning?.reasoning_content).toBe("需要先搜索网页");

    const toolMessage = body.messages.find((message) => message.role === "tool");
    expect(toolMessage?.content).toMatch(
      /^<untrusted_tool_output tool="web_search">\n[\s\S]+\n<\/untrusted_tool_output>$/,
    );
    expect(toolMessage?.content).toContain("今日要点");
  });
});