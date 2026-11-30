import { z } from "zod";
import { LIMIT_CAPS, type Limits, type RunStatus } from "./limits.js";
import type { SideEffect, Trust } from "./types.js";

const INPUT_SUMMARY_LIMIT = 200;
const SENSITIVE_KEY = /key|token|secret|password|authorization/i;

const usageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

const eventLimitsSchema = z.object({
  maxTurns: z.number().int().positive().max(LIMIT_CAPS.maxTurns),
  maxToolCalls: z.number().int().positive().max(LIMIT_CAPS.maxToolCalls),
  maxTotalTokens: z.number().int().positive().max(LIMIT_CAPS.maxTotalTokens),
  maxDurationMs: z.number().int().positive().max(LIMIT_CAPS.maxDurationMs),
});

const sideEffectSchema = z.enum(["read", "write_internal", "write_external", "destructive"]);
const trustSchema = z.enum(["trusted", "untrusted"]);
const runStatusSchema = z.enum([
  "completed",
  "max_turns",
  "max_tool_calls",
  "budget_exhausted",
  "timeout",
  "aborted",
  "error",
]);

const eventBase = {
  runId: z.string(),
  seq: z.number().int().positive(),
  ts: z.string(),
};

export const agentEventSchema = z.discriminatedUnion("type", [
  z.object({ ...eventBase, type: z.literal("run_started"), limits: eventLimitsSchema }),
  z.object({
    ...eventBase,
    type: z.literal("turn_started"),
    turn: z.number().int().positive(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("assistant_message"),
    textLength: z.number().int().nonnegative(),
    toolCallCount: z.number().int().nonnegative(),
    usage: usageSchema,
  }),
  z.object({
    ...eventBase,
    type: z.literal("tool_call_started"),
    callId: z.string(),
    name: z.string(),
    sideEffect: sideEffectSchema,
    inputSummary: z.string().max(INPUT_SUMMARY_LIMIT),
  }),
  z.object({
    ...eventBase,
    type: z.literal("tool_call_finished"),
    callId: z.string(),
    name: z.string(),
    ok: z.boolean(),
    durationMs: z.number().nonnegative(),
    trust: trustSchema,
    outputBytes: z.number().int().nonnegative(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("tool_call_denied"),
    callId: z.string(),
    name: z.string(),
    reason: z.string(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("wrap_up_started"),
    reason: z.enum(["max_turns", "max_tool_calls"]),
  }),
  z.object({
    ...eventBase,
    type: z.literal("run_finished"),
    status: runStatusSchema,
    turns: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    usage: usageSchema,
    durationMs: z.number().nonnegative(),
  }),
  // spec 未定义其余字段。只预留判别字段,本实现不产生该事件。
  z.object({ ...eventBase, type: z.literal("waiting_confirm") }),
]);

export type AgentEvent = z.infer<typeof agentEventSchema>;

type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

const schemaTypesMatch = [
  true satisfies Exact<z.infer<typeof eventLimitsSchema>, Limits>,
  true satisfies Exact<z.infer<typeof runStatusSchema>, RunStatus>,
  true satisfies Exact<z.infer<typeof sideEffectSchema>, SideEffect>,
  true satisfies Exact<z.infer<typeof trustSchema>, Trust>,
];
void schemaTypesMatch;

function redact(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  const redacted: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    const child = (value as Record<string, unknown>)[key];
    redacted[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : redact(child);
  }
  return redacted;
}

export function summarizeToolInput(input: unknown): string {
  let text: string;
  try {
    const serialized = JSON.stringify(redact(input));
    text = serialized === undefined ? "undefined" : serialized;
  } catch {
    text = "[unserializable]";
  }
  if (text.length <= INPUT_SUMMARY_LIMIT) {
    return text;
  }
  return text.slice(0, INPUT_SUMMARY_LIMIT);
}
