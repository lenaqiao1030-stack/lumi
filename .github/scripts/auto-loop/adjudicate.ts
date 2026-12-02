// AUTO-02 裁决纯逻辑:范围与规模门禁、Claude 输出分类、路由、轮数与旧状态默认值。
// 不读环境变量,不访问网络。调用 Claude、回传 Cursor 和合并留在后续部分。

import { CURSOR_QUOTA_REASON, type LastNotified, type LoopState, type PendingFollowup } from "./logic.ts";

export const SIZE_LIMIT = 400;
/** 当前轮数小于 3 才自动追加修改意见,因此最多自动追加 2 次。 */
export const AUTO_FOLLOWUP_BEFORE_ROUND = 3;
/** `/继续` 放行后的总轮数上限。 */
export const MAX_ROUND = 5;

const STALE_LABELS = ["ready-to-merge", "auto-fixing", "needs-human"] as const;

export type FileDiffStat = {
  path: string;
  additions: number;
  deletions: number;
};

export type ScopeGate = {
  pass: boolean;
  patterns: readonly string[];
  violations: readonly string[];
};

export type SizeGate = {
  pass: boolean;
  countedLines: number | null;
  excluded: readonly string[];
};

export type AcVerdict = "met" | "unmet" | "unknown";

export type AcResult = {
  id: string;
  verdict: AcVerdict;
  evidence: string;
};

export type ClaudeDecision = {
  status: "pass" | "fix" | "human";
  reason: string;
  developerPrompt: string | null;
  humanQuestion: string | null;
  acResults: readonly AcResult[];
};

export type ClaudeClassification = { kind: "quota" } | { kind: "invalid" } | { kind: "decision"; decision: ClaudeDecision };

export type GateSnapshot = {
  ci: "pass" | "fail";
  scope: "pass" | "fail";
  size: "pass" | "fail";
  kimi: "pass" | "fail" | "unavailable";
};

export type RouteAction = "retry" | "needs_human" | "auto_merge" | "ready_to_merge" | "followup";

export type RouteResult = {
  action: RouteAction;
  /** null 表示不改跟踪 Issue 的状态。 */
  issueStatus: "needs_human" | "in_review" | null;
  addLabels: readonly string[];
  removeLabels: readonly string[];
  reason: string;
  /** null 表示不改轮数。 */
  nextRound: number | null;
  r2ReviewNote: boolean;
};

/** 3.5 的自动合并条件已成立,但合并前复核没有通过。 */
export type MergeHold = "head_sha" | "not_mergeable" | "closed";

export type RouteInput = {
  gates: GateSnapshot;
  claude: ClaudeClassification;
  risk: "R0" | "R1" | "R2" | null;
  autoMergeEnabled: boolean;
  round: number;
  /** 仅当本次本来要追加修改意见、且 Cursor 返回额度错误时为 true。 */
  cursorQuota: boolean;
  /** 自动合并条件已成立但合并接口失败。null 表示还没尝试合并。 */
  mergeFailure: { statusCode: number } | null;
  /** 合并前重新读取 PR 后发现不能合。缺省表示还没复核。 */
  mergeHold?: MergeHold | null;
  /** 重新读取 PR 失败时的 HTTP 状态码。缺省表示读取成功。 */
  reloadStatus?: number | null;
};

export function readAdjudicateState(state: LoopState): {
  pendingFollowup: PendingFollowup | null;
  lastVerdictSha: string | null;
  kimiRetries: Record<string, number>;
  lastNotified: LastNotified | null;
} {
  return {
    pendingFollowup: state.pendingFollowup ?? null,
    lastVerdictSha: state.lastVerdictSha ?? null,
    kimiRetries: { ...(state.kimiRetries ?? {}) },
    lastNotified: state.lastNotified ?? null,
  };
}

export function parseAllowedGlobs(specText: string): string[] {
  const section = section6(specText);
  if (section === null) return [];
  const patterns: string[] = [];
  let capturing = false;
  for (const line of section.split("\n")) {
    if (capturing && isAllowStop(line)) break;
    if (!capturing && !startsAllowList(line)) continue;
    capturing = true;
    for (const token of backtickTokens(line)) patterns.push(token);
  }
  return patterns;
}

export function scopeGate(files: readonly string[], specText: string): ScopeGate {
  const patterns = parseAllowedGlobs(specText);
  const violations: string[] = [];
  for (const file of files) {
    const path = normalizeRepoPath(file);
    if (path === null || isEnvPath(path) || !explicitlyAllowed(path, patterns)) violations.push(file);
  }
  return { pass: violations.length === 0, patterns, violations };
}

