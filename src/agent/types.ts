import type { ZodType } from "zod";

export type SideEffect = "read" | "write_internal" | "write_external" | "destructive";

export type Trust = "trusted" | "untrusted";

export interface ToolOutput {
  content: string;
  trust?: Trust;
  isError?: boolean;
}

export interface ToolContext {
  runId: string;
  signal: AbortSignal;
}

export interface ToolInputSchema<I> {
  safeParse(
    input: unknown,
  ):
    | { success: true; data: I }
    | { success: false; error: { issues: ReadonlyArray<{ message: string }> } };
}

export interface ToolDefinition<I = unknown> {
  name: string;
  description: string;
  // 已有测试的假 schema 与 Zod 4 的 ZodType 不能直接互转,并上结构类型后两边都能赋值。
  inputSchema: ZodType<I> | ToolInputSchema<I>;
  sideEffect: SideEffect;
  timeoutMs: number;
  execute(input: I, ctx: ToolContext): Promise<ToolOutput>;
}

export type ToolCall = { id: string; name: string; input: unknown };

export type Message =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls: ToolCall[]; reasoning?: string }
  | {
      role: "tool";
      callId: string;
      name: string;
      content: string;
      trust: Trust;
      isError: boolean;
    };

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  usage: ModelUsage;
  reasoning?: string;
  /** 供应商说输出到了上限、没写完时为 true */
  truncated?: true;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  /** Only present when the provider reported a cache hit. Absence is not a hit. */
  cachedInputTokens?: number;
  /** Kimi reports this as a mutually exclusive partition inside inputTokens. */
  cacheWriteInputTokens?: number;
  /** 供应商报的缓存数字互相矛盾。此时不带缓存数字，费用按最贵的输入单价算 */
  cacheConflict?: true;
  /** Included in outputTokens by the provider; never add it again when costing. */
  reasoningTokens?: number;
}

export interface ModelClient {
  complete(req: {
    system: string;
    messages: Message[];
    tools: ToolDefinition[];
    signal: AbortSignal;
    /** 供应商支持时传给对应输出上限字段；Kimi K3 使用 max_completion_tokens（含推理）。 */
    maxOutputTokens?: number;
    /** 去敏审计关联键；同一任务的模型与搜索调用共享，不含用户正文。 */
    auditTaskId?: string;
  }): Promise<ModelResponse>;
  /** 真正要发出去的请求体有多少字节；预算用它当输入 token 的上界。不实现时按请求对象估算。 */
  requestBytes?(req: { system: string; messages: Message[]; tools: ToolDefinition[] }): number;
}

export type PreToolDecision =
  | { decision: "allow"; input?: unknown }
  | { decision: "deny"; reason: string };

export interface Hooks {
  preToolUse?(call: ToolCall, tool: ToolDefinition, ctx: ToolContext): Promise<PreToolDecision>;
  postToolUse?(call: ToolCall, output: ToolOutput, ctx: ToolContext): Promise<void>;
}

export type RunStatus =
  | "completed"
  | "max_turns"
  | "max_tool_calls"
  | "budget_exhausted"
  | "timeout"
  | "aborted"
  | "error";

export interface RunResult {
  status: RunStatus;
  messages: Message[];
  finalText?: string;
  turns: number;
  error?: string;
  wrappedUp?: true;
}
