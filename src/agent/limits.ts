import { z, type ZodError } from "zod";

export type { RunStatus } from "./types.js";

// 保守默认值。M0-05 接入真实模型后按 trace 调整。
// 时长默认 120s,高于 M0-01 单工具超时夹具的 60s,避免未传 limits 时整次运行先被时长打断。
export const DEFAULT_LIMITS = {
  maxTurns: 8,
  maxToolCalls: 16,
  maxTotalTokens: 50_000,
  maxDurationMs: 120_000,
} as const;

// 合理上限:拒绝明显过大的配置,避免误填把终止条件放空。
export const LIMIT_CAPS = {
  maxTurns: 100,
  maxToolCalls: 200,
  maxTotalTokens: 2_000_000,
  maxDurationMs: 1_800_000,
} as const;

function boundedPositiveInt(cap: number) {
  return z.number().int().positive().max(cap);
}

function positiveInt(cap: number, fallback: number) {
  return boundedPositiveInt(cap).default(fallback);
}

export const limitsSchema = z.object({
  maxTurns: positiveInt(LIMIT_CAPS.maxTurns, DEFAULT_LIMITS.maxTurns),
  maxToolCalls: positiveInt(LIMIT_CAPS.maxToolCalls, DEFAULT_LIMITS.maxToolCalls),
  maxTotalTokens: positiveInt(LIMIT_CAPS.maxTotalTokens, DEFAULT_LIMITS.maxTotalTokens),
  maxDurationMs: positiveInt(LIMIT_CAPS.maxDurationMs, DEFAULT_LIMITS.maxDurationMs),
});

export type Limits = z.output<typeof limitsSchema>;
export type LimitsInput = z.input<typeof limitsSchema>;

const turnCapSchema = boundedPositiveInt(LIMIT_CAPS.maxTurns);

export class LimitsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LimitsConfigError";
  }
}

function formatIssues(error: ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.map(String).join(".");
      const where = path.length > 0 ? path : "limits";
      return `${where}: ${issue.message}`;
    })
    .join("; ");
}

export function parseLimits(input: LimitsInput = {}): Limits {
  const parsed = limitsSchema.safeParse(input);
  if (!parsed.success) {
    throw new LimitsConfigError(`Invalid limits: ${formatIssues(parsed.error)}`);
  }
  return parsed.data;
}

// M0-01 的 maxTurns 与 Limits.maxTurns 同一套约束:正整数,且不超过上限。
function parseTurnCap(maxTurns: number): number {
  const parsed = z.object({ maxTurns: turnCapSchema }).safeParse({ maxTurns });
  if (!parsed.success) {
    throw new LimitsConfigError(`Invalid limits: ${formatIssues(parsed.error)}`);
  }
  return parsed.data.maxTurns;
}

// limits.maxTurns 显式传入时覆盖 M0-01 的 maxTurns;否则保留调用方原来的轮数上限。
export function resolveRunLimits(
  maxTurns: number,
  input: LimitsInput | undefined,
): { limits: Limits; maxTurns: number } {
  const turnCap = parseTurnCap(maxTurns);
  const limits = parseLimits(input ?? {});
  const effective = input?.maxTurns !== undefined ? limits.maxTurns : turnCap;
  return { limits, maxTurns: effective };
}
