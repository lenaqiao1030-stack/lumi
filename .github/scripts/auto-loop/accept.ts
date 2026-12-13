// 验收 pick 与 merge。仓库名只来自环境变量 REPO,由调用方传入。
// 不读 PR 里的指令。材料只当数据。

import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { type AcceptanceConfig, type BoardConfig, parseBoardConfig } from "./board.ts";
import { decodeState, redactSecrets, renderIssueBody, type LoopState, type TrackedLoop } from "./logic.ts";
import { deliverWecom, wecomContent } from "./notify.ts";

export type { AcceptanceConfig };

export const REPO_ENV = "REPO";

const SPEC_PATH = /^specs\/[A-Za-z0-9._-]+\.md$/;
const SHA40 = /^[0-9a-fA-F]{40}$/;
const CREDENTIAL =
  /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{10,}|sk-ant-[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}/;
const API = "https://api.github.com";

export type AcceptCandidate = {
  prNumber: number;
  headSha: string;
  specPath: string;
  risk: "R0" | "R1" | "R2";
  issueNumber: number;
  ownerOnly: boolean;
};

export type AcceptGithubOutputs = { pr: string; sha: string; spec: string };

export type AcceptStep = {
  step: string;
  result: "pass" | "fail" | "local_only";
  evidence: string;
};

export type AcceptDecision = {
  status: "pass" | "fail" | "human";
  summary: string;
  steps: AcceptStep[];
};

export type SmokeSummary = { buildOk: boolean; startOk: boolean };

export type ParsedAcceptDecision = { kind: "human" } | { kind: "decision"; decision: AcceptDecision };

export type AcceptGithubResult = { kind: "ok"; body?: unknown; status?: number } | { kind: "auth" } | { kind: "error"; status: number };

export type AcceptGithub = (method: string, path: string, body?: unknown) => Promise<AcceptGithubResult>;

export type AcceptWecom = (content: string) => Promise<{ kind: string; detail?: string }>;

export type AcceptDispatch = (workflow: string) => Promise<void>;

type PullSnapshot = {
  state: "open" | "closed";
  headSha: string;
  labels: Set<string>;
  mergeable: boolean | null;
};

type PickPull = {
  number: number;
  state: "open" | "closed";
  draft: boolean;
  labels: ReadonlySet<string>;
  headSha: string;
  body: string;
  files: readonly string[];
};

export function textHasCredential(text: string): boolean {
  return CREDENTIAL.test(text);
}

export function pickCandidate(input: {
  pulls: readonly PickPull[];
  tracked: readonly TrackedLoop[];
  config: BoardConfig;
  requested: number | null;
  skipOwnerOnly?: boolean;
}): AcceptCandidate | null {
  const patterns = input.config.acceptance?.ownerOnlyPaths ?? [];
  const ranked = input.pulls.filter((pull) => input.requested === null || pull.number === input.requested).slice().sort((left, right) => left.number - right.number);
  for (const pull of ranked) {
    const candidate = toCandidate(pull, input.tracked, patterns);
    if (candidate !== null) return candidate;
  }
  void input.skipOwnerOnly;
  return null;
}

export function pickGithubOutputs(candidate: AcceptCandidate): AcceptGithubOutputs | null {
  if (candidate.ownerOnly) return null;
  if (!Number.isSafeInteger(candidate.prNumber) || candidate.prNumber <= 0) return null;
  if (!SHA40.test(candidate.headSha)) return null;
  if (!SPEC_PATH.test(candidate.specPath)) return null;
  return { pr: String(candidate.prNumber), sha: candidate.headSha, spec: candidate.specPath };
}

export function parseAcceptDecision(text: string, smoke: SmokeSummary): ParsedAcceptDecision {
  if (textHasCredential(text)) return { kind: "human" };
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return { kind: "human" };
  }
  const decision = readDecision(value);
  if (decision === null) return { kind: "human" };
  if (decision.status === "pass" && (!smoke.buildOk || !smoke.startOk)) return { kind: "human" };
  return { kind: "decision", decision };
}

export function planAcceptJudgeRetry(attempt: number): { kind: "schedule"; minutes: 60; acceptRetryCount: number } | { kind: "human" } {
  if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt >= 3) return { kind: "human" };
  return { kind: "schedule", minutes: 60, acceptRetryCount: attempt };
}

export function planAcceptFollowUp(hasMore: boolean): { delayMinutes: 1; workflow: "auto-loop-accept.yml" } | null {
  if (!hasMore) return null;
  return { delayMinutes: 1, workflow: "auto-loop-accept.yml" };
}

