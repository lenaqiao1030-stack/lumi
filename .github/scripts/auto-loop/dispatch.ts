// AUTO-01 派活 I/O。入口可由 Node 直接执行:node .github/scripts/auto-loop/dispatch.ts
// 模块求值时不访问网络。GitHub 与 Cursor 只通过注入的 fetch 调用。

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  advanceInReview,
  advanceNeedsHuman,
  advanceRunning,
  applyLaunchResult,
  cursorFailure,
  decodeState,
  holdForHuman,
  isHumanInProgress,
  isImplemented,
  loopsForSelection,
  needsHumanComment,
  parseSpec,
  planBodyWrite,
  planCursorLaunch,
  planImplLaunch,
  planNewTrackingIssues,
  prNumberFromUrl,
  readCursorLaunch,
  readCursorRun,
  redactSecrets,
  resumeQuotaWait,
  selectNext,
  settleImplLaunch,
  specPathFromTitle,
  testFirstBranch,
  testsFinishedWithoutPr,
  type AdvanceEffect,
  type CursorFailure,
  type LoopState,
  type PullRequestView,
} from "./logic.ts";
import { deliverWecom, notificationReason, wecomContent } from "./notify.ts";

export const REQUEST_TIMEOUT_MS = 30_000;

export const DISPATCH_POLL_MINUTES = 10;

const SHA40 = /^[0-9a-f]{40}$/;
const MISSING_KEY_WARNING = "缺少 CURSOR_API_KEY,不派活";
const POLL_WARNING = "安排 10 分钟后的派活失败";

export function needsDispatchPoll(states: LoopState[]): boolean {
  return states.some((state) => state.status === "running" || state.status === "waiting_quota");
}

export type SpecFile = { path: string; text: string };

export type DispatchEnv = {
  CURSOR_API_KEY?: string | undefined;
  GITHUB_TOKEN?: string | undefined;
  REPO?: string | undefined;
  REPO_OWNER?: string | undefined;
  CURSOR_MODEL?: string | undefined;
  CURSOR_TEST_MODEL?: string | undefined;
  WECOM_WEBHOOK_URL?: string | undefined;
  GITHUB_SHA?: string | undefined;
};

export type DispatchIO = {
  fetch: typeof fetch;
  env: DispatchEnv;
  now: () => string;
  readSpecs: () => readonly SpecFile[];
  warn: (message: string) => void;
};

type LiveIssue = {
  number: number;
  title: string;
  body: string;
  closed: boolean;
  labels: Set<string>;
  decodedOk: boolean;
  state: LoopState | null;
};

type Gh =
  | { kind: "ok"; status: number; body: unknown }
  | { kind: "auth" }
  | { kind: "error"; status: number; body: unknown };

type Listed = { ok: true; items: unknown[] } | { ok: false; auth: boolean; truncated: boolean };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined || entry === "") return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

export function readSpecFiles(root: string): SpecFile[] {
  const dir = join(root, "specs");
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({ path: `specs/${name}`, text: readFileSync(join(dir, name), "utf8") }));
}

function placeholder(spec: string, status: LoopState["status"], now: string): LoopState {
  return {
    version: 1,
    spec,
    status,
    agentId: null,
    runId: null,
    prUrl: null,
    prNumber: null,
    round: 0,
    launchedAt: null,
    updatedAt: now,
    lastError: null,
  };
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

function readIssue(value: unknown): LiveIssue | null {
  if (!isRecord(value) || typeof value.number !== "number" || !Number.isSafeInteger(value.number)) return null;
  if (value.pull_request !== undefined && value.pull_request !== null) return null;
  const title = typeof value.title === "string" ? value.title : "";
  const body = typeof value.body === "string" ? value.body : "";
  const decoded = decodeState(body);
  return {
    number: value.number,
    title,
    body,
    closed: value.state === "closed",
    labels: readLabels(value.labels),
    decodedOk: decoded.ok,
    state: decoded.ok ? decoded.state : null,
  };
}

function readPull(value: unknown): { number: number; state: "open" | "closed"; merged: boolean; body: string; title: string } | null {
  if (!isRecord(value) || typeof value.number !== "number") return null;
  const state = value.state === "open" || value.state === "closed" ? value.state : null;
  if (state === null) return null;
  const mergedAt = typeof value.merged_at === "string" && value.merged_at !== "";
  return {
    number: value.number,
    state,
    merged: value.merged === true || mergedAt,
    body: typeof value.body === "string" ? value.body : "",
    title: typeof value.title === "string" ? value.title : "",
  };
}

function readFiles(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const files: string[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.filename !== "string") return null;
    files.push(item.filename);
  }
  return files;
}

