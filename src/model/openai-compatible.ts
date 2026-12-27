import type { Message, ModelClient, ModelResponse, ToolCall, ToolDefinition } from "../agent/types.js";
import { isCallNotSent, markCallNotSent, markCallRejected } from "../billing/call-boundary.js";
import { z } from "zod";

const REASONING_EFFORTS = ["low", "high", "max"] as const;
const THINKING_MODES = ["enabled", "disabled", "auto"] as const;
const CACHE_TTLS = ["5m", "1h"] as const;

/** 只收系统生成的缓存键：固定前缀加 32 位十六进制。手机号、证件号、邮箱、姓名都不符合 */
export const PROMPT_CACHE_KEY = /^lumi-[a-f0-9]{32}$/;

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
export type ThinkingMode = (typeof THINKING_MODES)[number];
export type PromptCacheTtl = (typeof CACHE_TTLS)[number];

export interface OpenAICompatibleConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetchImpl: typeof fetch;
  reasoningEffort?: ReasoningEffort;
  thinkingMode?: ThinkingMode;
  promptCacheKey?: string;
  promptCacheTtl?: PromptCacheTtl;
  /** Kimi K3 使用包含推理 token 的 max_completion_tokens；其他兼容接口沿用 max_tokens。 */
  outputTokenField?: "max_tokens" | "max_completion_tokens";
  /** 不带工具的请求要求对方只输出 JSON */
  jsonObject?: boolean;
  /** 早报专用：HTTP 错误无法证明供应商免单，按已出网保守记上界。 */
  conservativeBilling?: boolean;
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
        // 只用来认出「没写完」；看不懂的值当作没有，不影响结果
        finish_reason: z.string().nullable().optional().catch(undefined),
      }),
    )
    .min(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    cached_tokens: z.number().int().nonnegative().optional(),
    prompt_cache_hit_tokens: z.number().int().nonnegative().optional(),
    prompt_tokens_details: z
      .object({
        cached_tokens: z.number().int().nonnegative().optional(),
        cache_write_tokens: z.number().int().nonnegative().optional(),
      })
      .optional(),
    completion_tokens_details: z
      .object({ reasoning_tokens: z.number().int().nonnegative().optional() })
      .optional(),
  }),
});

const FORGED_TOOL_TAG = /untrusted_tool_output/gi;

function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === "string" && (REASONING_EFFORTS as readonly string[]).includes(value);
}

function isThinkingMode(value: unknown): value is ThinkingMode {
  return typeof value === "string" && (THINKING_MODES as readonly string[]).includes(value);
}

