// AUTO-02 裁决 I/O。入口:node .github/scripts/auto-loop/adjudicate-run.ts
// 模块求值时不访问网络。GitHub、Cursor 只走注入的 fetch;git 与 Claude 只走注入的进程运行器。
// 自动合并只在 3.11 的复核通过后调用。其余情况改为通知人合并。

import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  autoMergeEnabled,
  planContinueRound,
  readAdjudicateState,
  routeVerdict,
  scopeGate,
  sizeGate,
  type AcResult,
  type FileDiffStat,
  type MergeHold,
  type RouteResult,
} from "./adjudicate.ts";
import { checkoutPull } from "./checkout.ts";
import { claudeArgs, claudeChildEnv, classifyClaudeRun, CLAUDE_TIMEOUT_MS } from "./claude-cli.ts";
import { planKimiFailure } from "./kimi-plan.ts";
import {
  CURSOR_BUSY_REASON,
  CURSOR_QUOTA_REASON,
  CURSOR_TRANSIENT_REASON,
  cursorFailure,
  decodeState,
  needsHumanComment,
  parseSpec,
  planBodyWrite,
  redactSecrets,
  withRetryCount,
  type LoopState,
  type NotifyEvent,
} from "./logic.ts";
import { BLIND_RETRY_MINUTES, manualRetryLine, planCountedRetry, readRetryCount } from "./retry-timer.ts";
import { runProcess as defaultRunProcess, type ProcessResult, type ProcessRunner } from "./process.ts";
import { deliverWecom, notificationReason, wecomContent } from "./notify.ts";
import {
  buildClaudeMaterials,
  buildFollowupPrompt,
  buildVerdictComment,
  failedGateLines,
  gateProse,
  gateSnapshot,
  nextStepText,
  type GateFacts,
  type KimiFact,
} from "./prompt.ts";

export const REQUEST_TIMEOUT_MS = 30_000;
/** GitHub 仍在计算 mergeable 时,两次读取之间的等待。 */
export const MERGEABLE_WAIT_MS = 3_000;
/** 第一次读取,加上最多 3 次重读。 */
export const MERGEABLE_READ_LIMIT = 4;
/** 正忙时每次查询或直接重试 POST 之前的等待。从第一次 409 起最多 10 次。 */
const BUSY_WAIT_MS = 60_000;
const BUSY_POLL_LIMIT = 10;
/** 一次 deliver 里 busy 与 transient 的等待加在一起不超过 10 分钟。 */
const FOLLOWUP_WAIT_BUDGET_MS = BUSY_POLL_LIMIT * BUSY_WAIT_MS;
/** 暂时失败:60 秒、120 秒各重试一次。 */
const TRANSIENT_WAIT_MS = [60_000, 120_000] as const;
const ACTIVE_RUN_STATUSES = new Set(["CREATING", "RUNNING", "WAITING_FOR_BACKGROUND_WORK"]);

function isCursorRetryReason(reason: string): boolean {
  return reason === CURSOR_BUSY_REASON || reason === CURSOR_TRANSIENT_REASON || reason === CURSOR_QUOTA_REASON;
}

function cursorFallbackMark(sha: string): string {
  return `<!-- cursor-fallback sha=${sha} -->`;
}

const KIMI_MARK = /<!-- kimi-review sha=([0-9a-f]{40}) status=(ok|failed) blockers=(\d+|unknown) -->/;
const VERDICT_MARK = /<!-- claude-verdict sha=([0-9a-f]{40}) round=(\d+) status=([a-z_]+) -->/;
const BOT = "github-actions[bot]";

const LABEL_META: Record<string, { color: string; description: string }> = {
  "ready-to-merge": { color: "0E8A16", description: "可以合并,等人工合并" },
  "auto-fixing": { color: "FBCA04", description: "已交回 Cursor 修改" },
  "needs-human": { color: "B60205", description: "需要人决定" },
  "auto-loop-retry": { color: "D93F0B", description: "等待后续裁决运行重试" },
};

const PASSING_FACTS: GateFacts = {
  ciConclusion: "success",
  scope: { pass: true, patterns: [], violations: [] },
  size: { pass: true, countedLines: 0, excluded: [] },
  kimi: { kind: "pass", status: "ok", blockers: 0 },
};

export type AdjudicateEvent =
  | { type: "workflow_run"; headSha: string }
  | { type: "schedule" }
  | { type: "issue_comment"; prNumber: number; body: string; authorAssociation: string };

export type AdjudicateEnv = {
  CURSOR_API_KEY?: string | undefined;
  GITHUB_TOKEN?: string | undefined;
  CLAUDE_CODE_OAUTH_TOKEN?: string | undefined;
  REPO?: string | undefined;
  REPO_OWNER?: string | undefined;
  AUTO_MERGE_ENABLED?: string | undefined;
  WECOM_WEBHOOK_URL?: string | undefined;
  PATH?: string | undefined;
  CLAUDE_BIN?: string | undefined;
  EVENT_NAME?: string | undefined;
  HEAD_SHA?: string | undefined;
  COMMENT_BODY?: string | undefined;
  AUTHOR_ASSOCIATION?: string | undefined;
  ISSUE_NUMBER?: string | undefined;
  RUNNER_TEMP?: string | undefined;
};

export type AdjudicateIO = {
  fetch: typeof fetch;
  runProcess: ProcessRunner;
  env: AdjudicateEnv;
  now: () => string;
  readRepoFile: (path: string) => string | null;
  warn: (message: string) => void;
  runnerTemp: string;
  repoRoot: string;
  event: AdjudicateEvent;
  /** 缺省为真实等待。测试注入后不应卡住。 */
  sleep?: (ms: number) => Promise<void>;
};

type Pull = {
  number: number;
  title: string;
  body: string;
  open: boolean;
  sha: string;
  /** GitHub `head.ref`。缺失时为空字符串。 */
  headRef: string;
  sameRepo: boolean;
  /** null 表示 GitHub 还在计算。字段缺失按 false。 */
  mergeable: boolean | null;
  labels: Set<string>;
};

type Tracked = {
  number: number;
  body: string;
  open: boolean;
  state: LoopState | null;
  labels: Set<string>;
};

type Note = { body: string; user: string };

type FileStat = { path: string; previous: string | null; additions: number; deletions: number };

type Gh =
  | { kind: "ok"; status: number; body: unknown }
  | { kind: "auth" }
  | { kind: "missing" }
  | { kind: "error"; status: number; body: unknown };

type Listed = { ok: true; items: unknown[] } | { ok: false; auth: boolean; truncated: boolean };

type KimiParsed = { status: "ok" | "failed"; blockers: number | "unknown"; body: string };

type OwnerCommand = { kind: "continue"; note: string } | { kind: "recheck" } | null;

export function eventFromEnv(env: AdjudicateEnv): AdjudicateEvent | null {
  if (env.EVENT_NAME === "schedule" || env.EVENT_NAME === "workflow_dispatch") return { type: "schedule" };
  if (env.EVENT_NAME === "workflow_run") {
    const sha = env.HEAD_SHA?.trim().toLowerCase() ?? "";
    if (!/^[0-9a-f]{40}$/.test(sha)) return null;
    return { type: "workflow_run", headSha: sha };
  }
  if (env.EVENT_NAME === "issue_comment") {
    const prNumber = Number(env.ISSUE_NUMBER);
    if (!Number.isSafeInteger(prNumber) || prNumber <= 0) return null;
    return {
      type: "issue_comment",
      prNumber,
      body: env.COMMENT_BODY ?? "",
      authorAssociation: env.AUTHOR_ASSOCIATION ?? "",
    };
  }
  return null;
}