function trackedLoop(issue: LiveIssue, now: string): LoopState | null {
  if (issue.state) return issue.state;
  const path = specPathFromTitle(issue.title);
  if (path === null) return null;
  return placeholder(path, issue.closed ? "done" : "needs_human", now);
}

export async function runDispatch(io: DispatchIO): Promise<{ exitCode: number }> {
  const key = io.env.CURSOR_API_KEY?.trim() ?? "";
  const token = io.env.GITHUB_TOKEN?.trim() ?? "";
  const webhook = io.env.WECOM_WEBHOOK_URL?.trim() ?? "";
  const repo = io.env.REPO?.trim() ?? "";
  const owner = io.env.REPO_OWNER?.trim() ?? "";
  const secrets = [key, token, webhook];
  const warn = (message: string): void => {
    io.warn(redactSecrets(message, secrets));
  };
  const halt = (message: string): { exitCode: number } => {
    warn(message);
    return { exitCode: 0 };
  };

  if (key === "") return halt(MISSING_KEY_WARNING);
  if (token === "" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !/^[A-Za-z0-9_.-]+$/.test(owner)) {
    return halt("缺少 GITHUB_TOKEN、REPO 或 REPO_OWNER,不派活");
  }

  let files: readonly SpecFile[];
  try {
    files = io.readSpecs();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "读取 specs 失败";
    return halt(message);
  }
  const specs = files.map((file) => parseSpec(file.path, file.text));
  const now = io.now();

  const github = async (method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<Gh> => {
    const url = path.startsWith("https://") ? path : `https://api.github.com${path}`;
    if (!url.startsWith("https://api.github.com/")) return { kind: "error", status: 0, body: null };
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "lumi-auto-loop",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const result = await send(io.fetch, url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (result.status === 401 || result.status === 403) return { kind: "auth" };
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
      if (page === 10) return { ok: false, auth: false, truncated: true };
    }
    return { ok: true, items };
  };

  const listHalt = (list: Listed, what: string): { exitCode: number } | null => {
    if (list.ok) return null;
    if (list.auth) return halt("GitHub 令牌失效或权限不足,本次不派活");
    if (list.truncated) return halt(`${what}超过 10 页,本次不派活,避免漏读`);
    return halt(`读取${what}失败,本次不派活`);
  };

  const issueList = await listAll(`/repos/${repo}/issues?state=all&labels=auto-loop`);
  if (!issueList.ok) return listHalt(issueList, "跟踪 Issue") ?? halt("读取跟踪 Issue 失败,本次不派活");
  const issues: LiveIssue[] = [];
  for (const item of issueList.items) {
    const issue = readIssue(item);
    if (issue) issues.push(issue);
  }

  const pullList = await listAll(`/repos/${repo}/pulls?state=all`);
  if (!pullList.ok) return listHalt(pullList, "PR 列表") ?? halt("读取 PR 列表失败,本次不派活");
  const views: PullRequestView[] = [];
  const pullTitles = new Map<number, string>();
  for (const item of pullList.items) {
    const pull = readPull(item);
    if (!pull) continue;
    pullTitles.set(pull.number, pull.title);
    let filesChanged: string[] = [];
    if (pull.merged && pull.body.includes("Spec: ")) {
      const fileList = await listAll(`/repos/${repo}/pulls/${pull.number}/files`);
      if (!fileList.ok) return listHalt(fileList, "PR 文件列表") ?? halt("读取 PR 文件列表失败,本次不派活");
      const parsed = readFiles(fileList.items);
      if (parsed === null) return halt("PR 文件列表无法解析,本次不派活");
      filesChanged = parsed;
    }
    views.push({ number: pull.number, state: pull.state, merged: pull.merged, body: pull.body, files: filesChanged });
  }

  const implemented = new Set<string>();
  const humanInProgress = new Set<string>();
  for (const spec of specs) {
    if (isImplemented(spec.path, views)) implemented.add(spec.id);
    if (isHumanInProgress(spec.path, views)) humanInProgress.add(spec.id);
  }

  const knownLabels = new Set<string>();
  const ensureLabel = async (name: string, color: string, description: string): Promise<"ok" | "auth" | "fail"> => {
    if (knownLabels.has(name)) return "ok";
    const current = await github("GET", `/repos/${repo}/labels/${encodeURIComponent(name)}`);
    if (current.kind === "auth") return "auth";
    if (current.kind === "ok") {
      knownLabels.add(name);
      return "ok";
    }
    if (current.status !== 404) {
      warn(`查询标签 ${name} 失败`);
      return "fail";
    }
    const created = await github("POST", `/repos/${repo}/labels`, { name, color, description });
    if (created.kind === "auth") return "auth";
    if (created.kind === "ok" || (created.kind === "error" && created.status === 422)) {
      knownLabels.add(name);
      return "ok";
    }
    warn(`创建标签 ${name} 失败`);
    return "fail";
  };

  const hasNotice = async (number: number): Promise<"yes" | "no" | "auth" | "fail"> => {
    const listed = await listAll(`/repos/${repo}/issues/${number}/comments`);
    if (!listed.ok) return listed.auth ? "auth" : "fail";
    const needle = `@${owner} 需要你决定:`;
    for (const item of listed.items) {
      if (isRecord(item) && typeof item.body === "string" && item.body.includes(needle)) return "yes";
    }
    return "no";
  };

  const comment = async (issue: LiveIssue, reason: string): Promise<"auth" | "ok" | "fail"> => {
    const labeled = await ensureLabel("needs-human", "B60205", "需要人决定");
    if (labeled === "auth") return "auth";
    if (labeled === "ok") {
      const added = await github("POST", `/repos/${repo}/issues/${issue.number}/labels`, { labels: ["needs-human"] });
      if (added.kind === "auth") return "auth";
      if (added.kind === "ok" || (added.kind === "error" && added.status === 422)) issue.labels.add("needs-human");
      else warn("给跟踪 Issue 加 needs-human 标签失败");
    } else {
      warn("needs-human 标签不可用,仍尝试发表评论");
    }
    const seen = await hasNotice(issue.number);
    if (seen === "auth") return "auth";
    if (seen === "yes") return "ok";
    const noted = await github("POST", `/repos/${repo}/issues/${issue.number}/comments`, {
      body: redactSecrets(needsHumanComment(owner, reason), secrets),
    });
    if (noted.kind === "auth") return "auth";
    if (noted.kind !== "ok") {
      warn("发表 needs_human 评论失败,下次运行重试");
      return "fail";
    }
    return "ok";
  };

  const persist = async (issue: LiveIssue, effect: AdvanceEffect): Promise<"auth" | "ok" | "fail"> => {
    if (effect.warning) warn(effect.warning);
    if (effect.changed) {
      const plan = planBodyWrite(issue.body, effect.state);
      if (!plan.ok) return comment(issue, plan.reason);
      const payload: { body: string; state?: "closed" } = { body: redactSecrets(plan.body, secrets) };
      if (effect.closeIssue) payload.state = "closed";
      const written = await github("PATCH", `/repos/${repo}/issues/${issue.number}`, payload);
      if (written.kind === "auth") return "auth";
      if (written.kind !== "ok") {
        warn("更新跟踪 Issue 失败,本次状态可能没有写回");
        return "fail";
      }
      issue.body = payload.body;
      issue.state = effect.state;
      issue.decodedOk = true;
      if (effect.closeIssue) issue.closed = true;
    }
    if (effect.notifyHuman && effect.reason) {
      const noted = await comment(issue, effect.reason);
      if (noted !== "auth") {
        const told = await notifyNeedsHuman(issue, effect.reason, "transition");
        if (told === "auth") return "auth";
      }
      return noted;
    }
    return "ok";
  };

  for (const issue of issues) {
    if (issue.closed) continue;
    if (!issue.decodedOk || issue.state === null) {
      const broken = planBodyWrite(issue.body, placeholder(specPathFromTitle(issue.title) ?? "specs/unknown.md", "queued", now));
      if (!broken.ok && (await comment(issue, broken.reason)) === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
      continue;
    }
    let effect: AdvanceEffect | null = null;
    if (issue.state.status === "needs_human") {
      if (issue.state.prNumber !== null) {
        const review = await pollPull(issue.state);
        if (review === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
        if (!review.ok) warn("查询 needs_human 的 PR 失败,本次按未合并处理");
        else {
          const closing = advanceNeedsHuman(issue.state, now, review.pr);
          if (closing.changed) {
            if ((await persist(issue, closing)) === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
            continue;
          }
        }
      }
      const reason = issue.state.lastError ?? "跟踪状态需要你决定。建议查看 Issue 后关闭它,或把状态改回 queued。";
      if ((await comment(issue, reason)) === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
      if ((await notifyNeedsHuman(issue, reason, "steady")) === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
      continue;
    }
    if (issue.state.status === "waiting_quota") effect = resumeQuotaWait(issue.state, now);
    else if (issue.state.status === "running") {
      const outcome = await pollCursor(issue.state);
      if (testsFinishedWithoutPr(issue.state, outcome)) {
        if ((await launchImpl(issue)) === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
        continue;
      }
      effect = advanceRunning(issue.state, now, outcome, repo);
    }
    else if (issue.state.status === "in_review") {
      const review = await pollPull(issue.state);
      if (review === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
      effect = advanceInReview(issue.state, now, review);
    }
    if (effect === null) continue;
    if ((await persist(issue, effect)) === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
  }

  const loops = issues.flatMap((issue) => {
    const state = trackedLoop(issue, now);
    return state === null ? [] : [state];
  });
  const plans = planNewTrackingIssues({ specs, loops, implemented, humanInProgress, now });
  if (plans.length > 0) {
    const label = await ensureLabel("auto-loop", "1D76DB", "自动派活跟踪");
    if (label === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
    if (label !== "ok") return halt("auto-loop 标签不可用,本次不创建跟踪 Issue");
  }
  for (const plan of plans) {
    const created = await github("POST", `/repos/${repo}/issues`, {
      title: plan.title,
      body: redactSecrets(plan.body, secrets),
      labels: ["auto-loop"],
    });
    if (created.kind === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
    if (created.kind !== "ok" || !isRecord(created.body) || typeof created.body.number !== "number") {
      warn(`创建跟踪 Issue 失败:${plan.state.spec}`);
      continue;
    }
    issues.push({
      number: created.body.number,
      title: plan.title,
      body: plan.body,
      closed: false,
      labels: new Set(["auto-loop"]),
      decodedOk: true,
      state: plan.state,
    });
  }

  const openStates = issues.flatMap((issue) => {
    if (issue.closed) return [];
    if (issue.state) return [issue.state];
    return [placeholder(specPathFromTitle(issue.title) ?? "", "needs_human", now)];
  });
  const picked = selectNext(specs, loopsForSelection(specs, openStates, humanInProgress), implemented);
  if (picked === null) return finish();

  const startingRef = await resolveStartingRef();
  const launch = planCursorLaunch(picked, repo, io.env.CURSOR_MODEL ?? null, io.env.CURSOR_TEST_MODEL ?? null, startingRef);
  const target = issues.find((issue) => !issue.closed && issue.state?.spec === picked.path && issue.state.status === "queued");
  if (!target?.state) return halt("选中的 spec 没有可更新的排队 Issue,不派活");
  if (!launch.ok) {
    if ("needsHuman" in launch) {
      if ((await persist(target, holdForHuman(target.state, now, launch.reason))) === "auth") {
        return halt("GitHub 令牌失效或权限不足,本次不派活");
      }
      return finish();
    }
    return halt(launch.warning);
  }
  const branch = picked.risk === "R2" ? testFirstBranch(picked.path) : null;
  if (picked.risk === "R2" && branch === null) {
    if ((await persist(target, holdForHuman(target.state, now, "spec 路径无法作为 test-first 分支名,不派第一步"))) === "auth") {
      return halt("GitHub 令牌失效或权限不足,本次不派活");
    }
    return finish();
  }
  const queuedSnapshot = branch === null ? target.state : { ...target.state, phase: "tests" as const, testBranch: branch };
  const claim: AdvanceEffect = {
    state: { ...queuedSnapshot, status: "running", agentId: null, runId: null, updatedAt: now, lastError: "正在创建 Cursor 任务" },
    changed: true,
    closeIssue: false,
    notifyHuman: false,
    reason: null,
    warning: null,
  };
  const claimed = await persist(target, claim);
  if (claimed === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
  if (claimed !== "ok") return halt("无法记下进行中状态,本次不调用 Cursor");

  const createdAgent = await send(io.fetch, launch.request.url, {
    method: launch.request.method,
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(launch.request.body),
  });
  const result = launchResult(createdAgent);
  if (!result.ok) warn(cursorTechnical(createdAgent.status, createdAgent.body));
  const effect = applyLaunchResult(queuedSnapshot, now, result);
  const written = await persist(target, effect.changed ? effect : { ...effect, changed: true });
  if (written === "auth") return halt("GitHub 令牌失效或权限不足,本次不派活");
  if (written === "fail" && result.ok) {
    warn(`Cursor 任务已创建(${result.agentId} / ${result.runId}),跟踪 Issue 没有写回。下次运行转为需要你决定,不会再次派活。`);
  }
  return finish();

  // 函数声明会提升到 runDispatch 顶部,供上面的推进循环调用。
  async function resolveStartingRef(): Promise<string> {
    const fromMain = await readMainSha();
    if (fromMain !== null) return fromMain;
    const fromEnv = (io.env.GITHUB_SHA ?? "").trim();
    if (SHA40.test(fromEnv)) return fromEnv;
    warn("读不到 main 最新提交,GITHUB_SHA 也不是 40 位小写十六进制,startingRef 退回 main");
    return "main";
  }

  async function readMainSha(): Promise<string | null> {
    try {
      const loaded = await github("GET", `/repos/${repo}/git/ref/heads/main`);
      if (loaded.kind !== "ok" || !isRecord(loaded.body)) return null;
      const object = loaded.body.object;
      if (!isRecord(object) || typeof object.sha !== "string" || !SHA40.test(object.sha)) return null;
      return object.sha;
    } catch {
      return null;
    }
  }

  async function finish(): Promise<{ exitCode: number }> {
    const states: LoopState[] = [];
    for (const issue of issues) {
      if (issue.closed || issue.state === null) continue;
      states.push(issue.state);
    }
    if (!needsDispatchPoll(states)) return { exitCode: 0 };
    try {
      const posted = await github("POST", `/repos/${repo}/actions/workflows/auto-loop-retry-timer.yml/dispatches`, {
        ref: "main",
        inputs: { delay_minutes: String(DISPATCH_POLL_MINUTES), workflow: "auto-loop-dispatch.yml" },
      });
      if (posted.kind !== "ok") warn(POLL_WARNING);
    } catch {
      warn(POLL_WARNING);
    }
    return { exitCode: 0 };
  }

  async function notifyNeedsHuman(issue: LiveIssue, reason: string, mode: "steady" | "transition"): Promise<"auth" | "ok"> {
    const state = issue.state;
    if (state === null) return "ok";
    const sha = state.prNumber !== null ? `pr:${state.prNumber}` : `issue:${issue.number}`;
    const last = state.lastNotified ?? null;
    if (mode === "steady" && last?.event === "needs_human") return "ok";
    const prNumber = state.prNumber;
    const content = wecomContent({
      event: "needs_human",
      spec: state.spec,
      prTitle: prNumber === null ? null : (pullTitles.get(prNumber) ?? ""),
      link: prNumber === null ? `https://github.com/${repo}/issues/${issue.number}` : `https://github.com/${repo}/pull/${prNumber}`,
      linkKind: prNumber === null ? "issue" : "pr",
      reason: notificationReason("needs_human", reason),
    });
    const sent = await deliverWecom({
      fetch: io.fetch,
      webhook,
      last,
      event: "needs_human",
      sha,
      content,
    });
    if (sent.kind === "warn") {
      warn(sent.detail);
      return "ok";
    }
    if (sent.kind !== "sent") return "ok";
    const next = { ...state, lastNotified: sent.last, updatedAt: now };
    const plan = planBodyWrite(issue.body, next);
    if (!plan.ok) return "ok";
    const body = redactSecrets(plan.body, secrets);
    const written = await github("PATCH", `/repos/${repo}/issues/${issue.number}`, { body });
    if (written.kind === "auth") return "auth";
    if (written.kind !== "ok") {
      warn("企业微信已发送,但没有记下通知标记");
      return "ok";
    }
    issue.body = body;
    issue.state = next;
    return "ok";
  }

  async function launchImpl(issue: LiveIssue): Promise<"auth" | "ok"> {
    const state = issue.state;
    if (state === null) return "ok";
    const branch = testFirstBranch(state.spec);
    if (branch === null) {
      const written = await persist(issue, holdForHuman(state, now, "spec 路径无法确定 test-first 分支,不派第二步"));
      return written === "auth" ? "auth" : "ok";
    }
    const ahead = await readAhead(branch);
    if (ahead === "auth") return "auth";
    if (ahead.kind === "transient") return "ok";
    const model = io.env.CURSOR_MODEL?.trim() ?? "";
    const planned = planImplLaunch({
      spec: { path: state.spec, id: branch.slice("test-first/".length) },
      repo,
      branch,
      ahead: ahead.kind === "ready" ? ahead.ahead : null,
      cursorModel: model === "" ? null : model,
    });
    if (!planned.ok) {
      if ("needsHuman" in planned) {
        const written = await persist(issue, holdForHuman(state, now, planned.reason));
        return written === "auth" ? "auth" : "ok";
      }
      warn(planned.warning);
      return "ok";
    }
    const claim: AdvanceEffect = {
      state: { ...state, agentId: null, runId: null, updatedAt: now, lastError: "正在创建第二步 Cursor 任务" },
      changed: true,
      closeIssue: false,
      notifyHuman: false,
      reason: null,
      warning: null,
    };
    const claimed = await persist(issue, claim);
    if (claimed === "auth") return "auth";
    if (claimed !== "ok") {
      warn("无法记下第二步进行中状态,本次不调用 Cursor");
      return "ok";
    }
    const createdAgent = await send(io.fetch, planned.request.url, {
      method: planned.request.method,
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(planned.request.body),
    });
    const result = launchResult(createdAgent);
    if (!result.ok) warn(cursorTechnical(createdAgent.status, createdAgent.body));
    const effect = settleImplLaunch(
      state,
      now,
      branch,
      result.ok ? { ok: true, agentId: result.agentId, runId: result.runId } : { ok: false, failure: result.failure },
    );
    const written = await persist(issue, effect);
    if (written === "auth") return "auth";
    if (written === "fail" && result.ok) {
      warn(`第二步 Cursor 任务已创建(${result.agentId} / ${result.runId}),跟踪 Issue 没有写回。下次运行转为需要你决定,不会再次派活。`);
    }
    return "ok";
  }

  async function readAhead(
    branch: string,
  ): Promise<"auth" | { kind: "transient" } | { kind: "missing" } | { kind: "ready"; ahead: number }> {
    const loaded = await github(
      "GET",
      `/repos/${repo}/compare/${encodeURIComponent("main")}...${encodeURIComponent(branch)}`,
    );
    if (loaded.kind === "auth") return "auth";
    if (loaded.kind === "error" && loaded.status === 404) return { kind: "missing" };
    if (loaded.kind !== "ok" || !isRecord(loaded.body)) {
      warn(`读取分支 ${branch} 失败,状态保持进行中,下次重试`);
      return { kind: "transient" };
    }
    const ahead = loaded.body.ahead_by;
    if (typeof ahead !== "number" || !Number.isSafeInteger(ahead) || ahead < 0) {
      warn(`读取分支 ${branch} 的提交数无效,状态保持进行中,下次重试`);
      return { kind: "transient" };
    }
    return { kind: "ready", ahead };
  }

  async function pollCursor(state: LoopState): Promise<{ ok: true; run: { status: string; prUrl: string | null } } | { ok: false; failure: CursorFailure }> {
    if (state.agentId === null || state.runId === null) {
      return { ok: false, failure: { error: "fatal", httpStatus: 0, code: null } };
    }
    const polled = await send(
      io.fetch,
      `https://api.cursor.com/v1/agents/${encodeURIComponent(state.agentId)}/runs/${encodeURIComponent(state.runId)}`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
        },
      },
    );
    if (polled.network || polled.status < 200 || polled.status >= 300) {
      warn(cursorTechnical(polled.status, polled.body));
      return { ok: false, failure: cursorFailure(polled.status, polled.body) };
    }
    const run = readCursorRun(polled.body);
    if (run === null) return { ok: false, failure: { error: "fatal", httpStatus: polled.status, code: null } };
    return { ok: true, run };
  }

  async function pollPull(
    state: LoopState,
  ): Promise<{ ok: true; pr: { state: "open" | "closed"; merged: boolean; body: string } | null } | { ok: false; failure: CursorFailure } | "auth"> {
    const number = state.prNumber ?? (state.prUrl === null ? null : prNumberFromUrl(state.prUrl));
    if (number === null) return { ok: true, pr: null };
    const loaded = await github("GET", `/repos/${repo}/pulls/${number}`);
    if (loaded.kind === "auth") return "auth";
    if (loaded.kind === "error" && loaded.status === 404) return { ok: true, pr: null };
    if (loaded.kind !== "ok") return { ok: false, failure: { error: "transient", httpStatus: loaded.status, code: null } };
    const pull = readPull(loaded.body);
    if (pull === null) return { ok: false, failure: { error: "transient", httpStatus: loaded.status, code: null } };
    return { ok: true, pr: { state: pull.state, merged: pull.merged, body: pull.body } };
  }
}

function launchResult(result: { status: number; body: unknown; network: boolean }): { ok: true; agentId: string; runId: string } | { ok: false; failure: CursorFailure } {
  if (result.network || result.status < 200 || result.status >= 300) {
    return { ok: false, failure: cursorFailure(result.status, result.body) };
  }
  const ids = readCursorLaunch(result.body);
  if (ids === null) return { ok: false, failure: { error: "fatal", httpStatus: result.status, code: null } };
  return { ok: true, agentId: ids.agentId, runId: ids.runId };
}

function cursorTechnical(status: number, body: unknown): string {
  const failure = cursorFailure(status, body);
  const code = failure.code === null ? "" : ` code=${failure.code}`;
  return `Cursor HTTP ${status} ${failure.error}${code}`;
}

async function send(
  fetchImpl: typeof fetch,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
): Promise<{ status: number; body: unknown; network: boolean }> {
  try {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const text = await response.text();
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

function defaultIO(): DispatchIO {
  return {
    fetch: globalThis.fetch,
    env: {
      CURSOR_API_KEY: process.env.CURSOR_API_KEY,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
      REPO: process.env.REPO,
      REPO_OWNER: process.env.REPO_OWNER,
      CURSOR_MODEL: process.env.CURSOR_MODEL,
      CURSOR_TEST_MODEL: process.env.CURSOR_TEST_MODEL,
      WECOM_WEBHOOK_URL: process.env.WECOM_WEBHOOK_URL,
      GITHUB_SHA: process.env.GITHUB_SHA,
    },
    now: () => new Date().toISOString(),
    readSpecs: () => readSpecFiles(process.cwd()),
    warn: (message) => {
      const escaped = message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
      console.warn(`::warning::${escaped}`);
    },
  };
}

if (isDirectRun()) {
  const io = defaultIO();
  runDispatch(io)
    .then((result) => {
      process.exitCode = result.exitCode;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "派活脚本出现未处理错误";
      console.warn(redactSecrets(message, [process.env.CURSOR_API_KEY ?? "", process.env.GITHUB_TOKEN ?? "", process.env.WECOM_WEBHOOK_URL ?? ""]));
      process.exitCode = 1;
    });
}
