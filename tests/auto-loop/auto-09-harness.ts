import { renderIssueBody, type LoopState, type SpecInfo } from "../../.github/scripts/auto-loop/logic.ts";
import { type SpecFile } from "../../.github/scripts/auto-loop/dispatch.ts";

export const REPO = "example/acme";
export const OWNER = "example";
export const TOKEN = "ghp_test_token_value";
export const WEBHOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test_webhook_key";
export const NOW = "2026-12-13T05:05:00.000Z";
export const BOARD_LABEL = "auto-loop-board";

export const EXAMPLE_CONFIG_JSON = `{
  "version": 1,
  "board": { "title": "示例自动开发看板", "label": "${BOARD_LABEL}" },
  "timeZone": "Asia/Shanghai",
  "digestHour": 9,
  "reconcileMinutes": 30,
  "stallMinutes": {
    "queued": 30,
    "running": 120,
    "waiting_quota": 360,
    "in_review": 90,
    "ready_to_merge": 120,
    "needs_human": 720
  },
  "recentDoneDays": 7
}`;

type Issue = {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  closed_at: string | null;
  labels: { name: string }[];
};

type Pull = {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  body: string;
  labels: string[];
  files: { filename: string }[];
};

type Recorded = { method: string; url: string; body?: string };

export type Auto09World = {
  issues: Issue[];
  pulls: Pull[];
  labels: Set<string>;
  recorded: Recorded[];
  nextIssue: number;
  webhookStatus: number;
  webhookThrow: boolean;
  configText: string;
  dispatchKickStatus: number;
  adjudicateKickStatus: number;
  timerDispatchStatus: number;
  authFailPath: string | null;
  issuesListStatus: number;
};

export function world(): Auto09World {
  return {
    issues: [],
    pulls: [],
    labels: new Set(["auto-loop"]),
    recorded: [],
    nextIssue: 1,
    webhookStatus: 200,
    webhookThrow: false,
    configText: EXAMPLE_CONFIG_JSON,
    dispatchKickStatus: 204,
    adjudicateKickStatus: 204,
    timerDispatchStatus: 204,
    authFailPath: null,
    issuesListStatus: 200,
  };
}

export function loop(spec: string, patch: Partial<LoopState> = {}): LoopState {
  return {
    version: 1,
    spec,
    status: "queued",
    agentId: null,
    runId: null,
    prUrl: null,
    prNumber: null,
    round: 0,
    launchedAt: null,
    updatedAt: NOW,
    lastError: null,
    ...patch,
  };
}

function header(options: {
  title?: string;
  risk?: string;
  dispatch?: string;
  deps?: string;
  frozen?: boolean;
}): string {
  const lines = [
    `# ${options.title ?? "P-01 示例标题"}`,
    `- 状态:${options.frozen === false ? "草案" : "已冻结(G3)"}`,
    `- 风险等级:${options.risk ?? "R1"}`,
    `- 依赖的前置 spec:${options.deps ?? "无"}`,
  ];
  if (options.dispatch !== undefined) lines.push(`- 派活方式:${options.dispatch}`);
  return lines.join("\n");
}

export function specFile(
  path: string,
  options: { title?: string; risk?: string; dispatch?: string; deps?: string; frozen?: boolean } = {},
): SpecFile {
  return {
    path,
    text: `${header({ ...options, title: options.title ?? specTitleFromPath(path) })}\n\n## 1. 背景\n正文\n`,
  };
}