export function mergeDecisionAllowsSquash(input: {
  decision: AcceptDecision;
  pickSha: string;
  pr: { state: "open" | "closed"; headSha: string; labels: ReadonlySet<string>; mergeable: boolean | null };
  autoAcceptEnabled: boolean;
}): boolean {
  if (!input.autoAcceptEnabled) return false;
  if (input.pr.state !== "open") return false;
  if (input.pr.headSha !== input.pickSha) return false;
  if (!input.pr.labels.has("ready-to-merge")) return false;
  if (input.pr.mergeable !== true) return false;
  if (input.decision.status !== "pass") return false;
  return input.decision.steps.every((step) => step.result === "pass" || step.result === "local_only");
}

export function readAcceptRetryCount(comments: readonly string[], sha: string): number {
  const pattern = /<!-- accept-retry sha=([0-9a-fA-F]{40}) count=(\d+) -->/;
  let count = 0;
  for (const body of comments) {
    const match = pattern.exec(body);
    if (match?.[1]?.toLowerCase() !== sha.toLowerCase() || match[2] === undefined) continue;
    const value = Number(match[2]);
    if (Number.isSafeInteger(value) && value > count) count = value;
  }
  return count;
}

export async function runAcceptOwnerOnly(input: {
  repo: string;
  token: string;
  webhook: string;
  candidate: AcceptCandidate;
  files: readonly string[];
  issueNumber: number;
  prNumber: number;
  github: AcceptGithub;
  deliverWecom: AcceptWecom;
}): Promise<{ handledOwnerOnly: true; githubOutputs: null }> {
  const reason = ownerOnlyReason(input.files);
  const safe = shield(reason, input.token, input.webhook);
  await input.github("POST", `/repos/${input.repo}/issues/${input.prNumber}/labels`, { labels: ["needs-owner"] });
  await input.github("POST", commentPath(input.repo, input.prNumber), { body: safe });
  await writeStatus(input.github, input.repo, input.issueNumber, input.candidate, "needs_human", safe, false);
  await input.deliverWecom(
    wecomContent({
      event: "needs_human",
      spec: input.candidate.specPath,
      prTitle: null,
      link: prLink(input.repo, input.prNumber),
      linkKind: "pr",
      reason: safe,
    }),
  );
  return { handledOwnerOnly: true, githubOutputs: null };
}

export async function runAcceptMerge(input: {
  repo: string;
  token: string;
  webhook: string;
  candidate: AcceptCandidate;
  decision: AcceptDecision;
  autoAcceptEnabled: boolean;
  hasMoreCandidates: boolean;
  github: AcceptGithub;
  deliverWecom: AcceptWecom;
  dispatchWorkflow: AcceptDispatch;
}): Promise<{ merged: boolean }> {
  const secrets = [input.token, input.webhook];
  if (input.decision.status === "fail" || input.decision.status === "human") {
    await markNotAccepted(input, secrets);
    await scheduleFollowUp(input);
    return { merged: false };
  }
  const live = await readPull(input.github, input.repo, input.candidate.prNumber);
  if (live === null) {
    await input.github("POST", commentPath(input.repo, input.candidate.prNumber), {
      body: shield("重新读取 PR 失败或无法解析,本次不合并,标签保持不变,交给下一次验收。", ...secrets),
    });
    await scheduleFollowUp(input);
    return { merged: false };
  }
  const pr = live;
  if (!mergeDecisionAllowsSquash({ decision: input.decision, pickSha: input.candidate.headSha, pr, autoAcceptEnabled: input.autoAcceptEnabled })) {
    const reason = holdReason(input, pr);
    await input.github("POST", commentPath(input.repo, input.candidate.prNumber), { body: shield(reason, ...secrets) });
    await scheduleFollowUp(input);
    return { merged: false };
  }
  const merged = await input.github("PUT", `/repos/${input.repo}/pulls/${input.candidate.prNumber}/merge`, {
    merge_method: "squash",
    sha: input.candidate.headSha,
  });
  if (merged.kind !== "ok") {
    await input.github("POST", commentPath(input.repo, input.candidate.prNumber), {
      body: shield("合并接口没有成功,标签保持不变,交给下一次验收。", ...secrets),
    });
    await scheduleFollowUp(input);
    return { merged: false };
  }
  await writeStatus(input.github, input.repo, input.candidate.issueNumber, input.candidate, "done", null, true);
  const localOnly = input.decision.steps.filter((step) => step.result === "local_only");
  if (localOnly.length > 0) {
    const lines = ["待本机核实", ...localOnly.map((step) => `- ${step.step}(证据:${step.evidence})`)];
    await input.github("POST", commentPath(input.repo, input.candidate.issueNumber), { body: shield(lines.join("\n"), ...secrets) });
    await input.github("POST", `/repos/${input.repo}/issues/${input.candidate.issueNumber}/labels`, { labels: ["needs-local-check"] });
  }
  await input.dispatchWorkflow("auto-loop-dispatch.yml");
  await input.dispatchWorkflow("auto-loop-reconcile.yml");
  await input.deliverWecom(
    wecomContent({
      event: "accepted",
      spec: input.candidate.specPath,
      prTitle: null,
      link: prLink(input.repo, input.candidate.prNumber),
      linkKind: "pr",
      reason: `待本机核实 ${localOnly.length} 条`,
    }),
  );
  await scheduleFollowUp(input);
  return { merged: true };
}