export function sizeGate(files: readonly FileDiffStat[]): SizeGate {
  let counted = 0;
  const excluded: string[] = [];
  for (const file of files) {
    const path = normalizeRepoPath(file.path);
    if (path !== null && excludedFromSize(path)) {
      excluded.push(file.path);
      continue;
    }
    if (
      path === null ||
      !isWholeNumber(file.additions) ||
      !isWholeNumber(file.deletions)
    ) {
      return { pass: false, countedLines: null, excluded };
    }
    counted += file.additions + file.deletions;
  }
  return { pass: counted <= SIZE_LIMIT, countedLines: counted, excluded };
}

export type ClaudeRun = {
  exitCode: number;
  stdout: string;
};

/**
 * 额度只认包装上的结构化字段:`api_error_status === 429`,或 `error` 对象的
 * `status` / `code` / `type`,或顶层 `error_code`。`result`、字符串形式的 `error`、
 * `structured_output` 里的正文都不算,避免模型文字里的 quota / rate limit 被当成额度。
 * 退出码没有单独的额度码,非 0 且不能确认额度时为 invalid。
 */
export function classifyClaudeOutput(run: ClaudeRun): ClaudeClassification {
  const parsed = parseJsonObject(run.stdout);
  if (parsed === null) return { kind: "invalid" };
  if (hasQuotaSignal(parsed)) return { kind: "quota" };
  if (!Number.isInteger(run.exitCode) || run.exitCode !== 0) return { kind: "invalid" };
  if (parsed.is_error === true) return { kind: "invalid" };
  if ("is_error" in parsed && typeof parsed.is_error !== "boolean") return { kind: "invalid" };
  const decision = readDecision(parsed.structured_output);
  if (decision === null) return { kind: "invalid" };
  return { kind: "decision", decision };
}

export function routeVerdict(input: RouteInput): RouteResult {
  if (input.claude.kind === "quota") return retry("Claude 额度或限流,等待之后的裁决运行重试");
  if (input.claude.kind === "invalid") return needsHuman("Claude 输出无法解析");
  if (input.claude.kind === "decision" && input.claude.decision.status === "human") {
    return needsHuman(input.claude.decision.humanQuestion ?? "");
  }
  // 范围失败直接转人工,不交回 Cursor。规模失败不在这一支:它只阻止自动合并。
  if (input.gates.scope !== "pass") return needsHuman("改动超出 spec 允许的文件范围,需要人看");
  if (isPass(input.claude) && input.gates.ci === "pass" && input.gates.kimi !== "fail") {
    const reasons = autoMergeBlockers(input);
    if (reasons.length === 0) return autoMerge();
    return readyToMerge(reasons, input.risk === "R2");
  }
  if (!Number.isSafeInteger(input.round) || input.round < 0) return needsHuman("轮数无效");
  if (input.round < AUTO_FOLLOWUP_BEFORE_ROUND) {
    if (input.cursorQuota) return retry(CURSOR_QUOTA_REASON);
    return followup(input.round + 1);
  }
  const items = unmetItems(input);
  const detail = items.length === 0 ? "" : `。未通过项:${items.join("、")}`;
  return needsHuman(`3 轮仍未通过${detail}`);
}

export function planContinueRound(round: number): { ok: true; round: number } | { ok: false; reason: string } {
  if (!Number.isSafeInteger(round) || round < 0) return { ok: false, reason: "轮数无效" };
  if (round >= MAX_ROUND) return { ok: false, reason: "已到第 5 轮,不能再放行" };
  return { ok: true, round: round + 1 };
}

export function autoMergeEnabled(value: string | null | undefined): boolean {
  return value === "true";
}

function section6(text: string): string | null {
  const lines = text.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^##\s*6(?:\s|$|[^0-9])/.test(line)) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function lineHead(line: string): string {
  return line.trim().replace(/^[-*]\s*/, "");
}

function isAllowStop(line: string): boolean {
  const trimmed = lineHead(line);
  return trimmed.startsWith("允许新增的依赖") || trimmed.startsWith("明确禁止");
}

/** 「允许新增:」与「允许新增或修改:」都开始收集。依赖那一行由 isAllowStop 停下。 */
function startsAllowList(line: string): boolean {
  const trimmed = lineHead(line);
  return trimmed.startsWith("允许新增") && !trimmed.startsWith("允许新增的依赖");
}