function isCacheTtl(value: unknown): value is PromptCacheTtl {
  return typeof value === "string" && (CACHE_TTLS as readonly string[]).includes(value);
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
  if (config.thinkingMode !== undefined && !isThinkingMode(config.thinkingMode)) {
    throw configError(secret, "thinkingMode 不受支持");
  }
  if (config.promptCacheKey !== undefined && !PROMPT_CACHE_KEY.test(config.promptCacheKey)) {
    throw configError(secret, "promptCacheKey 只能是系统生成的格式");
  }
  if (config.promptCacheTtl !== undefined && !isCacheTtl(config.promptCacheTtl)) {
    throw configError(secret, "promptCacheTtl 只能是 5m 或 1h");
  }
  if (config.outputTokenField !== undefined && !["max_tokens", "max_completion_tokens"].includes(config.outputTokenField)) {
    throw configError(secret, "outputTokenField 不受支持");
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

/** 同一个工具每次请求都一样，只生成一次 */
const knownParameters = new WeakMap<z.ZodType, Record<string, unknown>>();

function parametersOf(schema: z.ZodType, toolName: string, secret: string): Record<string, unknown> {
  const known = knownParameters.get(schema);
  if (known !== undefined) return known;
  let generated: unknown;
  try {
    generated = z.toJSONSchema(schema, { io: "input" });
  } catch (error) {
    throw configError(secret, `工具 ${toolName} 的 inputSchema 无法生成 JSON Schema: ${thrownMessage(error)}`);
  }
  if (!isRecord(generated)) {
    throw configError(secret, `工具 ${toolName} 的 inputSchema 不能转换为 JSON Schema 对象`);
  }
  knownParameters.set(schema, generated);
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
  maxOutputTokens?: number,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: config.model,
    messages: [{ role: "system", content: system }, ...messages.map((message) => convertMessage(message))],
  };
  if (isReasoningEffort(config.reasoningEffort)) {
    body.reasoning_effort = config.reasoningEffort;
  }
  if (isThinkingMode(config.thinkingMode)) {
    body.thinking = { type: config.thinkingMode };
  }
  if (config.promptCacheKey !== undefined) {
    body.prompt_cache_key = config.promptCacheKey;
  }
  if (isCacheTtl(config.promptCacheTtl)) {
    body.prompt_cache_options = { mode: "implicit", ttl: config.promptCacheTtl };
  }
  if (tools.length > 0) {
    body.tools = tools.map((tool) => convertTool(tool, secret));
  }
  if (config.jsonObject === true && tools.length === 0) body.response_format = { type: "json_object" };
  if (maxOutputTokens !== undefined) body[config.outputTokenField ?? "max_tokens"] = maxOutputTokens;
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
  const usage = parsed.data.usage;
  // 各家把缓存命中放在不同的地方；报了几处就都要一致
  const cachedReports = [
    usage.prompt_tokens_details?.cached_tokens,
    usage.prompt_cache_hit_tokens,
    usage.cached_tokens,
  ].filter((value) => value !== undefined);
  const cachedInputTokens = cachedReports[0];
  const cacheWriteInputTokens = usage.prompt_tokens_details?.cache_write_tokens;
  const cacheConflict =
    new Set(cachedReports).size > 1 ||
    (cachedInputTokens ?? 0) + (cacheWriteInputTokens ?? 0) > usage.prompt_tokens;
  const modelUsage: ModelResponse["usage"] = {
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
  };
  if (cacheConflict) {
    // 回答照常给用户；数字不可信，就不往下传
    modelUsage.cacheConflict = true;
  } else {
    if (cachedInputTokens !== undefined) modelUsage.cachedInputTokens = cachedInputTokens;
    if (cacheWriteInputTokens !== undefined) modelUsage.cacheWriteInputTokens = cacheWriteInputTokens;
  }
  const reasoningTokens = usage.completion_tokens_details?.reasoning_tokens;
  if (reasoningTokens !== undefined) modelUsage.reasoningTokens = reasoningTokens;
  const result: ModelResponse = {
    text: message.content ?? "",
    toolCalls,
    usage: modelUsage,
  };
  const reasoning = message.reasoning_content;
  if (typeof reasoning === "string" && reasoning.length > 0) {
    result.reasoning = reasoning;
  }
  if (choice.finish_reason === "length") result.truncated = true;
  return result;
}

function rethrowTransport(error: unknown, signal: AbortSignal, secret: string): never {
  // 排着队没发出去的，照原样说
  if (signal.aborted || isCallNotSent(error)) {
    throw error;
  }
  throw networkError(error, secret);
}

export function createOpenAICompatibleClient(config: OpenAICompatibleConfig): ModelClient {
  const secret = validateConfig(config);
  return {
    requestBytes(req) {
      return Buffer.byteLength(JSON.stringify(requestBody(config, req.system, req.messages, req.tools, secret, req.maxOutputTokens)));
    },
    async complete(req) {
      let url: string;
      let body: string;
      try {
        url = joinEndpoint(config.baseUrl, "/chat/completions");
        // 请求体里的 schema 错误发生在 fetch 边界之前，可安全释放本次预留。
        body = JSON.stringify(requestBody(config, req.system, req.messages, req.tools, secret, req.maxOutputTokens));
      } catch (error) {
        throw markCallNotSent(error);
      }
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
          ...(config.conservativeBilling === true ? { redirect: "error" as const } : {}),
        });
      } catch (error) {
        rethrowTransport(error, req.signal, secret);
      }

      let raw: string;
      try {
        raw = await response.text();
      } catch (error) {
        // 已经回了错误，只是原因没读完：照样是没有答
        if (!response.ok) {
          const error = httpError(response.status, "", secret);
          throw config.conservativeBilling === true ? error : markCallRejected(error);
        }
        rethrowTransport(error, req.signal, secret);
      }

      if (!response.ok) {
        const error = httpError(response.status, raw, secret);
        throw config.conservativeBilling === true ? error : markCallRejected(error);
      }
      return parseCompletion(raw, secret);
    },
  };
}