export async function handleAcceptSlashComment(input: {
  repo: string;
  token: string;
  owner: string;
  commentAuthor: string;
  commentBody: string;
  pull: { number: number; labels: { has(name: string): boolean } };
  issueNumber: number;
  github: AcceptGithub;
  dispatchAccept: (pr: number) => Promise<void>;
}): Promise<"ignored" | "triggered"> {
  const body = input.commentBody.trimStart();
  if (input.commentAuthor !== input.owner || !body.startsWith("/验收") || !input.pull.labels.has("needs-owner")) {
    return "ignored";
  }
  await input.github("DELETE", `/repos/${input.repo}/issues/${input.pull.number}/labels`, { labels: ["needs-owner"] });
  const now = new Date().toISOString();
  let state = blankState(input.pull.number, input.issueNumber, "in_review", null, now, input.repo);
  const current = await input.github("GET", `/repos/${input.repo}/issues/${input.issueNumber}`);
  if (current.kind === "ok" && isRecord(current.body) && typeof current.body.body === "string") {
    const decoded = decodeState(current.body.body);
    if (decoded.ok) state = { ...decoded.state, status: "in_review", lastError: null, updatedAt: now };
  }
  await input.github("PATCH", `/repos/${input.repo}/issues/${input.issueNumber}`, { body: shield(renderIssueBody(state), input.token) });
  await input.dispatchAccept(input.pull.number);
  return "triggered";
}

function toCandidate(pull: PickPull, tracked: readonly TrackedLoop[], patterns: readonly string[]): AcceptCandidate | null {
  if (pull.state !== "open" || pull.draft) return null;
  if (!pull.labels.has("ready-to-merge")) return null;
  if (pull.labels.has("needs-owner") || pull.labels.has("accept-failed")) return null;
  const specPath = specFromBody(pull.body);
  if (specPath === null) return null;
  const loop = tracked.find((item) => !item.closed && item.state.status === "in_review" && item.state.prNumber === pull.number && item.state.spec === specPath);
  if (loop === undefined) return null;
  return {
    prNumber: pull.number,
    headSha: pull.headSha,
    specPath,
    risk: riskOf(pull.body),
    issueNumber: 0,
    ownerOnly: pull.files.some((file) => fileIsOwnerOnly(file, patterns)),
  };
}

function specFromBody(body: string): string | null {
  const line = firstLine(body).trim();
  const match = /^Spec:\s+(\S+)\s*$/.exec(line);
  const path = match?.[1];
  if (path === undefined || !SPEC_PATH.test(path)) return null;
  return path;
}

function firstLine(text: string): string {
  const index = text.search(/\r?\n/);
  return index < 0 ? text : text.slice(0, index);
}

function riskOf(body: string): "R0" | "R1" | "R2" {
  for (const line of body.split(/\r?\n/)) {
    const match = /风险等级[:：]\s*(R0|R1|R2)\b/.exec(line);
    if (match?.[1] === "R0" || match?.[1] === "R1" || match?.[1] === "R2") return match[1];
  }
  return "R2";
}

const DECISION_KEYS = new Set(["status", "summary", "steps"]);
const STEP_KEYS = new Set(["step", "result", "evidence"]);
const SUMMARY_MAX = 1000;

