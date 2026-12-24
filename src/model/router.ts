import type { ModelClient, ModelResponse } from "../agent/types.js";
import { latencyOf } from "./latency.js";
import { ModelConfigError, ModelHttpError } from "./openai-compatible.js";

export const MODEL_TASKS = [
  "simple_chat",
  "structured_parse",
  "complex_reasoning",
  "research",
  "final_writing",
] as const;

/** 备用模型只能接这两类；其余任务固定走原模型 */
const CANDIDATE_TASKS: ReadonlySet<ModelTask> = new Set<ModelTask>(["simple_chat", "structured_parse"]);

export type ModelTask = (typeof MODEL_TASKS)[number];

export interface RoutedProvider {
  id: string;
  role: "original" | "candidate";
  client: ModelClient;
  /** Candidate providers are disabled unless this is explicitly true. */
  enabled?: boolean;
}

export interface ModelRoute {
  provider: string;
  fallback?: string;
  fallbackOnTransient?: boolean;
}

export interface ModelAttemptAudit {
  task: ModelTask;
  provider: string;
  status: "success" | "error";
  usage?: ModelResponse["usage"];
  /** 写到输出上限、没写完 */
  truncated?: true;
  /** 从发出到收完；没有发出去时没有 */
  latencyMs?: number;
  errorKind?: "transient" | "auth" | "permission" | "quota" | "invalid_response" | "other";
}

export interface TaskModelRouter {
  forTask(task: ModelTask): ModelClient;
  selectedProvider(task: ModelTask): string;
}

export interface TaskModelRouterConfig {
  defaultProvider: string;
  providers: readonly RoutedProvider[];
  routes?: Partial<Record<ModelTask, ModelRoute>>;
  onAttempt?: (attempt: ModelAttemptAudit) => void;
}

export function truncatedOf(response: ModelResponse): { truncated?: true } {
  return response.truncated === true ? { truncated: true } : {};
}

export function attemptErrorKind(error: unknown): NonNullable<ModelAttemptAudit["errorKind"]> {
  if (!(error instanceof ModelHttpError)) return error instanceof SyntaxError ? "invalid_response" : "other";
  if (error.status === 401) return "auth";
  if (error.status === 403) return "permission";
  if (error.status === 402 || error.status === 429) return "quota";
  if ([0, 408, 500, 502, 503, 504].includes(error.status)) return "transient";
  return "other";
}

function available(provider: RoutedProvider | undefined): provider is RoutedProvider {
  if (provider === undefined) return false;
  return provider.role === "original" || provider.enabled === true;
}

export function createTaskModelRouter(config: TaskModelRouterConfig): TaskModelRouter {
  const byId = new Map<string, RoutedProvider>();
  for (const provider of config.providers) {
    if (provider.id.length === 0 || byId.has(provider.id)) {
      throw new ModelConfigError("模型供应商 id 不能为空或重复");
    }
    byId.set(provider.id, provider);
  }
  const fallbackDefault = byId.get(config.defaultProvider);
  if (!available(fallbackDefault) || fallbackDefault.role !== "original") {
    throw new ModelConfigError("默认供应商必须是已启用的原配置");
  }
  const original = fallbackDefault;
  for (const task of MODEL_TASKS) {
    if (CANDIDATE_TASKS.has(task)) continue;
    const route = config.routes?.[task];
    for (const id of [route?.provider, route?.fallback]) {
      if (id !== undefined && byId.get(id)?.role === "candidate") {
        throw new ModelConfigError(`任务 ${task} 不能使用备用模型`);
      }
    }
  }

  function selected(task: ModelTask): RoutedProvider {
    const requested = config.routes?.[task]?.provider;
    const requestedProvider = requested === undefined ? undefined : byId.get(requested);
    return available(requestedProvider) ? requestedProvider : original;
  }

  function auditedClient(task: ModelTask): ModelClient {
    return {
      async complete(request) {
        const primary = selected(task);
        try {
          const result = await primary.client.complete(request);
          config.onAttempt?.({ task, provider: primary.id, status: "success", usage: result.usage, latencyMs: latencyOf(result), ...truncatedOf(result) });
          return result;
        } catch (error) {
          const kind = attemptErrorKind(error);
          config.onAttempt?.({ task, provider: primary.id, status: "error", errorKind: kind, latencyMs: latencyOf(error) });
          const route = config.routes?.[task];
          const fallback = route?.fallback === undefined ? undefined : byId.get(route.fallback);
          const canFallback =
            kind === "transient" &&
            route?.fallbackOnTransient === true &&
            available(fallback) &&
            fallback.id !== primary.id;
          if (!canFallback) throw error;
          try {
            const result = await fallback.client.complete(request);
            config.onAttempt?.({ task, provider: fallback.id, status: "success", usage: result.usage, latencyMs: latencyOf(result), ...truncatedOf(result) });
            return result;
          } catch (fallbackError) {
            config.onAttempt?.({
              task,
              provider: fallback.id,
              status: "error",
              errorKind: attemptErrorKind(fallbackError),
              latencyMs: latencyOf(fallbackError),
            });
            throw fallbackError;
          }
        }
      },
    };
  }

  return {
    forTask: auditedClient,
    selectedProvider(task) {
      return selected(task).id;
    },
  };
}
