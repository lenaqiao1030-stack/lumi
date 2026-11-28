import type { Hooks, PreToolDecision, ToolCall, ToolContext, ToolDefinition, ToolOutput } from "./types.js";

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  return "unknown error";
}

export async function runPreToolUse(
  hooks: Hooks | undefined,
  call: ToolCall,
  tool: ToolDefinition,
  ctx: ToolContext,
): Promise<PreToolDecision> {
  if (hooks?.preToolUse === undefined) {
    return { decision: "allow" };
  }
  try {
    return await hooks.preToolUse(call, tool, ctx);
  } catch (error) {
    return { decision: "deny", reason: describeError(error) };
  }
}

export async function runPostToolUse(
  hooks: Hooks | undefined,
  call: ToolCall,
  output: ToolOutput,
  ctx: ToolContext,
): Promise<void> {
  if (hooks?.postToolUse === undefined) {
    return;
  }
  try {
    await hooks.postToolUse(call, output, ctx);
  } catch {
    // 引擎不做 I/O,也没有日志字段。异常只在这里吞掉,避免打断循环。
  }
}