function readDecision(value: unknown): AcceptDecision | null {
  if (!isRecord(value) || !exactKeys(value, DECISION_KEYS)) return null;
  if (value.status !== "pass" && value.status !== "fail" && value.status !== "human") return null;
  if (typeof value.summary !== "string" || value.summary.trim() === "" || codePoints(value.summary) > SUMMARY_MAX) return null;
  if (textHasCredential(value.summary)) return null;
  const steps = readSteps(value.steps);
  if (steps === null) return null;
  return { status: value.status, summary: value.summary, steps };
}

function readSteps(value: unknown): AcceptStep[] | null {
  if (!Array.isArray(value)) return null;
  const steps: AcceptStep[] = [];
  for (const item of value) {
    if (!isRecord(item) || !exactKeys(item, STEP_KEYS)) return null;
    if (typeof item.step !== "string" || item.step.trim() === "") return null;
    if (typeof item.evidence !== "string" || item.evidence.trim() === "") return null;
    if (item.result !== "pass" && item.result !== "fail" && item.result !== "local_only") return null;
    if (textHasCredential(`${item.step}\n${item.evidence}`)) return null;
    steps.push({ step: item.step, result: item.result, evidence: item.evidence });
  }
  return steps;
}

function exactKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function codePoints(text: string): number {
  return Array.from(text).length;
}

/** 空串表示没给 pr。给了但不是正整数时停止,不改选其他候选。 */
export function planRequestedPr(raw: string | undefined): { action: "pick"; requested: number | null } | { action: "stop" } {
  const text = raw?.trim() ?? "";
  if (text === "") return { action: "pick", requested: null };
  const pr = positiveInt(text);
  if (pr === null) return { action: "stop" };
  return { action: "pick", requested: pr };
}

function ownerOnlyReason(paths: readonly string[]): string {
  const list = paths.length === 0 ? "(无)" : paths.join("、");
  return `这份改动涉及自动化本身(${list}),按约定等你看过再合并。看过后在 PR 下评论 /验收 即可继续。`;
}

function holdReason(
  input: { autoAcceptEnabled: boolean; candidate: AcceptCandidate },
  pr: PullSnapshot,
): string {
  if (!input.autoAcceptEnabled) return "AUTO_ACCEPT_ENABLED 未打开,本次不合并,标签保持不变。";
  if (pr.state !== "open") return "PR 已不是打开状态,本次不合并,标签保持不变。";
  if (pr.headSha !== input.candidate.headSha) return "head SHA 已变化,本次不合并,标签保持不变,交给下一次验收。";
  if (!pr.labels.has("ready-to-merge")) return "PR 已不带 ready-to-merge,本次不合并,标签保持不变。";
  return "PR 当前不能合并,本次不合并,标签保持不变,交给下一次验收。";
}

async function markNotAccepted(
  input: {
    repo: string;
    token: string;
    webhook: string;
    candidate: AcceptCandidate;
    decision: AcceptDecision;
    github: AcceptGithub;
    deliverWecom: AcceptWecom;
  },
  secrets: readonly string[],
): Promise<void> {
  const evidence = input.decision.steps
    .filter((step) => step.result !== "pass")
    .map((step) => `- ${step.step}: ${step.result}(证据:${step.evidence})`);
  const comment = [`验收未通过。`, input.decision.summary, ...evidence].join("\n");
  await input.github("DELETE", `/repos/${input.repo}/issues/${input.candidate.prNumber}/labels`, { labels: ["ready-to-merge"] });
  await input.github("POST", `/repos/${input.repo}/issues/${input.candidate.prNumber}/labels`, { labels: ["accept-failed"] });
  await input.github("POST", commentPath(input.repo, input.candidate.prNumber), { body: shield(comment, ...secrets) });
  const reason = "验收未通过,见 PR 评论";
  await writeStatus(input.github, input.repo, input.candidate.issueNumber, input.candidate, "needs_human", reason, false);
  await input.deliverWecom(
    wecomContent({
      event: "needs_human",
      spec: input.candidate.specPath,
      prTitle: null,
      link: prLink(input.repo, input.candidate.prNumber),
      linkKind: "pr",
      reason,
    }),
  );
}

async function scheduleFollowUp(input: { repo: string; hasMoreCandidates: boolean; github: AcceptGithub }): Promise<void> {
  const follow = planAcceptFollowUp(input.hasMoreCandidates);
  if (follow === null) return;
  await input.github("POST", `/repos/${input.repo}/actions/workflows/auto-loop-retry-timer.yml/dispatches`, {
    ref: "main",
    inputs: { delay_minutes: String(follow.delayMinutes), workflow: follow.workflow },
  });
}