function specTitleFromPath(path: string): string {
  const id = path.replace(/^specs\//, "").replace(/\.md$/, "").split("-")[0] ?? "P-01";
  const num = path.match(/-(\d+)/)?.[1] ?? "01";
  const slug = path.replace(/^specs\/[A-Za-z]+-\d+-?/, "").replace(/\.md$/, "") || "示例";
  return `${id}-${num} ${slug}`;
}

export function specFileAuto(path: string, deps = "无"): SpecFile {
  return specFile(path, { dispatch: "自动", risk: "R2", deps });
}

export function issueFrom(state: LoopState, number: number, options: { closedAt?: string | null } = {}): Issue {
  return {
    number,
    title: `[auto-loop] ${state.spec}`,
    body: renderIssueBody(state),
    state: state.status === "done" ? "closed" : "open",
    closed_at: options.closedAt ?? (state.status === "done" ? NOW : null),
    labels: [{ name: "auto-loop" }],
  };
}

export function boardIssue(number: number, body = "旧看板\n"): Issue {
  return {
    number,
    title: "示例自动开发看板",
    body,
    state: "open",
    closed_at: null,
    labels: [{ name: BOARD_LABEL }],
  };
}

export function pullFor(
  specPath: string,
  number: number,
  options: { open?: boolean; merged?: boolean; labels?: string[]; files?: string[] } = {},
): Pull {
  return {
    number,
    state: options.open === false ? "closed" : "open",
    merged: options.merged ?? false,
    body: `Spec: ${specPath}\n`,
    labels: options.labels ?? [],
    files: (options.files ?? ["src/a.ts"]).map((filename) => ({ filename })),
  };
}

export function mergedPull(specPath: string, number: number): Pull {
  return pullFor(specPath, number, { open: false, merged: true, files: ["src/a.ts"] });
}

function json(status: number, payload: unknown): Response {
  return new Response(payload === undefined ? null : JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function issueJson(issue: Issue): unknown {
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body,
    state: issue.state,
    closed_at: issue.closed_at,
    labels: issue.labels,
  };
}

function pullJson(pull: Pull): unknown {
  return {
    number: pull.number,
    state: pull.state,
    merged: pull.merged,
    merged_at: pull.merged ? NOW : null,
    body: pull.body,
    labels: pull.labels.map((name) => ({ name })),
    head: { sha: "a".repeat(40), repo: { full_name: REPO, fork: false } },
  };
}

function matchIssues(box: Auto09World, url: URL): Issue[] {
  const labels = url.searchParams.get("labels");
  const state = url.searchParams.get("state") ?? "open";
  return box.issues.filter((issue) => {
    if (state === "open" && issue.state !== "open") return false;
    if (state === "closed" && issue.state !== "closed") return false;
    if (labels !== null) {
      const wanted = labels.split(",").map((item) => item.trim());
      if (!wanted.every((name) => issue.labels.some((label) => label.name === name))) return false;
    }
    return true;
  });
}

function fakeFetch(box: Auto09World): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    box.recorded.push({ method, url, body });

    if (url === WEBHOOK) {
      if (box.webhookThrow) throw new Error(WEBHOOK);
      return json(box.webhookStatus, { errcode: 0, errmsg: "ok" });
    }

    const parsed = new URL(url);
    if (parsed.hostname !== "api.github.com") return json(599, { error: "off-host" });
    const path = parsed.pathname;

    if (box.authFailPath !== null && path.includes(box.authFailPath)) {
      return json(403, { message: TOKEN });
    }

    const labelName = new RegExp(`^/repos/${REPO}/labels/([^/]+)$`).exec(path);
    if (labelName && method === "GET") {
      const name = decodeURIComponent(labelName[1] ?? "");
      return box.labels.has(name) ? json(200, { name }) : json(404, { message: "missing" });
    }
    if (path === `/repos/${REPO}/labels` && method === "POST") {
      const name = body ? (JSON.parse(body) as { name?: string }).name : undefined;
      if (name) box.labels.add(name);
      return json(201, { name });
    }

    if (path === `/repos/${REPO}/issues` && method === "GET") {
      if (box.issuesListStatus >= 400) return json(box.issuesListStatus, { message: "auth" });
      return json(200, matchIssues(box, parsed));
    }
    if (path === `/repos/${REPO}/issues` && method === "POST") {
      const payload = JSON.parse(body ?? "{}") as { title: string; body: string; labels: string[] };
      const created: Issue = {
        number: box.nextIssue,
        title: payload.title,
        body: payload.body,
        state: "open",
        closed_at: null,
        labels: payload.labels.map((name) => ({ name })),
      };
      box.nextIssue += 1;
      box.issues.push(created);
      return json(201, issueJson(created));
    }

    const issuePatch = new RegExp(`^/repos/${REPO}/issues/(\\d+)$`).exec(path);
    if (issuePatch && method === "PATCH") {
      const issue = box.issues.find((item) => item.number === Number(issuePatch[1]));
      if (!issue) return json(404, {});
      const payload = JSON.parse(body ?? "{}") as { body?: string; title?: string };
      if (payload.body !== undefined) issue.body = payload.body;
      if (payload.title !== undefined) issue.title = payload.title;
      return json(200, issueJson(issue));
    }

    const issueLabels = new RegExp(`^/repos/${REPO}/issues/(\\d+)/labels$`).exec(path);
    if (issueLabels && method === "POST") {
      const issue = box.issues.find((item) => item.number === Number(issueLabels[1]));
      const names = (JSON.parse(body ?? "{}") as { labels?: string[] }).labels ?? [];
      for (const name of names) {
        if (issue && !issue.labels.some((label) => label.name === name)) issue.labels.push({ name });
      }
      return json(200, names.map((name) => ({ name })));
    }

    if (path === `/repos/${REPO}/pulls` && method === "GET") return json(200, box.pulls.map(pullJson));
    const pullFiles = new RegExp(`^/repos/${REPO}/pulls/(\\d+)/files$`).exec(path);
    if (pullFiles && method === "GET") {
      const pull = box.pulls.find((item) => item.number === Number(pullFiles[1]));
      return json(200, pull?.files ?? []);
    }

    if (path.endsWith("/actions/workflows/auto-loop-dispatch.yml/dispatches") && method === "POST") {
      return json(box.dispatchKickStatus, box.dispatchKickStatus >= 200 && box.dispatchKickStatus < 300 ? {} : { message: "fail" });
    }
    if (path.endsWith("/actions/workflows/auto-loop-adjudicate.yml/dispatches") && method === "POST") {
      return json(
        box.adjudicateKickStatus,
        box.adjudicateKickStatus >= 200 && box.adjudicateKickStatus < 300 ? {} : { message: "fail" },
      );
    }
    if (path.endsWith("/actions/workflows/auto-loop-retry-timer.yml/dispatches") && method === "POST") {
      return json(box.timerDispatchStatus, box.timerDispatchStatus >= 200 && box.timerDispatchStatus < 300 ? {} : { message: "fail" });
    }
    if (path.endsWith("/merge") && method === "PUT") return json(500, { message: "merge must not be called" });

    return json(404, { message: "unhandled", path });
  };
}