/** 括号里的反引号是说明,不是路径。 */
function backtickTokens(line: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "(" || ch === "（") {
      depth += 1;
      continue;
    }
    if ((ch === ")" || ch === "）") && depth > 0) {
      depth -= 1;
      continue;
    }
    if (ch !== "`" || depth > 0) continue;
    const end = line.indexOf("`", i + 1);
    if (end < 0) break;
    const token = line.slice(i + 1, end).trim();
    if (token !== "") tokens.push(token);
    i = end;
  }
  return tokens;
}

function normalizeRepoPath(path: string): string | null {
  const slash = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (slash === "" || slash.startsWith("/") || slash.split("/").includes("..") || slash.split("/").includes("")) {
    return null;
  }
  return slash;
}

function isEnvPath(path: string): boolean {
  return path.split("/").some((segment) => segment.startsWith(".env"));
}

type ProtectedKind = "github" | "cursor" | "agents";

function protectedKind(path: string): ProtectedKind | null {
  if (path === "AGENTS.md") return "agents";
  if (path === ".github" || path.startsWith(".github/")) return "github";
  if (path === ".cursor" || path.startsWith(".cursor/")) return "cursor";
  return null;
}

function patternLists(pattern: string, kind: ProtectedKind): boolean {
  const segments = pattern.split("/");
  if (kind === "github") return segments.includes(".github");
  if (kind === "cursor") return segments.includes(".cursor");
  return segments.includes("AGENTS.md");
}

function explicitlyAllowed(file: string, patterns: readonly string[]): boolean {
  const kind = protectedKind(file);
  for (const pattern of patterns) {
    if (!matchGlob(pattern, file)) continue;
    if (kind === null || patternLists(pattern, kind)) return true;
  }
  return false;
}

function excludedFromSize(path: string): boolean {
  return path === "pnpm-lock.yaml" || matchGlob("tests/**", path);
}

function isWholeNumber(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function matchGlob(pattern: string, file: string): boolean {
  const pat = pattern.split("/");
  const path = file.split("/");
  const memo = new Map<string, boolean>();
  const rec = (pi: number, fi: number): boolean => {
    const key = `${pi}:${fi}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    const result = step(pi, fi);
    memo.set(key, result);
    return result;
  };
  const step = (pi: number, fi: number): boolean => {
    if (pi === pat.length) return fi === path.length;
    const part = pat[pi];
    if (part === undefined) return false;
    if (part === "**") {
      if (rec(pi + 1, fi)) return true;
      return fi < path.length && rec(pi, fi + 1);
    }
    if (fi >= path.length) return false;
    const segment = path[fi];
    if (segment === undefined || !matchSegment(part, segment)) return false;
    return rec(pi + 1, fi + 1);
  };
  return rec(0, 0);
}

function matchSegment(pattern: string, text: string): boolean {
  const memo = new Map<string, boolean>();
  const rec = (i: number, j: number): boolean => {
    const key = `${i}:${j}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    const result = segmentStep(i, j);
    memo.set(key, result);
    return result;
  };
  const segmentStep = (i: number, j: number): boolean => {
    if (i === pattern.length) return j === text.length;
    if (pattern[i] === "*") return rec(i + 1, j) || (j < text.length && rec(i, j + 1));
    return j < text.length && pattern[i] === text[j] && rec(i + 1, j + 1);
  };
  return rec(0, 0);
}

function parseJsonObject(stdout: string): Record<string, unknown> | null {
  const text = stdout.replace(/^\uFEFF/, "").trim();
  if (text === "") return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value)) return null;
    return value;
  } catch {
    return null;
  }
}

function hasQuotaSignal(value: Record<string, unknown>): boolean {
  if (value.api_error_status === 429) return true;
  if (typeof value.error_code === "string" && isQuotaToken(value.error_code)) return true;
  const error = value.error;
  if (!isRecord(error)) return false;
  if (error.status === 429 || error.http_status === 429) return true;
  if (typeof error.code === "string" && isQuotaToken(error.code)) return true;
  if (typeof error.type === "string" && isQuotaToken(error.type)) return true;
  return false;
}

function isQuotaToken(value: string): boolean {
  const norm = value.toLowerCase().replace(/-/g, "_");
  return norm === "429" || norm.includes("quota") || norm.includes("rate_limit") || norm.includes("ratelimit") || norm.includes("usage_limit");
}

