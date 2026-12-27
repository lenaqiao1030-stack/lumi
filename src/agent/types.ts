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

/** 先问便宜的那类调用。chat 对话，research 查资料写结论，recheck 复查比对 */
export type RouteKind = "chat" | "research" | "recheck";
export type RouteChoice = "original" | "candidate";
/** 回答本身不能用：格式不对、编号不存在、说做了却没要求动作、来源对不上、动的不是用户说的那件、没做完却标完成 */
export type ReplyProblem = "format" | "unknown_id" | "claim_without_action" | "source_mismatch" | "name_mismatch" | "not_done";
/** 为什么换另一家：回答不能用，或者对方用不了 */
export type SwitchReason = ReplyProblem | "timeout" | "rate_limited" | "offline" | "error" | "paused";

/** 这一次请求在分流里的位置；只进日志和记账，不发给供应商 */
export interface RouteStep {
  kind: RouteKind;
  /** 这一类先问谁 */
  first: RouteChoice;
  /** 从另一家换过来的才有 */
  switched?: { from: RouteChoice; reason: SwitchReason };
}

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  usage: ModelUsage;
  /** 换过一家时：这一次一共有哪几份回答，包括没采用的。没有就是只有这一份、原模型答的 */
  answers?: { provider: string; usage: ModelUsage }[];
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
    /** 看一眼回答能不能用，能用返回 null。只有先问便宜的那一次用它决定要不要换一家重答 */
    check?: (response: ModelResponse) => ReplyProblem | null;
    /** 上一份回答不合格、带着它再问一次：不再先问便宜的 */
    repair?: true;
    /** 由分流填写 */
    route?: RouteStep;
  }): Promise<ModelResponse>;
  /** 真正要发出去的请求体有多少字节；预算用它当输入 token 的上界。不实现时按请求对象估算。 */
  requestBytes?(req: { system: string; messages: Message[]; tools: ToolDefinition[]; maxOutputTokens?: number }): number;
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
