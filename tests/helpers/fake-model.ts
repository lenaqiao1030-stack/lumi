import type { ModelClient, ModelResponse, ToolCall } from "../../src/agent/index.js";

type CompleteRequest = Parameters<ModelClient["complete"]>[0];

export type ScriptedStep =
  | ModelResponse
  | ((request: CompleteRequest) => ModelResponse | Promise<ModelResponse>);

const usage = { inputTokens: 1, outputTokens: 1 };

export function textResponse(text: string): ModelResponse {
  return { text, toolCalls: [], usage };
}

export function toolResponse(toolCalls: ToolCall[], text = ""): ModelResponse {
  return { text, toolCalls, usage };
}

export class FakeModelClient implements ModelClient {
  readonly requests: CompleteRequest[] = [];

  private index = 0;

  constructor(private readonly steps: readonly ScriptedStep[]) {}

  async complete(request: CompleteRequest): Promise<ModelResponse> {
    this.requests.push({
      ...request,
      messages: request.messages.map((message) => structuredClone(message)),
    });
    const step = this.steps[this.index];
    this.index += 1;
    if (step === undefined) {
      throw new Error(`FakeModelClient has no scripted response for turn ${this.index}`);
    }
    if (typeof step === "function") {
      return await step(request);
    }
    return step;
  }
}
