export {
  ModelConfigError,
  ModelHttpError,
  ModelResponseError,
  createOpenAICompatibleClient,
} from "./openai-compatible.js";
export type {
  OpenAICompatibleConfig,
  PromptCacheTtl,
  ReasoningEffort,
  ThinkingMode,
} from "./openai-compatible.js";
export { createProviderClient } from "./providers.js";
export type { ProviderClientConfig } from "./providers.js";
export { decideChatTask } from "./chat-routing.js";
export type { ChatRouteDecision, ChatRouteReason } from "./chat-routing.js";
export { latencyOf, measureLatency } from "./latency.js";
export { attemptErrorKind, createTaskModelRouter, MODEL_TASKS, truncatedOf } from "./router.js";
export type {
  ModelAttemptAudit,
  ModelRoute,
  ModelTask,
  RoutedProvider,
  TaskModelRouter,
  TaskModelRouterConfig,
} from "./router.js";
