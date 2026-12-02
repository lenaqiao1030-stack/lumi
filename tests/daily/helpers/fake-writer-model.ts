import type { ModelClient, ModelResponse, ToolCall } from "../../../src/agent/index.js";
import { ModelHttpError } from "../../../src/model/index.js";

type CompleteRequest = Parameters<ModelClient["complete"]>[0];

export type ScriptedStep =
  | ModelResponse
  | ((request: CompleteRequest) => ModelResponse | Promise<ModelResponse>);

/** 每次 complete 使用独立 usage,便于断言累加。 */
export function modelText(
  text: string,
  usage: { inputTokens: number; outputTokens: number } = { inputTokens: 11, outputTokens: 7 },
): ModelResponse {
  return { text, toolCalls: [], usage };
}

export function modelTools(toolCalls: ToolCall[], text = ""): ModelResponse {
  return { text, toolCalls, usage: { inputTokens: 0, outputTokens: 0 } };
}

export class ScriptedModelClient implements ModelClient {
  readonly requests: CompleteRequest[] = [];

  private index = 0;

  constructor(private readonly steps: readonly ScriptedStep[]) {}

  async complete(request: CompleteRequest): Promise<ModelResponse> {
    this.requests.push({
      ...request,
      messages: request.messages.map((message) => structuredClone(message)),
      tools: [...request.tools],
    });
    const step = this.steps[this.index];
    this.index += 1;
    if (step === undefined) {
      throw new Error(`ScriptedModelClient has no scripted response for turn ${this.index}`);
    }
    if (typeof step === "function") {
      return await step(request);
    }
    return step;
  }
}

export class FailingModelClient implements ModelClient {
  readonly requests: CompleteRequest[] = [];

  constructor(private readonly message: string) {}

  async complete(request: CompleteRequest): Promise<ModelResponse> {
    this.requests.push({
      ...request,
      messages: request.messages.map((message) => structuredClone(message)),
      tools: [...request.tools],
    });
    throw new ModelHttpError(502, this.message, "Bearer sk-secret-should-not-leak");
  }
}