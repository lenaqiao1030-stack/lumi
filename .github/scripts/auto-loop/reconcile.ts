// 调度员 I/O。入口可由 Node 直接执行:node .github/scripts/auto-loop/reconcile.ts
// 模块求值时不访问网络。GitHub 与企业微信只通过注入的 fetch 调用。

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  classify,
  digestDate,
  handledLine,
  nextBoardMemory,
  parseBoardConfig,
  planKicks,
  readBoardMemory,
  renderBoard,
  renderDigest,
  renderStallNotice,
  REPO_ENV_NAME,
  shouldSendDigest,
  findStalls,
  type BoardItem,
  type BoardMemory,
  type Kick,
} from "./board.ts";
import { readSpecFiles, REQUEST_TIMEOUT_MS, type SpecFile } from "./dispatch.ts";
import {
  decodeState,
  isImplemented,
  parseSpec,
  redactSecrets,
  specPathFromTitle,
  type LoopState,
  type PullRequestView,
} from "./logic.ts";
import { deliverWecom } from "./notify.ts";

const CONFIG_PATH = ".github/auto-loop/config.json";
const TRACKING_LABEL = "auto-loop";
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export type ReconcileEnv = {
  GITHUB_TOKEN?: string | undefined;
  REPO?: string | undefined;
  WECOM_WEBHOOK_URL?: string | undefined;
};

export type ReconcileIO = {
  fetch: typeof fetch;
  env: ReconcileEnv;
  now: () => string;
  readFile: (path: string) => string | null;
  readSpecs: () => readonly SpecFile[];
  warn: (message: string) => void;
};

type LiveIssue = {
  number: number;
  title: string;
  body: string;
  closed: boolean;
  closedAt: string | null;
  labels: Set<string>;
  state: LoopState | null;
};

type ListedPull = {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  body: string;
  labels: string[];
};

type Gh =
  | { kind: "ok"; status: number; body: unknown }
  | { kind: "auth" }
  | { kind: "error"; status: number; body: unknown };

type Listed = { ok: true; items: unknown[] } | { ok: false; auth: boolean };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined || entry === "") return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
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
  const body = typeof value.body === "string" ? value.body : "";
  const decoded = decodeState(body);
  const closedAt = typeof value.closed_at === "string" && value.closed_at !== "" ? value.closed_at : null;
  return {
    number: value.number,
    title: typeof value.title === "string" ? value.title : "",
    body,
    closed: value.state === "closed",
    closedAt,
    labels: readLabels(value.labels),
    state: decoded.ok ? decoded.state : null,
  };
}