export function ownerCommand(body: string, association: string): OwnerCommand {
  if (association !== "OWNER") return null;
  if (body.startsWith("/重审")) return { kind: "recheck" };
  if (body.startsWith("/继续")) return { kind: "continue", note: body.slice("/继续".length).trim() };
  return null;
}

export async function runAdjudicate(io: AdjudicateIO): Promise<{ exitCode: number }> {
  const cursorKey = io.env.CURSOR_API_KEY?.trim() ?? "";
  const token = io.env.GITHUB_TOKEN?.trim() ?? "";
  const oauth = io.env.CLAUDE_CODE_OAUTH_TOKEN?.trim() ?? "";
  const sleep = io.sleep ?? wait;
  const webhook = io.env.WECOM_WEBHOOK_URL?.trim() ?? "";
  const repo = io.env.REPO?.trim() ?? "";
  const owner = io.env.REPO_OWNER?.trim() ?? "";
  const secrets = [cursorKey, token, oauth, webhook];
  const warn = (message: string): void => {
    io.warn(redactSecrets(message, secrets));
  };
  const halt = (message: string): { exitCode: number } => {
    warn(message);
    return { exitCode: 0 };
  };
  const redact = (text: string): string => redactSecrets(text, secrets);
  const shield = (text: string): string => redact(text).replaceAll("-->", "—>");

  if (token === "" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !/^[A-Za-z0-9_.-]+$/.test(owner)) {
    return halt("缺少 GITHUB_TOKEN、REPO 或 REPO_OWNER,本次不裁决");
  }
  const repoUrl = `https://github.com/${repo}.git`;
  const knownLabels = new Set<string>();

  const github = async (
    method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT",
    path: string,
    body?: unknown,
    accept = "application/vnd.github+json",
  ): Promise<Gh> => {
    const url = path.startsWith("https://") ? path : `https://api.github.com${path}`;
    if (!url.startsWith("https://api.github.com/")) return { kind: "error", status: 0, body: null };
    const headers: Record<string, string> = {
      Accept: accept,
      Authorization: `Bearer ${token}`,
      "User-Agent": "lumi-auto-loop",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const result = await send(io.fetch, url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      parseJson: accept === "application/vnd.github+json",
    });
    if (result.status === 401 || result.status === 403) return { kind: "auth" };
    if (result.status === 404) return { kind: "missing" };
    if (result.network || result.status < 200 || result.status >= 300) {
      return { kind: "error", status: result.status, body: result.body };
    }
    return { kind: "ok", status: result.status, body: result.body };
  };

  const listAll = async (path: string): Promise<Listed> => {
    const items: unknown[] = [];
    for (let page = 1; page <= 10; page += 1) {
      const sep = path.includes("?") ? "&" : "?";
      const listed = await github("GET", `${path}${sep}per_page=100&page=${page}`);
      if (listed.kind === "auth") return { ok: false, auth: true, truncated: false };
      if (listed.kind !== "ok" || !Array.isArray(listed.body)) return { ok: false, auth: false, truncated: false };
      items.push(...listed.body);
      if (listed.body.length < 100) return { ok: true, items };
    }
    return { ok: false, auth: false, truncated: true };
  };

  const commentOn = async (number: number, body: string): Promise<"auth" | "ok" | "fail"> => {
    const noted = await github("POST", `/repos/${repo}/issues/${number}/comments`, { body: redact(body) });
    if (noted.kind === "auth") return "auth";
    if (noted.kind !== "ok") {
      warn(`发表评论失败:#${number}`);
      return "fail";
    }
    return "ok";
  };

  const ensureLabel = async (name: string): Promise<"auth" | "ok" | "fail"> => {
    if (knownLabels.has(name)) return "ok";
    const meta = LABEL_META[name];
    const current = await github("GET", `/repos/${repo}/labels/${encodeURIComponent(name)}`);
    if (current.kind === "auth") return "auth";
    if (current.kind === "ok") {
      knownLabels.add(name);
      return "ok";
    }
    if (current.kind !== "missing") return "fail";
    const created = await github("POST", `/repos/${repo}/labels`, {
      name,
      color: meta?.color ?? "ededed",
      description: meta?.description ?? name,
    });
    if (created.kind === "auth") return "auth";
    if (created.kind === "ok" || (created.kind === "error" && created.status === 422)) {
      knownLabels.add(name);
      return "ok";
    }
    return "fail";
  };

  const addLabel = async (number: number, name: string, bucket: Set<string>): Promise<"auth" | "ok" | "fail"> => {
    const ensured = await ensureLabel(name);
    if (ensured === "auth") return "auth";
    if (ensured !== "ok") {
      warn(`标签 ${name} 不可用`);
      return "fail";
    }
    const added = await github("POST", `/repos/${repo}/issues/${number}/labels`, { labels: [name] });
    if (added.kind === "auth") return "auth";
    if (added.kind === "ok" || (added.kind === "error" && added.status === 422)) {
      bucket.add(name);
      return "ok";
    }
    warn(`给 #${number} 加标签 ${name} 失败`);
    return "fail";
  };

  const removeLabel = async (number: number, name: string, bucket: Set<string>): Promise<"auth" | "ok"> => {
    const removed = await github("DELETE", `/repos/${repo}/issues/${number}/labels/${encodeURIComponent(name)}`);
    if (removed.kind === "auth") return "auth";
    bucket.delete(name);
    return "ok";
  };

  const applyPrLabels = async (pull: Pull, routed: RouteResult): Promise<"auth" | "ok"> => {
    for (const name of routed.removeLabels) {
      if ((await removeLabel(pull.number, name, pull.labels)) === "auth") return "auth";
    }
    for (const name of routed.addLabels) {
      const added = await addLabel(pull.number, name, pull.labels);
      if (added === "auth") return "auth";
    }
    if (routed.action !== "retry") {
      if ((await removeLabel(pull.number, "auto-loop-retry", pull.labels)) === "auth") return "auth";
    }
    return "ok";
  };

  const claimRunning = async (issue: Tracked, pull: Pull): Promise<"auth" | "ok" | "fail"> => {
    const state = issue.state;
    if (state === null) return "fail";
    const next = scrub({
      ...state,
      status: "in_review",
      prUrl: `https://github.com/${repo}/pull/${pull.number}`,
      prNumber: pull.number,
      updatedAt: io.now(),
      lastError: null,
    });
    return persist(issue, next);
  };

  const persist = async (issue: Tracked, next: LoopState): Promise<"auth" | "ok" | "fail"> => {
    const plan = planBodyWrite(issue.body, next);
    if (!plan.ok) {
      const noted = await commentOn(issue.number, plan.reason);
      return noted === "auth" ? "auth" : "fail";
    }
    const body = redact(plan.body);
    const written = await github("PATCH", `/repos/${repo}/issues/${issue.number}`, { body });
    if (written.kind === "auth") return "auth";
    if (written.kind !== "ok") return "fail";
    issue.body = body;
    issue.state = next;
    return "ok";
  };

  const scrub = (state: LoopState): LoopState => {
    const clean = (text: string): string => shield(text);
    const pending = state.pendingFollowup;
    return {
      ...state,
      lastError: state.lastError === null ? null : clean(state.lastError),
      pendingFollowup: pending == null ? pending : { sha: pending.sha, text: clean(pending.text) },
    };
  };

  const trackedList = await listAll(`/repos/${repo}/issues?state=open&labels=${encodeURIComponent("auto-loop")}`);
  if (!trackedList.ok) {
    if (trackedList.auth) return halt("GitHub 令牌失效或权限不足,本次不裁决");
    return halt(trackedList.truncated ? "跟踪 Issue 超过 10 页,本次不裁决" : "读取跟踪 Issue 失败,本次不裁决");
  }
  const issues: Tracked[] = [];
  for (const item of trackedList.items) {
    const issue = readTracked(item);
    if (issue) issues.push(issue);
  }

  const targets = await selectPulls();
  if (targets === "auth") return halt("GitHub 令牌失效或权限不足,本次不裁决");
  if (targets === "fail") return halt("读取 PR 失败,本次不裁决");

  const pendingTimers: { pullNumber: number; minutes: number }[] = [];
  const retryNotes: { pullNumber: number; body: string }[] = [];
  const rememberTimer = (pullNumber: number, minutes: number): void => {
    const found = pendingTimers.find((item) => item.pullNumber === pullNumber);
    if (found === undefined) pendingTimers.push({ pullNumber, minutes });
    else if (minutes < found.minutes) found.minutes = minutes;
  };
  const queueRetryNote = (pullNumber: number, body: string): void => {
    retryNotes.push({ pullNumber, body });
  };
  const dispatchPendingTimers = async (): Promise<void> => {
    let failed = false;
    if (pendingTimers.length > 0) {
      let minutes = pendingTimers[0]?.minutes ?? 0;
      for (const item of pendingTimers) {
        if (item.minutes < minutes) minutes = item.minutes;
      }
      const posted = await github("POST", `/repos/${repo}/actions/workflows/auto-loop-retry-timer.yml/dispatches`, {
        ref: "main",
        inputs: { delay_minutes: String(minutes) },
      });
      failed = posted.kind !== "ok";
      if (failed) warn("触发自动重试计时失败");
    }
    const suffix = failed ? `\n${manualRetryLine()}` : "";
    const covered = new Set<number>();
    for (const note of retryNotes) {
      covered.add(note.pullNumber);
      if ((await commentOn(note.pullNumber, `${note.body}${suffix}`)) === "auth") return;
    }
    if (!failed) return;
    for (const item of pendingTimers) {
      if (covered.has(item.pullNumber)) continue;
      const body = `已安排 ${item.minutes} 分钟后自动重试。\n${manualRetryLine()}`;
      if ((await commentOn(item.pullNumber, body)) === "auth") return;
    }
  };

  for (const pull of targets) {
    if (!pull.open || !pull.sameRepo) continue;
    const specPath = specPathFromPullBody(pull.body);
    const issue = specPath === null ? null : matchTracked(issues, specPath, pull);
    if (specPath === null || issue?.state == null) continue;
    if (issue.state.status === "running") {
      const claimed = await claimRunning(issue, pull);
      if (claimed === "auth") return halt("GitHub 令牌失效或权限不足,本次不裁决");
      if (claimed !== "ok") continue;
    }
    const outcome = await handlePull(pull, issue, specPath);
    if (outcome === "auth") return halt("GitHub 令牌失效或权限不足,本次不裁决");
  }
  await dispatchPendingTimers();
  return { exitCode: 0 };

  async function handlePull(pull: Pull, issue: Tracked, specPath: string): Promise<"auth" | "ok"> {
    const state = issue.state;
    if (state === null) return "ok";
    const command = io.event.type === "issue_comment" ? ownerCommand(io.event.body, io.event.authorAssociation) : null;
    if (io.event.type === "issue_comment" && command === null) return "ok";
    const recheck = command?.kind === "recheck";
    if (command?.kind === "continue") return continueOwner(pull, issue, specPath, command.note);
    if (recheck && (await commentOn(pull.number, "已收到 /重审,开始重新裁决。")) === "auth") return "auth";

    const notes = await loadNotes(pull.number);
    if (notes === "auth") return "auth";
    if (notes === "fail") return quietRetry(pull, "读取评论失败,已标记重试");

    const pending = state.pendingFollowup ?? null;
    if (!recheck && pending?.sha === pull.sha && io.event.type !== "issue_comment") {
      return resend(pull, issue, specPath, pending.text);
    }
    const latest = latestVerdictStatus(notes, pull.sha);
    if (!recheck && latest !== null && latest !== "retry") return "ok";
    if (!recheck && latest === null && state.lastVerdictSha === pull.sha && pending === null) return "ok";

    const kimi = kimiForSha(notes, pull.sha);
    if (kimi !== null && kimi.status === "ok") {
      return judge(pull, issue, specPath, notes, kimiFact(kimi, false));
    }
    if (kimi === null || kimi.status === "failed") {
      const check = await loadCheck(pull.sha);
      if (check === "auth") return "auth";
      if (check === "fail" || check === null || check.status !== "completed") return "ok";
      const runs = await loadKimiRuns(pull.sha);
      if (runs === "auth") return "auth";
      if (runs === "fail") return quietRetry(pull, "读取 Kimi Review 运行失败,已标记重试");
      const plan = planKimiFailure({
        event: io.event.type === "schedule" ? "schedule" : "other",
        retries: readAdjudicateState(state).kimiRetries[pull.sha] ?? 0,
        retryLabel: pull.labels.has("auto-loop-retry"),
        comment: kimi === null ? "absent" : "failed",
        latestRun: runs,
      });
      if (plan.kind === "wait") return "ok";
      if (plan.kind === "mark_retry") return markRetry(pull);
      if (plan.kind === "rerun_missing") {
        warn(`找不到 ${pull.sha} 的 Kimi Review 运行,不增加重跑计数`);
        return markRetry(pull);
      }
      if (plan.kind === "rerun") return rerunKimi(pull, issue, plan.runId);
      return judge(pull, issue, specPath, notes, kimiFact(kimi, true));
    }
    return judge(pull, issue, specPath, notes, kimiFact(kimi, false));
  }

  async function judge(
    pull: Pull,
    issue: Tracked,
    specPath: string,
    notes: Note[],
    kimi: KimiFact,
  ): Promise<"auth" | "ok"> {
    const state = issue.state;
    if (state === null) return "ok";
    const review = await loadReview(pull, specPath, kimi);
    if (review === "auth") return "auth";
    if (review === "quiet") return "ok";
    if (review === "retry") return quietRetry(pull, "读取 diff 或文件列表失败,已标记重试");

    const specText = io.readRepoFile(specPath);
    if (specText === null) {
      return finish(pull, issue, needsHumanRoute("main 上找不到这份 spec,需要人看"), review.facts, [], state.round);
    }
    if (oauth === "") return quietRetry(pull, "缺少 CLAUDE_CODE_OAUTH_TOKEN,本次不调用 Claude");
    const schema = io.readRepoFile(".github/auto-loop/decision.schema.json");
    const promptFile = io.readRepoFile(".github/auto-loop/claude-prompt.md");
    if (schema === null || schema.trim() === "" || promptFile === null) {
      return quietRetry(pull, "main 上缺少 Claude 提示词或 schema,本次不调用 Claude");
    }

    const checkedOut = await checkoutPull({
      runProcess: io.runProcess,
      pathValue: io.env.PATH ?? "",
      repoUrl,
      sha: pull.sha,
      checkoutDir: join(io.runnerTemp, "pr"),
      templateDir: join(io.runnerTemp, "git-template"),
    });
    if (!checkedOut.ok) return quietRetry(pull, checkedOut.reason);

    mkdirSync(io.runnerTemp, { recursive: true });
    const home = mkdtempSync(join(io.runnerTemp, "claude-home-"));
    const agents = io.readRepoFile("AGENTS.md") ?? "(main 上没有读到 AGENTS.md)";
    const stdin = buildClaudeMaterials({
      agents,
      specPath,
      spec: specText,
      prBody: pull.body,
      diff: review.diff,
      kimi: review.kimiBody,
      gates: gateProse(review.facts),
      prior: priorSummary(notes),
    });
    let ran: ProcessResult;
    try {
      ran = await io.runProcess({
        command: io.env.CLAUDE_BIN?.trim() || "claude",
        args: claudeArgs(schema, join(io.repoRoot, ".github/auto-loop/claude-prompt.md")),
        cwd: join(io.runnerTemp, "pr"),
        env: claudeChildEnv(io.env.PATH ?? "", home, oauth),
        stdin,
        timeoutMs: CLAUDE_TIMEOUT_MS,
      });
    } catch (error: unknown) {
      warn(error instanceof Error ? error.message : "调用 Claude 失败");
      return quietRetry(pull, "调用 Claude 失败,已标记重试");
    }
    if (ran.stderr !== "") warn(ran.stderr);
    const leaked = oauth !== "" && (ran.stdout.includes(oauth) || ran.stderr.includes(oauth));
    if (leaked) warn("Claude 输出含令牌,已按无法解析处理");
    const classified = leaked ? { kind: "invalid" as const } : classifyClaudeRun(ran, oauth);
    const specInfo = parseSpec(specPath, specText);
    const judgedRound = state.round;
    const routeInput = {
      gates: gateSnapshot(review.facts),
      claude: classified,
      risk: specInfo.risk,
      autoMergeEnabled: autoMergeEnabled(io.env.AUTO_MERGE_ENABLED),
      round: judgedRound,
      cursorQuota: false,
      mergeFailure: null,
    };
    let routed = clearLabelsOnRetry(routeVerdict(routeInput));
    let merged = false;
    if (routed.action === "auto_merge") {
      const attempt = await attemptMerge(pull);
      if (attempt === "auth") return "auth";
      if (attempt.merged) merged = true;
      else if (attempt.calculating) routed = stillCalculating();
      else {
        routed = clearLabelsOnRetry(
          routeVerdict({
            ...routeInput,
            mergeFailure: attempt.status === null ? null : { statusCode: attempt.status },
            mergeHold: attempt.hold,
            reloadStatus: attempt.reload,
          }),
        );
      }
    }
    const ac = classified.kind === "decision" ? classified.decision.acResults : [];
    const developerPrompt = classified.kind === "decision" ? classified.decision.developerPrompt : null;
    if (routed.action === "followup") {
      const text = shield(buildFollowupPrompt({ specPath, developerPrompt, ownerNote: null, facts: review.facts }));
      if (failedGateLines(review.facts).length === 0 && (developerPrompt === null || developerPrompt.trim() === "")) {
        routed = needsHumanRoute("没有可发送的修改意见");
      } else {
        const sent = await deliver(text, state);
        if (sent.kind === "retry") {
          return finish(pull, issue, retryRoute(sent.reason), review.facts, ac, judgedRound, {
            pendingFollowup: { sha: pull.sha, text },
          });
        }
        if (sent.kind === "human") return finish(pull, issue, needsHumanRoute(sent.reason), review.facts, ac, judgedRound);
        return finish(pull, issue, routed, review.facts, ac, judgedRound, { round: routed.nextRound ?? judgedRound });
      }
    }
    return finish(pull, issue, routed, review.facts, ac, judgedRound, { merged });
  }

  async function continueOwner(pull: Pull, issue: Tracked, specPath: string, note: string): Promise<"auth" | "ok"> {
    const state = issue.state;
    if (state === null) return "ok";
    if (state.status !== "needs_human") {
      const noted = await commentOn(pull.number, "已收到 /继续。当前不是需要你决定,未发给 Cursor。");
      return noted === "auth" ? "auth" : "ok";
    }
    if (note === "") {
      const noted = await commentOn(pull.number, "已收到 /继续,但没有说明,未发给 Cursor。");
      return noted === "auth" ? "auth" : "ok";
    }
    const planned = planContinueRound(state.round);
    if (!planned.ok) {
      const noted = await commentOn(pull.number, `已收到 /继续,${planned.reason}`);
      return noted === "auth" ? "auth" : "ok";
    }
    const review = await loadReview(pull, specPath, PASSING_FACTS.kimi);
    if (review === "auth") return "auth";
    const facts = review === "quiet" || review === "retry" ? PASSING_FACTS : review.facts;
    const text = shield(buildFollowupPrompt({ specPath, developerPrompt: null, ownerNote: note, facts }));
    const sent = await deliver(text, state);
    if (sent.kind === "retry") {
      const plan = planCountedRetry(readRetryCount(state), sent.reason);
      if (plan.kind === "human") {
        return finish(pull, issue, needsHumanRoute(plan.reason), facts, [], state.round, {
          pendingFollowup: { sha: pull.sha, text },
        });
      }
      const saved = scrub({
        ...withRetryCount(state, plan.retryCount),
        pendingFollowup: { sha: pull.sha, text },
        lastError: sent.reason,
        updatedAt: io.now(),
      });
      if ((await persist(issue, saved)) === "auth") return "auth";
      if ((await addLabel(pull.number, "auto-loop-retry", pull.labels)) === "auth") return "auth";
      rememberTimer(pull.number, plan.minutes);
      const announced = await announceCursorRetry(pull, state.spec, sent.reason);
      if (announced === "auth") return "auth";
      queueRetryNote(
        pull.number,
        announced
          ? `已收到 /继续。修改意见仍未发出。\n${plan.note}`
          : `已收到 /继续。${shield(sent.reason)}\n${plan.note}\n${cursorFallbackMark(pull.sha)}`,
      );
      return "ok";
    }
    if (sent.kind === "human") {
      const noted = await commentOn(pull.number, `已收到 /继续,但没有发出:${shield(sent.reason)}`);
      if (noted === "auth") return "auth";
      return markHuman(pull, issue, sent.reason);
    }
    return applyContinue(pull, issue, planned.round);
  }

  async function applyContinue(pull: Pull, issue: Tracked, round: number): Promise<"auth" | "ok"> {
    const state = issue.state;
    if (state === null) return "ok";
    const next = scrub({
      ...withRetryCount(state, null),
      status: "in_review",
      round,
      pendingFollowup: null,
      lastNotified: null,
      lastError: null,
      updatedAt: io.now(),
    });
    if ((await persist(issue, next)) === "auth") return "auth";
    if ((await removeLabel(issue.number, "needs-human", issue.labels)) === "auth") return "auth";
    if ((await removeLabel(pull.number, "needs-human", pull.labels)) === "auth") return "auth";
    if ((await removeLabel(pull.number, "auto-loop-retry", pull.labels)) === "auth") return "auth";
    const noted = await commentOn(pull.number, "已收到 /继续,已交给同一个 Cursor 任务。");
    return noted === "auth" ? "auth" : "ok";
  }

  async function resend(pull: Pull, issue: Tracked, specPath: string, text: string): Promise<"auth" | "ok"> {
    const state = issue.state;
    if (state === null) return "ok";
    const sent = await deliver(text, state);
    if (sent.kind === "retry") {
      const plan = planCountedRetry(readRetryCount(state), sent.reason);
      if (plan.kind === "human") {
        return finish(pull, issue, needsHumanRoute(plan.reason), PASSING_FACTS, [], state.round, {
          pendingFollowup: { sha: pull.sha, text },
        });
      }
      const saved = scrub({
        ...withRetryCount(state, plan.retryCount),
        pendingFollowup: { sha: pull.sha, text },
        lastError: sent.reason,
        updatedAt: io.now(),
      });
      if ((await persist(issue, saved)) === "auth") return "auth";
      if ((await addLabel(pull.number, "auto-loop-retry", pull.labels)) === "auth") return "auth";
      rememberTimer(pull.number, plan.minutes);
      const announced = await announceCursorRetry(pull, state.spec, sent.reason, true);
      if (announced === "auth") return "auth";
      queueRetryNote(pull.number, plan.note);
      return "ok";
    }
    if (sent.kind === "human") return markHuman(pull, issue, sent.reason);
    if (state.status === "needs_human") {
      const planned = planContinueRound(state.round);
      if (!planned.ok) return markHuman(pull, issue, planned.reason);
      return applyContinue(pull, issue, planned.round);
    }
    const review = await loadReview(pull, specPath, PASSING_FACTS.kimi);
    if (review === "auth") return "auth";
    const facts = review === "quiet" || review === "retry" ? PASSING_FACTS : review.facts;
    const routed: RouteResult = {
      action: "followup",
      issueStatus: "in_review",
      addLabels: ["auto-fixing"],
      removeLabels: ["ready-to-merge", "auto-fixing", "needs-human"],
      reason: "已重发上一轮修改意见",
      nextRound: state.round + 1,
      r2ReviewNote: false,
    };
    return finish(pull, issue, routed, facts, [], state.round, { round: state.round + 1 });
  }

  async function postFollowup(
    agentId: string,
    text: string,
  ): Promise<
    | { kind: "ok" }
    | { kind: "auth" }
    | { kind: "quota" }
    | { kind: "busy" }
    | { kind: "transient" }
    | { kind: "fatal"; httpStatus: number }
  > {
    const result = await send(
      io.fetch,
      `https://api.cursor.com/v1/agents/${encodeURIComponent(agentId)}/runs`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Basic ${Buffer.from(`${cursorKey}:`).toString("base64")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prompt: { text } }),
        parseJson: true,
      },
    );
    if (!result.network && result.status >= 200 && result.status < 300) return { kind: "ok" };
    const failure = cursorFailure(result.network ? 0 : result.status, result.body);
    if (failure.error === "auth") return { kind: "auth" };
    if (failure.error === "quota") return { kind: "quota" };
    if (failure.error === "busy") return { kind: "busy" };
    if (failure.error === "transient") return { kind: "transient" };
    return { kind: "fatal", httpStatus: failure.httpStatus };
  }

  /** 查询失败(网络或非 2xx)或状态仍在创建/运行中时返回 false。空闲返回 true。 */
  async function followupRunIdle(agentId: string, runId: string): Promise<boolean> {
    const result = await send(
      io.fetch,
      `https://api.cursor.com/v1/agents/${encodeURIComponent(agentId)}/runs/${encodeURIComponent(runId)}`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Basic ${Buffer.from(`${cursorKey}:`).toString("base64")}`,
        },
        parseJson: true,
      },
    );
    if (result.network || result.status < 200 || result.status >= 300) return false;
    if (!isRecord(result.body) || typeof result.body.status !== "string" || result.body.status === "") return false;
    return !ACTIVE_RUN_STATUSES.has(result.body.status);
  }

  /** 计入 10 分钟总预算。放不下完整这一次等待时不睡,返回 false。 */
  async function sleepWithinBudget(ms: number, budget: { spentMs: number }): Promise<boolean> {
    if (budget.spentMs + ms > FOLLOWUP_WAIT_BUDGET_MS) return false;
    await sleep(ms);
    budget.spentMs += ms;
    return true;
  }

  /**
   * 正忙之后的等待。有 runId 时每 60 秒查一次,空闲才返回 true 让调用方重发;
   * 没有 runId 时只等 60 秒就返回 true,由调用方直接重试 POST。预算用尽返回 false。
   */
  async function waitForFollowup(
    agentId: string,
    runId: string | null,
    budget: { spentMs: number; busyWaits: number },
  ): Promise<boolean> {
    while (budget.busyWaits < BUSY_POLL_LIMIT) {
      if (!(await sleepWithinBudget(BUSY_WAIT_MS, budget))) return false;
      budget.busyWaits += 1;
      if (runId === null || runId === "") return true;
      if (await followupRunIdle(agentId, runId)) return true;
    }
    return false;
  }

  async function deliver(text: string, state: LoopState): Promise<{ kind: "ok" } | { kind: "retry"; reason: string } | { kind: "human"; reason: string }> {
    if (state.agentId === null || state.agentId === "") {
      return { kind: "human", reason: "跟踪状态没有 Cursor 任务编号,无法回传修改意见" };
    }
    if (cursorKey === "") return { kind: "human", reason: "缺少 CURSOR_API_KEY,无法回传修改意见" };
    const agentId = state.agentId;
    const budget = { spentMs: 0, busyWaits: 0, transientTries: 0 };
    for (;;) {
      const posted = await postFollowup(agentId, text);
      if (posted.kind === "ok") return { kind: "ok" };
      if (posted.kind === "auth") return { kind: "human", reason: "Cursor 密钥失效或方案不支持" };
      if (posted.kind === "quota") return { kind: "retry", reason: CURSOR_QUOTA_REASON };
      if (posted.kind === "fatal") return { kind: "human", reason: `回传修改意见失败,HTTP ${posted.httpStatus}` };
      if (posted.kind === "transient") {
        const waitMs = TRANSIENT_WAIT_MS[budget.transientTries];
        if (waitMs === undefined) return { kind: "retry", reason: CURSOR_TRANSIENT_REASON };
        if (!(await sleepWithinBudget(waitMs, budget))) return { kind: "retry", reason: CURSOR_TRANSIENT_REASON };
        budget.transientTries += 1;
        continue;
      }
      const ready = await waitForFollowup(agentId, state.runId, budget);
      if (!ready) return { kind: "retry", reason: CURSOR_BUSY_REASON };
    }
  }

  /**
   * 同一个 sha 的兜底只发一次企业微信,不因失败原因换成另一种而再发。已经宣布过时返回 true。
   * postComment 为 true 时,若还没宣布过,再补一条只含提示的 PR 评论。
   * 企业微信未配置或发送失败都不打断裁决。
   */
  async function announceCursorRetry(pull: Pull, spec: string, reason: string, postComment = false): Promise<boolean | "auth"> {
    if (!isCursorRetryReason(reason)) return true;
    const notes = await loadNotes(pull.number);
    if (notes === "auth") return "auth";
    const mark = cursorFallbackMark(pull.sha);
    if (notes !== "fail" && notes.some((note) => note.body.includes(mark))) return true;
    const told = await deliverWecom({
      fetch: io.fetch,
      webhook,
      last: null,
      event: "needs_human",
      sha: pull.sha,
      content: wecomContent({
        event: "needs_human",
        spec,
        prTitle: pull.title,
        link: `https://github.com/${repo}/pull/${pull.number}`,
        linkKind: "pr",
        reason,
      }),
    });
    if (told.kind === "warn") warn(told.detail);
    if (!postComment) return false;
    const noted = await commentOn(pull.number, `${shield(reason)}\n${mark}`);
    if (noted === "auth") return "auth";
    return false;
  }

  async function finish(
    pull: Pull,
    issue: Tracked,
    routed: RouteResult,
    facts: GateFacts,
    ac: readonly AcResult[],
    judgedRound: number,
    patch: { round?: number; pendingFollowup?: { sha: string; text: string } | null; merged?: boolean } = {},
  ): Promise<"auth" | "ok"> {
    const state = issue.state;
    if (state === null) {
      if (routed.action === "retry") rememberTimer(pull.number, BLIND_RETRY_MINUTES);
      return "ok";
    }
    let decision = routed;
    let scheduleNote: string | null = null;
    let retryCount: number | null = null;
    if (routed.action === "retry") {
      const plan = planCountedRetry(readRetryCount(state), routed.reason);
      if (plan.kind === "human") decision = needsHumanRoute(plan.reason);
      else {
        scheduleNote = plan.note;
        retryCount = plan.retryCount;
        rememberTimer(pull.number, plan.minutes);
      }
    }
    const carried =
      state.pendingFollowup != null && state.pendingFollowup.sha !== pull.sha ? state.pendingFollowup : null;
    const pending = patch.pendingFollowup === undefined ? carried : patch.pendingFollowup;
    const next = scrub({
      ...withRetryCount(state, retryCount),
      status: decision.issueStatus ?? state.status,
      round: patch.round ?? state.round,
      pendingFollowup: pending,
      lastVerdictSha: decision.action === "retry" ? null : pull.sha,
      lastError: decision.action === "needs_human" || decision.action === "retry" ? decision.reason : null,
      updatedAt: io.now(),
    });
    if ((await persist(issue, next)) === "auth") return "auth";
    if ((await applyPrLabels(pull, decision)) === "auth") return "auth";
    if (decision.action === "needs_human") {
      if ((await addLabel(issue.number, "needs-human", issue.labels)) === "auth") return "auth";
      const human = await commentOn(
        issue.number,
        `${needsHumanComment(owner, shield(decision.reason))}\n可用指令:在对应 PR 上评论 /继续 <说明> 或 /重审`,
      );
      if (human === "auth") return "auth";
    } else if (decision.action !== "retry") {
      if ((await removeLabel(issue.number, "needs-human", issue.labels)) === "auth") return "auth";
    }
    let fallbackMark = "";
    if (decision.action === "retry" && isCursorRetryReason(decision.reason)) {
      const announced = await announceCursorRetry(pull, next.spec, decision.reason, false);
      if (announced === "auth") return "auth";
      if (announced === true) return "ok";
      fallbackMark = `\n${cursorFallbackMark(pull.sha)}`;
    }
    const reason = shield(decision.reason);
    const unavailable = facts.kimi.kind === "unavailable" && !reason.includes("Kimi 审查不可用");
    const body = buildVerdictComment({
      sha: pull.sha,
      round: judgedRound,
      status: decision.action,
      reason,
      facts,
      acResults: ac.map((item) => ({ id: shield(item.id), verdict: item.verdict, evidence: shield(item.evidence) })),
      nextStep: shield(nextStepText(decision.action, owner, scheduleNote)),
      kimiUnavailableNote: unavailable,
    });
    const verdict = `${body}${fallbackMark}`;
    if (decision.action === "retry") queueRetryNote(pull.number, verdict);
    else if ((await commentOn(pull.number, verdict)) === "auth") return "auth";
    if (patch.merged === true) {
      const dispatched = await github("POST", `/repos/${repo}/actions/workflows/auto-loop-dispatch.yml/dispatches`, {
        ref: "main",
      });
      if (dispatched.kind === "auth") return "auth";
      if (dispatched.kind !== "ok") {
        const status = dispatched.kind === "missing" ? 404 : dispatched.status;
        warn(`已自动合并,但触发 auto-loop-dispatch 失败,状态码 ${status}`);
      }
    }
    const event = verdictEvent(decision.action, patch.merged === true);
    if (event !== null) {
      const told = await deliverWecom({
        fetch: io.fetch,
        webhook,
        last: next.lastNotified,
        event,
        sha: pull.sha,
        content: wecomContent({
          event,
          spec: next.spec,
          prTitle: pull.title,
          link: `https://github.com/${repo}/pull/${pull.number}`,
          linkKind: "pr",
          reason: notificationReason(decision.action, reason),
        }),
      });
      if (told.kind === "warn") warn(told.detail);
      if (told.kind === "sent") {
        const saved = scrub({ ...next, lastNotified: told.last, updatedAt: io.now() });
        if ((await persist(issue, saved)) === "auth") return "auth";
      }
    }
    return "ok";
  }

  async function attemptMerge(pull: Pull): Promise<"auth" | { merged: true } | MergeRefusal> {
    for (let read = 1; read <= MERGEABLE_READ_LIMIT; read += 1) {
      const loaded = await github("GET", `/repos/${repo}/pulls/${pull.number}`);
      if (loaded.kind === "auth") return "auth";
      if (loaded.kind !== "ok") {
        const status = loaded.kind === "missing" ? 404 : loaded.status;
        return refuse(null, null, status);
      }
      const fresh = readPull(loaded.body, repo);
      if (fresh === null) return refuse(null, null, loaded.status);
      if (!fresh.open) return refuse("closed", null, null);
      if (fresh.sha !== pull.sha) return refuse("head_sha", null, null);
      if (fresh.mergeable === true) return putMerge(pull);
      if (fresh.mergeable === false) return refuse("not_mergeable", null, null);
      if (read === MERGEABLE_READ_LIMIT) return { ...refuse(null, null, null), calculating: true };
      await sleep(MERGEABLE_WAIT_MS);
    }
    return { ...refuse(null, null, null), calculating: true };
  }

  async function putMerge(pull: Pull): Promise<"auth" | { merged: true } | MergeRefusal> {
    const merged = await github("PUT", `/repos/${repo}/pulls/${pull.number}/merge`, {
      merge_method: "squash",
      sha: pull.sha,
    });
    if (merged.kind === "auth") return "auth";
    if (merged.kind !== "ok") {
      const status = merged.kind === "missing" ? 404 : merged.status;
      return refuse(null, status, null);
    }
    if (isRecord(merged.body) && merged.body.merged === false) return refuse(null, merged.status, null);
    return { merged: true };
  }

  async function markHuman(pull: Pull, issue: Tracked, reason: string): Promise<"auth" | "ok"> {
    const facts = PASSING_FACTS;
    return finish(pull, issue, needsHumanRoute(reason), facts, [], issue.state?.round ?? 0);
  }

  async function markRetry(pull: Pull): Promise<"auth" | "ok"> {
    rememberTimer(pull.number, BLIND_RETRY_MINUTES);
    const added = await addLabel(pull.number, "auto-loop-retry", pull.labels);
    return added === "auth" ? "auth" : "ok";
  }

  async function quietRetry(pull: Pull, message: string): Promise<"auth" | "ok"> {
    warn(message);
    return markRetry(pull);
  }

  async function rerunKimi(pull: Pull, issue: Tracked, runId: number): Promise<"auth" | "ok"> {
    const state = issue.state;
    if (state === null) return "ok";
    const posted = await github("POST", `/repos/${repo}/actions/runs/${runId}/rerun`);
    if (posted.kind === "auth") return "auth";
    if (posted.kind !== "ok") {
      warn("重跑 Kimi 审查失败,不增加计数");
      return markRetry(pull);
    }
    const retries = { ...readAdjudicateState(state).kimiRetries, [pull.sha]: (readAdjudicateState(state).kimiRetries[pull.sha] ?? 0) + 1 };
    const next = scrub({ ...state, kimiRetries: retries, updatedAt: io.now() });
    if ((await persist(issue, next)) === "auth") return "auth";
    return markRetry(pull);
  }

  async function loadReview(
    pull: Pull,
    specPath: string,
    kimi: KimiFact,
  ): Promise<{ facts: GateFacts; diff: string; kimiBody: string } | "auth" | "quiet" | "retry"> {
    const check = await loadCheck(pull.sha);
    if (check === "auth") return "auth";
    if (check === "fail") return "retry";
    if (check === null || check.status !== "completed") return "quiet";
    const specText = io.readRepoFile(specPath) ?? "";
    const files = await loadFiles(pull.number);
    if (files === "auth") return "auth";
    if (files === "fail") return "retry";
    const diff = await loadDiff(pull.number);
    if (diff === "auth") return "auth";
    if (diff === "fail") return "retry";
    const paths: string[] = [];
    const stats: FileDiffStat[] = [];
    for (const file of files) {
      paths.push(file.path);
      if (file.previous !== null) paths.push(file.previous);
      stats.push({ path: file.path, additions: file.additions, deletions: file.deletions });
    }
    const notes = await loadNotes(pull.number);
    const kimiBody = notes === "auth" || notes === "fail" ? "" : (kimiForSha(notes, pull.sha)?.body ?? "");
    if (notes === "auth") return "auth";
    return {
      facts: {
        ciConclusion: check.conclusion === "" ? "failure" : check.conclusion,
        scope: scopeGate(paths, specText),
        size: sizeGate(stats),
        kimi,
      },
      diff,
      kimiBody,
    };
  }

  async function loadNotes(number: number): Promise<Note[] | "auth" | "fail"> {
    const listed = await listAll(`/repos/${repo}/issues/${number}/comments`);
    if (!listed.ok) return listed.auth ? "auth" : "fail";
    const notes: Note[] = [];
    for (const item of listed.items) {
      const note = readNote(item);
      if (note) notes.push(note);
    }
    return notes;
  }

  async function loadCheck(sha: string): Promise<{ status: string; conclusion: string } | null | "auth" | "fail"> {
    const items: unknown[] = [];
    for (let page = 1; page <= 10; page += 1) {
      const listed = await github("GET", `/repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`);
      if (listed.kind === "auth") return "auth";
      if (listed.kind !== "ok" || !isRecord(listed.body) || !Array.isArray(listed.body.check_runs)) return "fail";
      items.push(...listed.body.check_runs);
      if (listed.body.check_runs.length < 100) break;
      if (page === 10) return "fail";
    }
    let best: { started: string; status: string; conclusion: string } | null = null;
    for (const item of items) {
      if (!isRecord(item) || item.name !== "check" || typeof item.status !== "string") continue;
      const started = typeof item.started_at === "string" ? item.started_at : "";
      const conclusion = typeof item.conclusion === "string" ? item.conclusion : "";
      if (best === null || started > best.started) best = { started, status: item.status, conclusion };
    }
    return best === null ? null : { status: best.status, conclusion: best.conclusion };
  }

  async function loadKimiRuns(sha: string): Promise<{ id: number; completed: boolean } | null | "auth" | "fail"> {
    const listed = await github("GET", `/repos/${repo}/actions/workflows/kimi-review.yml/runs?head_sha=${sha}&per_page=100`);
    if (listed.kind === "auth") return "auth";
    if (listed.kind !== "ok" || !isRecord(listed.body) || !Array.isArray(listed.body.workflow_runs)) return "fail";
    const runs: { id: number; created: string; status: string }[] = [];
    for (const item of listed.body.workflow_runs) {
      if (!isRecord(item) || typeof item.id !== "number" || typeof item.status !== "string") continue;
      if (item.head_sha !== sha) continue;
      runs.push({ id: item.id, created: typeof item.created_at === "string" ? item.created_at : "", status: item.status });
    }
    runs.sort((left, right) => (left.created < right.created ? 1 : left.created > right.created ? -1 : right.id - left.id));
    const latest = runs[0];
    if (latest === undefined) return null;
    return { id: latest.id, completed: latest.status === "completed" };
  }

  async function loadFiles(number: number): Promise<FileStat[] | "auth" | "fail"> {
    const listed = await listAll(`/repos/${repo}/pulls/${number}/files`);
    if (!listed.ok) return listed.auth ? "auth" : "fail";
    const files: FileStat[] = [];
    for (const item of listed.items) {
      const file = readFileStat(item);
      if (file === null) return "fail";
      files.push(file);
    }
    return files;
  }

  async function loadDiff(number: number): Promise<string | "auth" | "fail"> {
    const listed = await github("GET", `/repos/${repo}/pulls/${number}`, undefined, "application/vnd.github.diff");
    if (listed.kind === "auth") return "auth";
    if (listed.kind !== "ok" || typeof listed.body !== "string") return "fail";
    return listed.body;
  }

  async function selectPulls(): Promise<Pull[] | "auth" | "fail"> {
    if (io.event.type === "issue_comment") {
      const loaded = await github("GET", `/repos/${repo}/pulls/${io.event.prNumber}`);
      if (loaded.kind === "auth") return "auth";
      if (loaded.kind !== "ok") return "fail";
      const pull = readPull(loaded.body, repo);
      return pull === null ? [] : [pull];
    }
    if (io.event.type === "workflow_run") {
      const listed = await github("GET", `/repos/${repo}/commits/${io.event.headSha}/pulls`);
      if (listed.kind === "auth") return "auth";
      if (listed.kind !== "ok" || !Array.isArray(listed.body)) return "fail";
      const pulls: Pull[] = [];
      for (const item of listed.body) {
        const pull = readPull(item, repo);
        if (pull?.open && pull.sha === io.event.headSha) pulls.push(pull);
      }
      return pulls;
    }
    const listed = await listAll(`/repos/${repo}/issues?state=open&labels=${encodeURIComponent("auto-loop-retry")}`);
    if (!listed.ok) return listed.auth ? "auth" : "fail";
    const pulls: Pull[] = [];
    for (const item of listed.items) {
      if (!isRecord(item) || item.pull_request == null || typeof item.number !== "number") continue;
      const loaded = await github("GET", `/repos/${repo}/pulls/${item.number}`);
      if (loaded.kind === "auth") return "auth";
      if (loaded.kind !== "ok") return "fail";
      const pull = readPull(loaded.body, repo);
      if (pull?.open) pulls.push(pull);
    }
    return pulls;
  }
}

