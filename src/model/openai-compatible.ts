import type { Message, ModelClient, ModelResponse, ToolCall, ToolDefinition } from "../agent/types.js";
import { z } from "zod";

const REASONING_EFFORTS = ["low", "high", "max"] as const;

type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export interface OpenAICompatibleConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetchImpl: typeof fetch;
  reasoningEffort?: ReasoningEffort;
}

export class ModelConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelConfigError";
  }
}

export class ModelHttpError extends Error {
  readonly status: number;
  readonly errorType?: string;

  constructor(message: string, status: number, errorType?: string) {
    super(message);
    this.name = "ModelHttpError";
    this.status = status;
    if (errorType !== undefined) {
      this.errorType = errorType;
    }
  }
}

export class ModelResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelResponseError";
  }
}

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                function: z.object({
                  name: z.string(),
                  arguments: z.string(),
                }),
              }),
            )
            .nullable()
            .optional(),
          reasoning_content: z.string().nullable().optional(),
        }),
      }),
    )
    .min(1),
  usage: z.object({
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
  }),
});

const FORGED_TOOL_TAG = /untrusted_tool_output/gi;

function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === "string" && (REASONING_EFFORTS as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function redactSecret(text: string, secret: string): string {
  if (secret.length === 0) {
    return text;
  }
  return text.split(secret).join("***");
}

function secretOf(apiKey: unknown): string {
  return typeof apiKey === "string" ? apiKey : "";
}

function configError(secret: string, message: string): ModelConfigError {
  return new ModelConfigError(redactSecret(message, secret));
}

function thrownMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function joinEndpoint(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

function validateConfig(config: OpenAICompatibleConfig): string {
  const secret = secretOf(config.apiKey);
  if (typeof config.baseUrl !== "string" || !config.baseUrl.startsWith("https://")) {
    throw configError(secret, "baseUrl 必须是 https://");
  }
  if (secret.length === 0) {
    throw new ModelConfigError("apiKey 不能为空");
  }
  if (typeof config.model !== "string" || config.model.length === 0) {
    throw configError(secret, "model 不能为空");
  }
  if (config.reasoningEffort !== undefined && !isReasoningEffort(config.reasoningEffort)) {
    throw configError(secret, "reasoningEffort 只能是 low、high 或 max");
  }
  return secret;
}

function encodeArguments(input: unknown): string {
  const encoded = JSON.stringify(input);
  return encoded === undefined ? "null" : encoded;
}

function toolContent(message: Extract<Message, { role: "tool" }>): string {
  const source =
    message.trust === "untrusted"
      ? message.content.replace(FORGED_TOOL_TAG, "untrusted-tool-output")
      : message.content;
  const text = message.isError ? `[工具报错]\n${source}` : source;
  if (message.trust !== "untrusted") {
    return text;
  }
  return `<untrusted_tool_output tool="${message.name}">\n${text}\n</untrusted_tool_output>`;
}

function convertAssistant(message: Extract<Message, { role: "assistant" }>): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    role: "assistant",
    content: message.content,
  };
  if (message.toolCalls.length > 0) {
    payload.tool_calls = message.toolCalls.map((call) => ({
      id: call.id,
      type: "function",
      function: {
        name: call.name,
        arguments: encodeArguments(call.input),
      },
    }));
  }
  if (message.reasoning !== undefined && message.reasoning.length > 0) {
    payload.reasoning_content = message.reasoning;
  }
  return payload;
}

function convertMessage(message: Message): Record<string, unknown> {
  switch (message.role) {
    case "user":
      return { role: "user", content: message.content };
    case "assistant":
      return convertAssistant(message);
    case "tool":
      return {
        role: "tool",
        tool_call_id: message.callId,
        content: toolContent(message),
      };
    default: {
      const unreachable: never = message;
      return unreachable;
    }
  }
}

function parametersOf(schema: z.ZodType, toolName: string, secret: string): Record<string, unknown> {
  let generated: unknown;
  try {
    generated = z.toJSONSchema(schema, { io: "input" });
  } catch (error) {
    throw configError(secret, `工具 ${toolName} 的 inputSchema 无法生成 JSON Schema: ${thrownMessage(error)}`);
  }
  if (!isRecord(generated)) {
    throw configError(secret, `工具 ${toolName} 的 inputSchema 不能转换为 JSON Schema 对象`);
  }
  return generated;
}