async function writeStatus(
  github: AcceptGithub,
  repo: string,
  issueNumber: number,
  candidate: AcceptCandidate,
  status: LoopState["status"],
  lastError: string | null,
  closeIssue: boolean,
): Promise<void> {
  const now = new Date().toISOString();
  let state = blankState(candidate.prNumber, issueNumber, status, lastError, now, repo);
  state.spec = candidate.specPath;
  const current = await github("GET", `/repos/${repo}/issues/${issueNumber}`);
  if (current.kind === "ok" && isRecord(current.body) && typeof current.body.body === "string") {
    const decoded = decodeState(current.body.body);
    if (decoded.ok) state = { ...decoded.state, status, lastError, updatedAt: now };
  }
  const payload: { body: string; state?: "closed" } = { body: renderIssueBody(state) };
  if (closeIssue) payload.state = "closed";
  await github("PATCH", `/repos/${repo}/issues/${issueNumber}`, payload);
}

function blankState(prNumber: number, issueNumber: number, status: LoopState["status"], lastError: string | null, now: string, repo: string): LoopState {
  void issueNumber;
  return {
    version: 1,
    spec: "specs/unknown.md",
    status,
    agentId: null,
    runId: null,
    prUrl: prLink(repo, prNumber),
    prNumber,
    round: 0,
    launchedAt: null,
    updatedAt: now,
    lastError,
  };
}

async function readPull(github: AcceptGithub, repo: string, prNumber: number): Promise<PullSnapshot | null> {
  const loaded = await github("GET", `/repos/${repo}/pulls/${prNumber}`);
  if (loaded.kind !== "ok" || loaded.body === undefined) return null;
  return parsePull(loaded.body);
}

function parsePull(value: unknown): PullSnapshot | null {
  if (!isRecord(value)) return null;
  if (value.state !== "open" && value.state !== "closed") return null;
  const head = isRecord(value.head) && typeof value.head.sha === "string" ? value.head.sha : null;
  if (head === null) return null;
  return {
    state: value.state,
    headSha: head,
    labels: labelNames(value.labels),
    mergeable: value.mergeable === true ? true : value.mergeable === false ? false : null,
  };
}

function labelNames(value: unknown): Set<string> {
  const names = new Set<string>();
  if (!Array.isArray(value)) return names;
  for (const label of value) {
    if (typeof label === "string" && label !== "") names.add(label);
    else if (isRecord(label) && typeof label.name === "string" && label.name !== "") names.add(label.name);
  }
  return names;
}

function commentPath(repo: string, number: number): string {
  return `/repos/${repo}/issues/comments/${number}`;
}

function prLink(repo: string, number: number): string {
  return `https://github.com/${repo}/pull/${number}`;
}

function shield(text: string, ...secrets: readonly string[]): string {
  return redactSecrets(text, secrets).replaceAll("-->", "—>");
}

function fileIsOwnerOnly(file: string, patterns: readonly string[]): boolean {
  const path = normalizeRepoPath(file);
  if (path === null) return true;
  return patterns.some((pattern) => matchGlob(pattern, path));
}

function normalizeRepoPath(path: string): string | null {
  const slash = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (slash === "" || slash.startsWith("/") || slash.split("/").some((segment) => segment === "" || segment === "..")) return null;
  return slash;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined || entry === "") return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

function writeGithubOutput(lines: readonly string[]): void {
  const file = process.env.GITHUB_OUTPUT;
  if (file === undefined || file === "") return;
  appendFileSync(file, `${lines.join("\n")}\n`);
}

const LABEL_META: Record<string, { color: string; description: string }> = {
  "needs-owner": { color: "B60205", description: "改动涉及自动化本身,等维护者点头" },
  "accept-failed": { color: "D93F0B", description: "验收未通过" },
  "needs-local-check": { color: "FBCA04", description: "还有待本机核实的步骤" },
};