function readDecision(value: unknown): ClaudeDecision | null {
  if (!isRecord(value)) return null;
  if (value.status !== "pass" && value.status !== "fix" && value.status !== "human") return null;
  const reason = boundedText(value.reason, 1000, true);
  if (reason === null || reason === "") return null;
  const developerPrompt = boundedText(value.developer_prompt, 4000, value.status === "fix");
  if (developerPrompt === null && value.status === "fix") return null;
  if (value.developer_prompt !== undefined && value.developer_prompt !== null && developerPrompt === null) return null;
  const humanQuestion = boundedText(value.human_question, 1000, value.status === "human");
  if (humanQuestion === null && value.status === "human") return null;
  if (value.human_question !== undefined && value.human_question !== null && humanQuestion === null) return null;
  const acResults = readAcResults(value.ac_results);
  if (acResults === null) return null;
  return {
    status: value.status,
    reason,
    developerPrompt: developerPrompt === "" ? null : developerPrompt,
    humanQuestion: humanQuestion === "" ? null : humanQuestion,
    acResults,
  };
}

function boundedText(value: unknown, max: number, required: boolean): string | null {
  if (value === undefined || value === null) return required ? null : "";
  if (typeof value !== "string") return null;
  if ([...value].length > max) return null;
  if (required && value.trim() === "") return null;
  return value;
}

function readAcResults(value: unknown): AcResult[] | null {
  if (!Array.isArray(value)) return null;
  const results: AcResult[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    if (typeof item.id !== "string" || item.id.trim() === "") return null;
    if (item.verdict !== "met" && item.verdict !== "unmet" && item.verdict !== "unknown") return null;
    if (typeof item.evidence !== "string") return null;
    results.push({ id: item.id, verdict: item.verdict, evidence: item.evidence });
  }
  return results;
}

function isPass(claude: ClaudeClassification): boolean {
  return claude.kind === "decision" && claude.decision.status === "pass";
}

function autoMergeBlockers(input: RouteInput): string[] {
  const reasons: string[] = [];
  if (input.gates.size !== "pass") reasons.push("变更行数超过 400");
  if (input.gates.kimi === "unavailable") reasons.push("Kimi 审查不可用,本次由 Claude 单独判断,不自动合并");
  if (input.risk === "R2") reasons.push("这是 R2,合并前请把 Files changed 从头看一遍");
  else if (input.risk !== "R0" && input.risk !== "R1") reasons.push("风险等级不是 R0 或 R1");
  if (!input.autoMergeEnabled) reasons.push("AUTO_MERGE_ENABLED 未打开");
  if (input.mergeHold === "head_sha") reasons.push("head SHA 已变化");
  if (input.mergeHold === "not_mergeable") reasons.push("mergeable 为假");
  if (input.mergeHold === "closed") reasons.push("PR 已关闭");
  if (input.reloadStatus != null) reasons.push(`重新读取 PR 失败,状态码 ${input.reloadStatus}`);
  if (input.mergeFailure !== null) reasons.push(`自动合并失败,合并接口返回 ${input.mergeFailure.statusCode}`);
  return reasons;
}

function unmetItems(input: RouteInput): string[] {
  const items: string[] = [];
  if (input.gates.ci !== "pass") items.push("CI");
  if (input.gates.kimi === "fail") items.push("Kimi");
  if (input.claude.kind === "decision" && input.claude.decision.status === "fix") items.push("Claude 结论为修改");
  return items;
}

function retry(reason: string): RouteResult {
  return {
    action: "retry",
    issueStatus: null,
    addLabels: ["auto-loop-retry"],
    removeLabels: [],
    reason,
    nextRound: null,
    r2ReviewNote: false,
  };
}

function needsHuman(reason: string): RouteResult {
  return {
    action: "needs_human",
    issueStatus: "needs_human",
    addLabels: ["needs-human"],
    removeLabels: [...STALE_LABELS],
    reason,
    nextRound: null,
    r2ReviewNote: false,
  };
}

function autoMerge(): RouteResult {
  return {
    action: "auto_merge",
    issueStatus: "in_review",
    addLabels: [],
    removeLabels: [...STALE_LABELS],
    reason: "自动合并",
    nextRound: null,
    r2ReviewNote: false,
  };
}

function readyToMerge(reasons: readonly string[], r2: boolean): RouteResult {
  return {
    action: "ready_to_merge",
    issueStatus: "in_review",
    addLabels: ["ready-to-merge"],
    removeLabels: [...STALE_LABELS],
    reason: `可以合并。没有自动合并:${reasons.join(";")}`,
    nextRound: null,
    r2ReviewNote: r2,
  };
}

function followup(nextRound: number): RouteResult {
  return {
    action: "followup",
    issueStatus: "in_review",
    addLabels: ["auto-fixing"],
    removeLabels: [...STALE_LABELS],
    reason: "交给同一个 Cursor 任务修改",
    nextRound,
    r2ReviewNote: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