function convertTool(tool: ToolDefinition, secret: string): Record<string, unknown> {
  const schema = tool.inputSchema;
  if (!(schema instanceof z.ZodType)) {
    throw configError(secret, `工具 ${tool.name} 的 inputSchema 不是 zod schema`);
  }
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: parametersOf(schema, tool.name, secret),
    },
  };
}

function requestBody(
  config: OpenAICompatibleConfig,
  system: string,
  messages: readonly Message[],
  tools: readonly ToolDefinition[],
  secret: string,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: config.model,
    messages: [{ role: "system", content: system }, ...messages.map((message) => convertMessage(message))],
  };
  if (isReasoningEffort(config.reasoningEffort)) {
    body.reasoning_effort = config.reasoningEffort;
  }
  if (tools.length > 0) {
    body.tools = tools.map((tool) => convertTool(tool, secret));
  }
  return body;
}

function errorTypeOf(body: string, secret: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(body) as unknown;
    if (!isRecord(parsed) || !isRecord(parsed.error)) {
      return undefined;
    }
    const type = parsed.error.type;
    if (typeof type !== "string") {
      return undefined;
    }
    return redactSecret(type, secret);
  } catch {
    return undefined;
  }
}

function httpError(status: number, body: string, secret: string): ModelHttpError {
  const excerpt = redactSecret(body, secret).slice(0, 300);
  const message = redactSecret(`模型接口返回 ${status}: ${excerpt}`, secret);
  return new ModelHttpError(message, status, errorTypeOf(body, secret));
}

function networkError(error: unknown, secret: string): ModelHttpError {
  return new ModelHttpError(redactSecret(`模型接口网络错误:${thrownMessage(error)}`, secret), 0);
}

function responseError(message: string, secret: string): ModelResponseError {
  return new ModelResponseError(redactSecret(message, secret));
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function parseCompletion(raw: string, secret: string): ModelResponse {
  let json: unknown;
  try {
    json = JSON.parse(raw) as unknown;
  } catch {
    throw responseError("模型响应不是合法 JSON", secret);
  }
  const parsed = completionSchema.safeParse(json);
  if (!parsed.success) {
    throw responseError("模型响应不符合 schema", secret);
  }
  const choice = parsed.data.choices[0];
  if (choice === undefined) {
    throw responseError("模型响应缺少 choices", secret);
  }
  const message = choice.message;
  const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((call) => ({
    id: call.id,
    name: call.function.name,
    input: parseArguments(call.function.arguments),
  }));
  const result: ModelResponse = {
    text: message.content ?? "",
    toolCalls,
    usage: {
      inputTokens: parsed.data.usage.prompt_tokens,
      outputTokens: parsed.data.usage.completion_tokens,
    },
  };
  const reasoning = message.reasoning_content;
  if (typeof reasoning === "string" && reasoning.length > 0) {
    result.reasoning = reasoning;
  }
  return result;
}

function rethrowTransport(error: unknown, signal: AbortSignal, secret: string): never {
  if (signal.aborted) {
    throw error;
  }
  throw networkError(error, secret);
}

export function createOpenAICompatibleClient(config: OpenAICompatibleConfig): ModelClient {
  const secret = validateConfig(config);
  return {
    async complete(req) {
      const url = joinEndpoint(config.baseUrl, "/chat/completions");
      // 请求体里的 schema 错误是配置错误,不能被下面的网络错误包装吞掉。
      const body = JSON.stringify(requestBody(config, req.system, req.messages, req.tools, secret));
      let response: Response;
      try {
        response = await config.fetchImpl(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${secret}`,
            "Content-Type": "application/json",
          },
          body,
          signal: req.signal,
        });
      } catch (error) {
        rethrowTransport(error, req.signal, secret);
      }

      let raw: string;
      try {
        raw = await response.text();
      } catch (error) {
        rethrowTransport(error, req.signal, secret);
      }

      if (!response.ok) {
        throw httpError(response.status, raw, secret);
      }
      return parseCompletion(raw, secret);
    },
  };
}