function readPull(value: unknown): ListedPull | null {
  if (!isRecord(value) || typeof value.number !== "number" || !Number.isSafeInteger(value.number)) return null;
  const state = value.state === "open" || value.state === "closed" ? value.state : null;
  if (state === null) return null;
  const mergedAt = typeof value.merged_at === "string" && value.merged_at !== "";
  return {
    number: value.number,
    state,
    merged: value.merged === true || mergedAt,
    body: typeof value.body === "string" ? value.body : "",
    labels: [...readLabels(value.labels)],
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

function bodyText(body: unknown): string {
  const text = typeof body === "string" ? body : JSON.stringify(body ?? "");
  return text.replace(/\s+/g, " ").trim();
}

function brief(status: number, body: unknown): string {
  return `状态码 ${status} ${[...bodyText(body)].slice(0, 180).join("")}`;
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
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    return { status: 0, body: message, network: true };
  }
}

function preferIssue(next: LiveIssue, prev: LiveIssue): boolean {
  if (prev.closed && !next.closed) return true;
  if (!prev.closed && next.closed) return false;
  return next.number > prev.number;
}

function pickBoard(issues: readonly LiveIssue[], label: string): LiveIssue | null {
  const open = issues.filter((issue) => !issue.closed && issue.labels.has(label));
  open.sort((left, right) => left.number - right.number);
  return open[0] ?? null;
}

export async function runReconcile(io: ReconcileIO): Promise<{ exitCode: number }> {
  const token = io.env.GITHUB_TOKEN?.trim() ?? "";
  const repo = io.env[REPO_ENV_NAME]?.trim() ?? "";
  const webhook = io.env.WECOM_WEBHOOK_URL?.trim() ?? "";
  const secrets = [token, webhook];
  const warn = (message: string): void => {
    io.warn(redactSecrets(message, secrets));
  };

  const rawText = io.readFile(CONFIG_PATH);
  if (rawText === null) {
    warn("读不到配置");
    return { exitCode: 1 };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(rawText) as unknown;
  } catch {
    warn("配置不是合法 JSON");
    return { exitCode: 1 };
  }
  const parsed = parseBoardConfig(raw);
  if (!parsed.ok) {
    warn(parsed.error);
    return { exitCode: 1 };
  }
  const config = parsed.config;

  if (token === "" || !REPO_PATTERN.test(repo)) {
    warn("缺少 GITHUB_TOKEN 或 REPO");
    return { exitCode: 1 };
  }

  let files: readonly SpecFile[];
  try {
    files = io.readSpecs();
  } catch (error: unknown) {
    warn(error instanceof Error ? error.message : "读取 specs 失败");
    return { exitCode: 1 };
  }

  const now = io.now();
  const github = async (method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<Gh> => {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "auto-loop",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const result = await send(io.fetch, `https://api.github.com${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (result.network) warn(brief(result.status, result.body));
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
      if (listed.kind === "auth") return { ok: false, auth: true };
      if (listed.kind !== "ok" || !Array.isArray(listed.body)) return { ok: false, auth: false };
      items.push(...listed.body);
      if (listed.body.length < 100) return { ok: true, items };
    }
    warn("列表超过 10 页");
    return { ok: false, auth: false };
  };

  const stopList = (list: Listed, what: string): { exitCode: number } | null => {
    if (list.ok) return null;
    if (list.auth) return { exitCode: 1 };
    warn(`读取${what}失败`);
    return { exitCode: 0 };
  };

  const issueList = await listAll(`/repos/${repo}/issues?state=all&labels=${encodeURIComponent(TRACKING_LABEL)}`);
  const issueStop = stopList(issueList, "跟踪 Issue");
  if (issueStop) return issueStop;
  const issues: LiveIssue[] = [];
  if (issueList.ok) {
    for (const item of issueList.items) {
      const issue = readIssue(item);
      if (issue) issues.push(issue);
    }
  }

  const pullList = await listAll(`/repos/${repo}/pulls?state=all`);
  const pullStop = stopList(pullList, "PR 列表");
  if (pullStop) return pullStop;
  const views: PullRequestView[] = [];
  const pullByNumber = new Map<number, ListedPull>();
  if (pullList.ok) {
    for (const item of pullList.items) {
      const pull = readPull(item);
      if (!pull) continue;
      pullByNumber.set(pull.number, pull);
      let filesChanged: string[] = [];
      if (pull.merged && pull.body.includes("Spec: ")) {
        const fileList = await listAll(`/repos/${repo}/pulls/${pull.number}/files`);
        if (!fileList.ok) {
          if (fileList.auth) return { exitCode: 1 };
          warn("读取 PR 文件列表失败");
        } else {
          const parsedFiles = readFiles(fileList.items);
          if (parsedFiles === null) warn("PR 文件列表无法解析");
          else filesChanged = parsedFiles;
        }
      }
      views.push({ number: pull.number, state: pull.state, merged: pull.merged, body: pull.body, files: filesChanged });
    }
  }

  const boardList = await listAll(
    `/repos/${repo}/issues?state=open&labels=${encodeURIComponent(config.board.label)}`,
  );
  const boardStop = stopList(boardList, "看板 Issue");
  if (boardStop) return boardStop;
  const boards: LiveIssue[] = [];
  if (boardList.ok) {
    for (const item of boardList.items) {
      const issue = readIssue(item);
      if (issue) boards.push(issue);
    }
  }

  const ensureLabel = async (name: string): Promise<"ok" | "auth" | "fail"> => {
    const current = await github("GET", `/repos/${repo}/labels/${encodeURIComponent(name)}`);
    if (current.kind === "auth") return "auth";
    if (current.kind === "ok") return "ok";
    if (current.status !== 404) {
      warn(`查询标签失败 ${brief(current.status, current.body)}`);
      return "fail";
    }
    const created = await github("POST", `/repos/${repo}/labels`, { name, color: "5319E7", description: "board" });
    if (created.kind === "auth") return "auth";
    if (created.kind === "ok" || created.status === 422) return "ok";
    warn(`创建标签失败 ${brief(created.status, created.body)}`);
    return "fail";
  };

  let board = pickBoard(boards, config.board.label);
  if (board === null) {
    const labeled = await ensureLabel(config.board.label);
    if (labeled === "auth") return { exitCode: 1 };
    if (labeled !== "ok") {
      warn("看板标签不可用");
    } else {
      const created = await github("POST", `/repos/${repo}/issues`, {
        title: config.board.title,
        body: "看板准备中\n",
        labels: [config.board.label],
      });
      if (created.kind === "auth") return { exitCode: 1 };
      if (created.kind === "ok") {
        const issue = readIssue(created.body);
        if (issue === null) warn("创建看板的响应无法解析");
        else {
          issue.labels.add(config.board.label);
          board = issue;
        }
      } else {
        warn(`创建看板失败 ${brief(created.status, created.body)}`);
      }
    }
  }

  const specs = files.map((file) => ({ spec: parseSpec(file.path, file.text), text: file.text }));
  const implementedSpecIds = new Set<string>();
  for (const { spec } of specs) {
    if (isImplemented(spec.path, views)) implementedSpecIds.add(spec.id);
  }
  const issueBySpec = new Map<string, LiveIssue>();
  for (const issue of issues) {
    const path = issue.state?.spec ?? specPathFromTitle(issue.title);
    if (path === null || path === "") continue;
    const current = issueBySpec.get(path);
    if (!current || preferIssue(issue, current)) issueBySpec.set(path, issue);
  }
  const items: BoardItem[] = [];
  for (const { spec, text } of specs) {
    const issue = issueBySpec.get(spec.path) ?? null;
    const loop = issue?.state ?? null;
    const pull = loop?.prNumber == null ? null : pullByNumber.get(loop.prNumber) ?? null;
    const item = classify({
      spec,
      specText: text,
      loop,
      issueNumber: issue?.number ?? null,
      issueClosedAt: issue?.closedAt ?? null,
      pull: pull === null ? null : { number: pull.number, state: pull.state, labels: pull.labels },
      implemented: implementedSpecIds.has(spec.id),
      implementedSpecIds,
      config: { recentDoneDays: config.recentDoneDays },
      now,
    });
    if (item) items.push(item);
  }

  const memory: BoardMemory = nextBoardMemory(readBoardMemory(board?.body ?? ""), items, now);
  const anyInProgress = items.some((item) => item.column !== "queued" && item.column !== "done");
  const stalls = findStalls(items, memory, config, now, { anyInProgress });
  const kicks = planKicks(stalls, memory);
  const kicked = new Map<string, Kick["workflow"]>();
  const groups = new Map<Kick["workflow"], string[]>();
  for (const kick of kicks) {
    const specPaths = groups.get(kick.workflow) ?? [];
    specPaths.push(kick.specPath);
    groups.set(kick.workflow, specPaths);
  }
  for (const [workflow, specPaths] of groups) {
    const posted = await github("POST", `/repos/${repo}/actions/workflows/${workflow}/dispatches`, { ref: "main" });
    if (posted.kind === "auth") return { exitCode: 1 };
    if (posted.kind !== "ok") {
      warn(`触发 ${workflow} 失败 ${brief(posted.status, posted.body)}`);
      continue;
    }
    for (const specPath of specPaths) {
      const stage = memory.stages[specPath];
      if (stage) stage.kickedAt = now;
      kicked.set(specPath, workflow);
    }
  }

  const boardUrl = board === null ? "" : `https://github.com/${repo}/issues/${board.number}`;
  const byPath = new Map(items.map((item) => [item.specPath, item]));
  for (const stall of stalls) {
    const stage = memory.stages[stall.specPath];
    const item = byPath.get(stall.specPath);
    if (!stage || !item || stage.alertedAt !== null) continue;
    const sent = await deliverWecom({
      fetch: io.fetch,
      webhook,
      last: null,
      event: "stalled",
      sha: `${stall.specPath}@${stage.since}`,
      content: renderStallNotice(item, stall, handledLine(kicked.get(stall.specPath)), boardUrl),
    });
    if (sent.kind === "warn") {
      warn(sent.detail);
      continue;
    }
    if (sent.kind === "sent") stage.alertedAt = now;
  }

  if (shouldSendDigest(memory, config, now)) {
    const sent = await deliverWecom({
      fetch: io.fetch,
      webhook,
      last: null,
      event: "stalled",
      sha: `digest@${digestDate(config, now) ?? ""}`,
      content: renderDigest(items, stalls, config, now, boardUrl),
    });
    if (sent.kind === "warn") warn(sent.detail);
    if (sent.kind === "sent") {
      const date = digestDate(config, now);
      if (date !== null) memory.lastDigestDate = date;
    }
  }

  memory.lastRunAt = now;
  if (board !== null) {
    const written = await github("PATCH", `/repos/${repo}/issues/${board.number}`, {
      body: renderBoard(items, memory, config, now, { boardUrl }),
    });
    if (written.kind === "auth") return { exitCode: 1 };
    if (written.kind !== "ok") warn(`写看板失败 ${brief(written.status, written.body)}`);
  } else {
    warn("没有看板 Issue,本次不写正文");
  }

  if (!items.some((item) => item.column !== "done")) return { exitCode: 0 };
  const timer = await github("POST", `/repos/${repo}/actions/workflows/auto-loop-retry-timer.yml/dispatches`, {
    ref: "main",
    inputs: { delay_minutes: String(config.reconcileMinutes), workflow: "auto-loop-reconcile.yml" },
  });
  if (timer.kind === "auth") return { exitCode: 1 };
  if (timer.kind !== "ok") warn(`安排下一次失败 ${brief(timer.status, timer.body)}`);
  return { exitCode: 0 };
}

function defaultIO(): ReconcileIO {
  return {
    fetch: globalThis.fetch,
    env: {
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
      REPO: process.env.REPO,
      WECOM_WEBHOOK_URL: process.env.WECOM_WEBHOOK_URL,
    },
    now: () => new Date().toISOString(),
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    readSpecs: () => readSpecFiles(process.cwd()),
    warn: (message) => {
      const escaped = message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
      console.warn(`::warning::${escaped}`);
    },
  };
}

if (isDirectRun()) {
  const io = defaultIO();
  runReconcile(io)
    .then((result) => {
      process.exitCode = result.exitCode;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "调度员出现未处理错误";
      console.warn(
        redactSecrets(message, [process.env.GITHUB_TOKEN ?? "", process.env.WECOM_WEBHOOK_URL ?? ""]),
      );
      process.exitCode = 1;
    });
}