type MergeRefusal = {
  merged: false;
  hold: MergeHold | null;
  status: number | null;
  reload: number | null;
  calculating: boolean;
};

function refuse(hold: MergeHold | null, status: number | null, reload: number | null): MergeRefusal {
  return { merged: false, hold, status, reload, calculating: false };
}

function stillCalculating(): RouteResult {
  return {
    action: "ready_to_merge",
    issueStatus: "in_review",
    addLabels: ["ready-to-merge"],
    removeLabels: ["ready-to-merge", "auto-fixing", "needs-human"],
    reason: "可以合并。没有自动合并:GitHub 仍在计算是否可合并",
    nextRound: null,
    r2ReviewNote: false,
  };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function verdictEvent(action: RouteResult["action"], merged: boolean): NotifyEvent | null {
  if (action === "needs_human") return "needs_human";
  if (action === "ready_to_merge") return "ready_to_merge";
  if (action === "auto_merge" && merged) return "auto_merged";
  return null;
}

function clearLabelsOnRetry(result: RouteResult): RouteResult {
  if (result.action !== "retry") return result;
  return { ...result, removeLabels: ["ready-to-merge", "auto-fixing", "needs-human"] };
}

function needsHumanRoute(reason: string): RouteResult {
  return {
    action: "needs_human",
    issueStatus: "needs_human",
    addLabels: ["needs-human"],
    removeLabels: ["ready-to-merge", "auto-fixing", "needs-human"],
    reason,
    nextRound: null,
    r2ReviewNote: false,
  };
}

function retryRoute(reason: string): RouteResult {
  return {
    action: "retry",
    issueStatus: null,
    addLabels: ["auto-loop-retry"],
    removeLabels: ["ready-to-merge", "auto-fixing", "needs-human"],
    reason,
    nextRound: null,
    r2ReviewNote: false,
  };
}

function kimiFact(parsed: KimiParsed | null, unavailable: boolean): KimiFact {
  if (unavailable) {
    return { kind: "unavailable", status: parsed?.status ?? "failed", blockers: parsed?.blockers ?? "unknown" };
  }
  if (parsed !== null && parsed.status === "ok" && parsed.blockers === 0) {
    return { kind: "pass", status: "ok", blockers: 0 };
  }
  return { kind: "fail", status: parsed?.status ?? null, blockers: parsed?.blockers ?? null };
}

function latestVerdictStatus(notes: readonly Note[], sha: string): string | null {
  let status: string | null = null;
  for (const note of notes) {
    if (note.user !== BOT) continue;
    const match = VERDICT_MARK.exec(note.body);
    if (match?.[1] === sha && match[3] !== undefined) status = match[3];
  }
  return status;
}

function kimiForSha(notes: readonly Note[], sha: string): KimiParsed | null {
  let found: KimiParsed | null = null;
  for (const note of notes) {
    if (note.user !== BOT) continue;
    const match = KIMI_MARK.exec(note.body);
    if (match?.[1] !== sha || (match[2] !== "ok" && match[2] !== "failed")) continue;
    const blockers = match[3] === "unknown" ? "unknown" : Number(match[3]);
    found = {
      status: match[2],
      blockers: blockers === "unknown" || Number.isSafeInteger(blockers) ? blockers : "unknown",
      body: note.body,
    };
  }
  return found;
}

function priorSummary(notes: readonly Note[]): string {
  const lines: string[] = [];
  for (const note of notes) {
    const match = VERDICT_MARK.exec(note.body);
    if (match === null) continue;
    const conclusion = note.body.split("\n").find((line) => line.startsWith("结论:")) ?? "";
    lines.push(`sha=${match[1]} round=${match[2]} status=${match[3]} ${conclusion}`.trim());
  }
  const text = lines.length === 0 ? "无" : lines.join("\n");
  return [...text].length > 4000 ? `${[...text].slice(0, 4000).join("")}…` : text;
}

function specPathFromPullBody(body: string): string | null {
  for (const line of body.split(/\r?\n/)) {
    const match = /(?:^|\s)Spec:\s*(specs\/[A-Za-z0-9._/-]+\.md)(?!\S)/.exec(line);
    const path = match?.[1];
    if (path !== undefined && !path.split("/").includes("..")) return path;
  }
  return null;
}

function matchTracked(issues: readonly Tracked[], specPath: string, pull: Pull): Tracked | null {
  const openForSpec = issues.filter((issue) => issue.open && issue.state !== null && issue.state.spec === specPath);
  const candidates = openForSpec.filter((issue) => {
    const status = issue.state?.status;
    return status === "in_review" || status === "needs_human";
  });
  const byNumber = candidates.filter((issue) => issue.state?.prNumber === pull.number);
  if (byNumber.length === 1) return byNumber[0] ?? null;
  if (byNumber.length > 1) return null;
  if (candidates.length === 1) return candidates[0] ?? null;
  if (candidates.length > 1) return null;
  // 派活每小时才把 running 改成 in_review。CI 完成时 Issue 往往还是 running,这里接住唯一候选。
  const running = openForSpec.filter((issue) => issue.state?.status === "running");
  if (running.length !== 1 || !pull.sameRepo || !runningHeadMatches(pull.headRef)) return null;
  return running[0] ?? null;
}

/** 派活任务的 head。R1 在 cursor/ 上开 PR;R2 第二步的起点是 test-first/,head 两种都认。 */
export function runningHeadMatches(headRef: string): boolean {
  return headRef.startsWith("cursor/") || headRef.startsWith("test-first/");
}

function readTracked(value: unknown): Tracked | null {
  if (!isRecord(value) || typeof value.number !== "number" || !Number.isSafeInteger(value.number)) return null;
  if (value.pull_request !== undefined && value.pull_request !== null) return null;
  const body = typeof value.body === "string" ? value.body : "";
  const decoded = decodeState(body);
  return {
    number: value.number,
    body,
    open: value.state !== "closed",
    state: decoded.ok ? decoded.state : null,
    labels: readLabels(value.labels),
  };
}

function readPull(value: unknown, repo: string): Pull | null {
  if (!isRecord(value) || typeof value.number !== "number") return null;
  const head = isRecord(value.head) ? value.head : null;
  const sha = head !== null && typeof head.sha === "string" ? head.sha.toLowerCase() : "";
  if (!/^[0-9a-f]{40}$/.test(sha)) return null;
  const headRef = head !== null && typeof head.ref === "string" ? head.ref : "";
  const headRepo = head !== null && isRecord(head.repo) ? head.repo : null;
  const fullName = headRepo !== null && typeof headRepo.full_name === "string" ? headRepo.full_name : "";
  const sameRepo = headRepo !== null && headRepo.fork !== true && fullName === repo;
  return {
    number: value.number,
    title: typeof value.title === "string" ? value.title : "",
    body: typeof value.body === "string" ? value.body : "",
    open: value.state === "open",
    sha,
    headRef,
    sameRepo,
    mergeable: value.mergeable === null ? null : value.mergeable === true,
    labels: readLabels(value.labels),
  };
}

function readNote(value: unknown): Note | null {
  if (!isRecord(value) || typeof value.body !== "string") return null;
  const user = isRecord(value.user) && typeof value.user.login === "string" ? value.user.login : "";
  return { body: value.body, user };
}

function readFileStat(value: unknown): FileStat | null {
  if (!isRecord(value) || typeof value.filename !== "string") return null;
  if (typeof value.additions !== "number" || typeof value.deletions !== "number") return null;
  const previous = typeof value.previous_filename === "string" ? value.previous_filename : null;
  return { path: value.filename, previous, additions: value.additions, deletions: value.deletions };
}

function readLabels(value: unknown): Set<string> {
  const names = new Set<string>();
  if (!Array.isArray(value)) return names;
  for (const label of value) {
    if (typeof label === "string" && label !== "") names.add(label);
    else if (isRecord(label) && typeof label.name === "string" && label.name !== "") names.add(label.name);
  }
  return names;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function send(
  fetchImpl: typeof fetch,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; parseJson: boolean },
): Promise<{ status: number; body: unknown; network: boolean }> {
  try {
    const response = await fetchImpl(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!init.parseJson) return { status: response.status, body: text, network: false };
    let body: unknown = null;
    if (text !== "") {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        body = text;
      }
    }
    return { status: response.status, body, network: false };
  } catch {
    return { status: 0, body: null, network: true };
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined || entry === "") return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

function readRepoFile(root: string, path: string): string | null {
  if (path === "" || path.startsWith("/") || path.includes("\\") || path.split("/").includes("..")) return null;
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    return null;
  }
}