export type ReconcileIOShape = {
  fetch: typeof fetch;
  env: {
    GITHUB_TOKEN?: string;
    REPO?: string;
    WECOM_WEBHOOK_URL?: string;
  };
  now: () => string;
  readFile: (path: string) => string | null;
  readSpecs: () => readonly SpecFile[];
  warn: (message: string) => void;
};

export function reconcileIo(box: Auto09World, files: readonly SpecFile[], warnings: string[], env: ReconcileIOShape["env"] = {}): ReconcileIOShape {
  return {
    fetch: fakeFetch(box),
    env: {
      GITHUB_TOKEN: TOKEN,
      REPO,
      WECOM_WEBHOOK_URL: WEBHOOK,
      ...env,
    },
    now: () => NOW,
    readFile: (path) => (path === ".github/auto-loop/config.json" ? box.configText : null),
    readSpecs: () => files,
    warn: (message) => warnings.push(message),
  };
}

export function workflowDispatches(box: Auto09World, workflowFile: string): Recorded[] {
  return box.recorded.filter((call) => call.method === "POST" && call.url.endsWith(`/actions/workflows/${workflowFile}/dispatches`));
}

export function timerDispatches(box: Auto09World): Recorded[] {
  return workflowDispatches(box, "auto-loop-retry-timer.yml");
}

export function issuePatches(box: Auto09World): Recorded[] {
  return box.recorded.filter((call) => call.method === "PATCH" && call.url.includes("/issues/"));
}

export function wecomPosts(box: Auto09World): Recorded[] {
  return box.recorded.filter((call) => call.method === "POST" && call.url === WEBHOOK);
}

export function writeRequests(box: Auto09World): Recorded[] {
  return box.recorded.filter(
    (call) =>
      (call.method === "PATCH" || call.method === "POST") &&
      (call.url.includes("api.github.com") || call.url === WEBHOOK),
  );
}

export function boardIssueOf(box: Auto09World): Issue | undefined {
  return box.issues.find((issue) => issue.state === "open" && issue.labels.some((label) => label.name === BOARD_LABEL));
}

export function minutesAgo(nowIso: string, minutes: number): string {
  return new Date(new Date(nowIso).getTime() - minutes * 60_000).toISOString();
}

export function parseSpecDeps(spec: SpecInfo, implementedIds: ReadonlySet<string>): string[] {
  return spec.deps.filter((dep) => !implementedIds.has(dep));
}