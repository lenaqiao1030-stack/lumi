import { z } from "zod";
import type { ModelClient } from "../agent/types.js";
import {
  createOpenAICompatibleClient,
  ModelConfigError,
  PROMPT_CACHE_KEY,
  type OpenAICompatibleConfig,
} from "./openai-compatible.js";

const providerConfigSchema = z.strictObject({
  provider: z.enum(["kimi", "deepseek", "doubao"]),
  baseUrl: z.string().startsWith("https://"),
  apiKey: z.string().min(1),
  model: z.string().min(1),
  reasoning: z.enum(["off", "low", "high", "max"]).optional(),
  cache: z
    .strictObject({
      ttl: z.enum(["5m", "1h"]).optional(),
      key: z.string().regex(PROMPT_CACHE_KEY).optional(),
    })
    .optional(),
  /** DeepSeek 的 JSON 模式：提示词里要写到 JSON；写不成时可能回一串空格，由格式检查接住 */
  json: z.boolean().optional(),
  conservativeBilling: z.boolean().optional(),
});

export interface ProviderClientConfig extends z.input<typeof providerConfigSchema> {
  fetchImpl: typeof fetch;
}

function invalid(message: string): never {
  throw new ModelConfigError(message);
}

/**
 * Maps the documented Chat Completions differences for Kimi, DeepSeek and Doubao.
 * It never reads environment variables and performs no request until complete() is called.
 */
export function createProviderClient(input: ProviderClientConfig): ModelClient {
  const parsed = providerConfigSchema.safeParse({
    provider: input.provider,
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    model: input.model,
    ...(input.reasoning === undefined ? {} : { reasoning: input.reasoning }),
    ...(input.cache === undefined ? {} : { cache: input.cache }),
    ...(input.json === undefined ? {} : { json: input.json }),
    ...(input.conservativeBilling === undefined ? {} : { conservativeBilling: input.conservativeBilling }),
  });
  if (!parsed.success) invalid("供应商模型配置不合法");
  const config = parsed.data;
  if (config.provider === "kimi" && config.reasoning === "off") {
    invalid("Kimi K3 不支持关闭思考；请使用 low 或可靠原配置");
  }
  if (config.provider !== "kimi" && config.cache?.ttl !== undefined) {
    invalid("只有 Kimi Chat API 支持此缓存 TTL 配置");
  }
  if (config.provider === "deepseek" && config.cache?.key !== undefined) {
    invalid("DeepSeek Chat API 不使用 prompt_cache_key");
  }
  if (config.provider !== "deepseek" && config.json === true) {
    invalid("只有 DeepSeek 接了 JSON 模式");
  }

  const options: OpenAICompatibleConfig = {
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    fetchImpl: input.fetchImpl,
    outputTokenField: config.provider === "kimi" ? "max_completion_tokens" : "max_tokens",
    conservativeBilling: config.conservativeBilling,
  };
  if (config.reasoning === "off") {
    options.thinkingMode = "disabled";
  } else if (config.reasoning !== undefined) {
    options.reasoningEffort = config.reasoning;
  }
  if (config.cache?.key !== undefined) options.promptCacheKey = config.cache.key;
  if (config.cache?.ttl !== undefined) options.promptCacheTtl = config.cache.ttl;
  if (config.json === true) options.jsonObject = true;
  return createOpenAICompatibleClient(options);
}