if (isDirectRun()) {
  const env = {
    CURSOR_API_KEY: process.env.CURSOR_API_KEY,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN,
    REPO: process.env.REPO,
    REPO_OWNER: process.env.REPO_OWNER,
    AUTO_MERGE_ENABLED: process.env.AUTO_MERGE_ENABLED,
    WECOM_WEBHOOK_URL: process.env.WECOM_WEBHOOK_URL,
    PATH: process.env.PATH,
    CLAUDE_BIN: process.env.CLAUDE_BIN,
    EVENT_NAME: process.env.EVENT_NAME,
    HEAD_SHA: process.env.HEAD_SHA,
    COMMENT_BODY: process.env.COMMENT_BODY,
    AUTHOR_ASSOCIATION: process.env.AUTHOR_ASSOCIATION,
    ISSUE_NUMBER: process.env.ISSUE_NUMBER,
    RUNNER_TEMP: process.env.RUNNER_TEMP,
  };
  const event = eventFromEnv(env);
  const secrets = [env.CURSOR_API_KEY ?? "", env.GITHUB_TOKEN ?? "", env.CLAUDE_CODE_OAUTH_TOKEN ?? "", env.WECOM_WEBHOOK_URL ?? ""];
  if (event === null) {
    console.warn("::warning::无法识别触发事件,本次不裁决");
  } else {
    const io: AdjudicateIO = {
      fetch: globalThis.fetch,
      runProcess: defaultRunProcess,
      env,
      now: () => new Date().toISOString(),
      readRepoFile: (path) => readRepoFile(process.cwd(), path),
      warn: (message) => {
        const escaped = message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
        console.warn(`::warning::${escaped}`);
      },
      runnerTemp: env.RUNNER_TEMP?.trim() || tmpdir(),
      repoRoot: process.cwd(),
      event,
    };
    runAdjudicate(io)
      .then((result) => {
        process.exitCode = result.exitCode;
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "裁决脚本出现未处理错误";
        console.warn(redactSecrets(message, secrets));
        process.exitCode = 1;
      });
  }
}
