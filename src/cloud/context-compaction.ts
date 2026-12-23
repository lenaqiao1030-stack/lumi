import { z } from "zod";
import type { ToolContextCompactionPolicy } from "../assistant/harness/tool-context.js";

const ENABLED = "LUMI_RESEARCH_CONTEXT_COMPACTION_ENABLED";
const MAX_CHARS = "LUMI_RESEARCH_CONTEXT_COMPACTION_MAX_CHARS";
const MIN_SAVINGS = "LUMI_RESEARCH_CONTEXT_COMPACTION_MIN_SAVINGS_RATIO";

const enabledSchema = z.enum(["true", "false"]);
const activeSchema = z.strictObject({
  maxChars: z.coerce.number().int().min(400).max(5000).default(1600),
  minSavingsRatio: z.coerce.number().min(0.1).max(0.9).default(0.2),
});

export type CloudContextCompactionConfig =
  | { ok: true; policy: ToolContextCompactionPolicy | undefined }
  | { ok: false; invalidKeys: string[] };

/** 默认关闭；只有显式 true 才读取裁剪参数并开启。 */
export function parseCloudContextCompaction(
  env: Record<string, string | undefined>,
): CloudContextCompactionConfig {
  const enabled = enabledSchema.safeParse(env[ENABLED] ?? "false");
  if (!enabled.success) return { ok: false, invalidKeys: [ENABLED] };
  if (enabled.data === "false") return { ok: true, policy: undefined };

  const parsed = activeSchema.safeParse({
    maxChars: env[MAX_CHARS],
    minSavingsRatio: env[MIN_SAVINGS],
  });
  if (!parsed.success) {
    const invalidKeys = parsed.error.issues.map((issue) =>
      issue.path[0] === "maxChars" ? MAX_CHARS : MIN_SAVINGS,
    );
    return { ok: false, invalidKeys: [...new Set(invalidKeys)] };
  }
  return {
    ok: true,
    policy: {
      enabled: true,
      maxChars: parsed.data.maxChars,
      minSavingsRatio: parsed.data.minSavingsRatio,
    },
  };
}