async function rawGithub(token: string, method: string, path: string, body?: unknown): Promise<AcceptGithubResult> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "User-Agent": "auto-loop",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  try {
    const response = await fetch(`${API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: unknown;
    if (text === "") parsed = undefined;
    else {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = undefined;
      }
    }
    if (response.status === 401 || response.status === 403) return { kind: "auth" };
    if (response.status === 404 && method === "DELETE") return { kind: "ok", status: response.status, body: parsed };
    if (response.status < 200 || response.status >= 300) return { kind: "error", status: response.status };
    return { kind: "ok", status: response.status, body: parsed };
  } catch {
    return { kind: "error", status: 0 };
  }
}

function liveGithub(token: string, repo: string): AcceptGithub {
  return async (method, path, body) => {
    if (method === "DELETE" && path.endsWith("/labels") && isRecord(body) && Array.isArray(body.labels)) {
      for (const name of body.labels) {
        if (typeof name !== "string" || name === "") continue;
        const removed = await rawGithub(token, "DELETE", `${path}/${encodeURIComponent(name)}`);
        if (removed.kind === "auth") return removed;
      }
      return { kind: "ok" };
    }
    const comment = /\/issues\/comments\/(\d+)$/.exec(path);
    const realPath = comment?.[1] === undefined ? path : path.replace(/\/issues\/comments\/(\d+)$/, `/issues/${comment[1]}/comments`);
    if (method === "POST" && /\/issues\/\d+\/labels$/.test(realPath) && isRecord(body) && Array.isArray(body.labels)) {
      for (const name of body.labels) {
        if (typeof name !== "string" || name === "") continue;
        const meta = LABEL_META[name];
        const created = await rawGithub(token, "POST", `/repos/${repo}/labels`, {
          name,
          color: meta?.color ?? "ededed",
          description: meta?.description ?? name,
        });
        if (created.kind === "auth") return created;
      }
    }
    return rawGithub(token, method, realPath, body);
  };
}

async function listAll(github: AcceptGithub, path: string): Promise<unknown[] | null> {
  const items: unknown[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const sep = path.includes("?") ? "&" : "?";
    const listed = await github("GET", `${path}${sep}per_page=100&page=${page}`);
    if (listed.kind !== "ok" || !Array.isArray(listed.body)) return null;
    items.push(...listed.body);
    if (listed.body.length < 100) return items;
  }
  return items;
}

function envValue(name: string): string {
  return process.env[name]?.trim() ?? "";
}

async function acceptMain(): Promise<number> {
  const mode = envValue("ACCEPT_MODE");
  const token = envValue("GITHUB_TOKEN");
  const repo = envValue(REPO_ENV);
  if (token === "" || repo === "") {
    console.warn("缺少仓库或令牌,本次不验收");
    return 1;
  }
  const github = liveGithub(token, repo);
  const webhook = envValue("WECOM_WEBHOOK_URL");
  if (mode === "merge") return mergeMain(github, repo, token, webhook);
  return pickMain(github, repo, token, webhook);
}

async function pickMain(github: AcceptGithub, repo: string, token: string, webhook: string): Promise<number> {
  const requestPlan = planRequestedPr(process.env.REQUESTED_PR);
  if (requestPlan.action === "stop") return 0;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(".github/auto-loop/config.json", "utf8")) as unknown;
  } catch {
    console.warn("读不到验收配置");
    return 1;
  }
  const parsed = parseBoardConfig(raw);
  if (!parsed.ok || parsed.config.acceptance === undefined) {
    console.warn(parsed.ok ? "缺少 acceptance 配置,本次不验收" : parsed.error);
    return 1;
  }
  const event = envValue("EVENT_NAME");
  let requested = requestPlan.requested;
  let skipOwnerOnly = false;
  if (event === "issue_comment") {
    const prNumber = positiveInt(envValue("ISSUE_NUMBER"));
    if (prNumber === null) return 0;
    const pull = await readCommentPull(github, repo, prNumber);
    const issueNumber = await findIssueNumber(github, repo, prNumber);
    if (pull === null || issueNumber === null) return 0;
    const handled = await handleAcceptSlashComment({
      repo,
      token,
      owner: envValue("REPO_OWNER"),
      commentAuthor: envValue("COMMENT_AUTHOR"),
      commentBody: process.env.COMMENT_BODY ?? "",
      pull,
      issueNumber,
      github,
      dispatchAccept: async () => {
        requested = prNumber;
        skipOwnerOnly = true;
      },
    });
    if (handled !== "triggered") return 0;
  }
  const loaded = await loadPickInput(github, repo);
  if (loaded === null) return 1;
  const candidate = pickCandidate({ pulls: loaded.pulls, tracked: loaded.tracked, config: parsed.config, requested, skipOwnerOnly });
  if (candidate === null) return 0;
  const issueNumber = loaded.issueByPr.get(candidate.prNumber) ?? 0;
  const ready = { ...candidate, issueNumber };
  if (ready.ownerOnly && !skipOwnerOnly) {
    await runAcceptOwnerOnly({
      repo,
      token,
      webhook,
      candidate: ready,
      files: (loaded.files.get(ready.prNumber) ?? []).filter((file) =>
        fileIsOwnerOnly(file, parsed.config.acceptance?.ownerOnlyPaths ?? []),
      ),
      issueNumber,
      prNumber: ready.prNumber,
      github,
      deliverWecom: async (content) => {
        const sent = await deliverWecom({
          fetch: globalThis.fetch,
          webhook,
          last: null,
          event: "needs_human",
          sha: ready.headSha,
          content,
        });
        return sent.kind === "warn" ? { kind: sent.kind, detail: sent.detail } : { kind: sent.kind };
      },
    });
    return 0;
  }
  const outputs = pickGithubOutputs(skipOwnerOnly ? { ...ready, ownerOnly: false } : ready);
  if (outputs === null) return 0;
  writeGithubOutput([`pr=${outputs.pr}`, `sha=${outputs.sha}`, `spec=${outputs.spec}`, `issue=${ready.issueNumber}`]);
  return 0;
}

async function mergeMain(github: AcceptGithub, repo: string, token: string, webhook: string): Promise<number> {
  const prNumber = positiveInt(envValue("ACCEPT_PR"));
  const sha = envValue("ACCEPT_SHA");
  const specPath = envValue("ACCEPT_SPEC");
  const issueNumber = positiveInt(envValue("ACCEPT_ISSUE")) ?? 0;
  const status = envValue("ACCEPT_STATUS");
  if (prNumber === null || !SHA40.test(sha) || !SPEC_PATH.test(specPath)) return 0;
  const candidate: AcceptCandidate = {
    prNumber,
    headSha: sha,
    specPath,
    risk: "R2",
    issueNumber,
    ownerOnly: false,
  };
  if (status === "retry") {
    const attempt = positiveInt(envValue("ACCEPT_RETRY")) ?? 3;
    const plan = planAcceptJudgeRetry(attempt);
    if (plan.kind === "human") {
      await runAcceptMerge({
        repo,
        token,
        webhook,
        candidate,
        decision: { status: "human", summary: "额度或限流已连续 3 次", steps: [] },
        autoAcceptEnabled: false,
        hasMoreCandidates: await hasMoreCandidates(github, repo, prNumber),
        github,
        deliverWecom: (content) => sendWecom(webhook, "needs_human", sha, content),
        dispatchWorkflow: async (workflow) => {
          await github("POST", `/repos/${repo}/actions/workflows/${workflow}/dispatches`, { ref: "main" });
        },
      });
      return 0;
    }
    await github("POST", commentPath(repo, prNumber), {
      body: `验收遇到额度或限流,已安排 ${plan.minutes} 分钟后重跑(第 ${plan.acceptRetryCount} 次)。\n<!-- accept-retry sha=${sha} count=${plan.acceptRetryCount} -->`,
    });
    await github("POST", `/repos/${repo}/actions/workflows/auto-loop-retry-timer.yml/dispatches`, {
      ref: "main",
      inputs: { delay_minutes: String(plan.minutes), workflow: "auto-loop-accept.yml" },
    });
    return 0;
  }
  const more = await hasMoreCandidates(github, repo, prNumber);
  const decision = readDecision(parseJson(envValue("ACCEPT_DECISION")));
  if (decision === null) {
    await runAcceptMerge({
      repo,
      token,
      webhook,
      candidate,
      decision: { status: "human", summary: "验收结论无法解析", steps: [] },
      autoAcceptEnabled: envValue("AUTO_ACCEPT_ENABLED") === "true",
      hasMoreCandidates: more,
      github,
      deliverWecom: (content) => sendWecom(webhook, "needs_human", sha, content),
      dispatchWorkflow: async (workflow) => {
        await github("POST", `/repos/${repo}/actions/workflows/${workflow}/dispatches`, { ref: "main" });
      },
    });
    return 0;
  }
  await runAcceptMerge({
    repo,
    token,
    webhook,
    candidate,
    decision,
    autoAcceptEnabled: envValue("AUTO_ACCEPT_ENABLED") === "true",
    hasMoreCandidates: more,
    github,
    deliverWecom: (content) => sendWecom(webhook, decision.status === "pass" ? "accepted" : "needs_human", sha, content),
    dispatchWorkflow: async (workflow) => {
      await github("POST", `/repos/${repo}/actions/workflows/${workflow}/dispatches`, { ref: "main" });
    },
  });
  return 0;
}

async function sendWecom(webhook: string, event: "accepted" | "needs_human", sha: string, content: string): Promise<{ kind: string; detail?: string }> {
  const sent = await deliverWecom({ fetch: globalThis.fetch, webhook, last: null, event, sha, content });
  return sent.kind === "warn" ? { kind: sent.kind, detail: sent.detail } : { kind: sent.kind };
}

function parseJson(text: string): unknown {
  if (text === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function positiveInt(raw: string): number | null {
  if (!/^[1-9][0-9]*$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

async function hasMoreCandidates(github: AcceptGithub, repo: string, current: number): Promise<boolean> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(".github/auto-loop/config.json", "utf8")) as unknown;
  } catch {
    return false;
  }
  const parsed = parseBoardConfig(raw);
  if (!parsed.ok) return false;
  const loaded = await loadPickInput(github, repo);
  if (loaded === null) return false;
  const rest = loaded.pulls.filter((pull) => pull.number !== current);
  return pickCandidate({ pulls: rest, tracked: loaded.tracked, config: parsed.config, requested: null }) !== null;
}

async function readCommentPull(github: AcceptGithub, repo: string, prNumber: number): Promise<{ number: number; labels: Set<string> } | null> {
  const loaded = await github("GET", `/repos/${repo}/pulls/${prNumber}`);
  if (loaded.kind !== "ok" || !isRecord(loaded.body)) return null;
  return { number: prNumber, labels: labelNames(loaded.body.labels) };
}

async function findIssueNumber(github: AcceptGithub, repo: string, prNumber: number): Promise<number | null> {
  const issues = await listAll(github, `/repos/${repo}/issues?state=open&labels=${encodeURIComponent("auto-loop")}`);
  if (issues === null) return null;
  for (const item of issues) {
    if (!isRecord(item) || typeof item.number !== "number" || typeof item.body !== "string" || "pull_request" in item) continue;
    const decoded = decodeState(item.body);
    if (decoded.ok && decoded.state.prNumber === prNumber) return item.number;
  }
  return null;
}

async function loadPickInput(
  github: AcceptGithub,
  repo: string,
): Promise<{ pulls: PickPull[]; tracked: TrackedLoop[]; issueByPr: Map<number, number>; files: Map<number, string[]> } | null> {
  const issueItems = await listAll(github, `/repos/${repo}/issues?state=open&labels=${encodeURIComponent("auto-loop")}`);
  const pullItems = await listAll(github, `/repos/${repo}/pulls?state=open`);
  if (issueItems === null || pullItems === null) return null;
  const tracked: TrackedLoop[] = [];
  const issueByPr = new Map<number, number>();
  for (const item of issueItems) {
    if (!isRecord(item) || typeof item.number !== "number" || typeof item.body !== "string" || "pull_request" in item) continue;
    const decoded = decodeState(item.body);
    if (!decoded.ok) continue;
    tracked.push({ state: decoded.state, closed: item.state === "closed" });
    if (decoded.state.prNumber !== null) issueByPr.set(decoded.state.prNumber, item.number);
  }
  const files = new Map<number, string[]>();
  const pulls: PickPull[] = [];
  for (const item of pullItems) {
    if (!isRecord(item) || typeof item.number !== "number") continue;
    const names = await pullFiles(github, repo, item.number);
    files.set(item.number, names);
    const head = isRecord(item.head) && typeof item.head.sha === "string" ? item.head.sha : "";
    pulls.push({
      number: item.number,
      state: item.state === "closed" ? "closed" : "open",
      draft: item.draft === true,
      labels: labelNames(item.labels),
      headSha: head,
      body: typeof item.body === "string" ? item.body : "",
      files: names,
    });
  }
  return { pulls, tracked, issueByPr, files };
}

async function pullFiles(github: AcceptGithub, repo: string, prNumber: number): Promise<string[]> {
  const items = await listAll(github, `/repos/${repo}/pulls/${prNumber}/files`);
  if (items === null) return [];
  const names: string[] = [];
  for (const item of items) {
    if (isRecord(item) && typeof item.filename === "string") names.push(item.filename);
  }
  return names;
}

if (isDirectRun()) {
  acceptMain()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "验收脚本失败";
      console.warn(redactSecrets(message, [process.env.GITHUB_TOKEN ?? "", process.env.WECOM_WEBHOOK_URL ?? ""]));
      process.exitCode = 1;
    });
}
