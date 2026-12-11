import { decodeState, renderIssueBody, type LoopState } from "../../.github/scripts/auto-loop/logic.ts";
import { type DispatchIO, type SpecFile } from "../../.github/scripts/auto-loop/dispatch.ts";

export const REPO = "example/lumi";
export const OWNER = "example";
export const KEY = "crsr_test_key_value";
export const TOKEN = "ghp_test_token_value";
export const NOW = "2026-12-11T15:00:00.000Z";
export const MAIN_SHA = "f".repeat(40);
export const ENV_SHA = "e".repeat(40);
export const R1 = "specs/M0-02-search-tools.md";
export const R2 = "specs/M9-01-two-step.md";

type Issue = {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: { name: string }[];
};

type Pull = {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  body: string;
  files: { filename: string }[];
};

type Recorded = { method: string; url: string; body?: string };

export type Auto07World = {
  issues: Issue[];
  pulls: Pull[];
  labels: Set<string>;
  comments: { number: number; body: string }[];
  recorded: Recorded[];
  nextIssue: number;
  cursorCreate: { status: number; body: unknown };
  cursorRun: { status: number; body: unknown };
  compare: { status: number; body: unknown };
  mainRefStatus: number;
  mainRefBody: unknown;
  mainRefThrow: boolean;
  issuesListStatus: number;
  issuesListThrow: boolean;
  timerDispatchStatus: number;
  timerDispatchThrow: boolean;
};

export function world(): Auto07World {
  return {
    issues: [],
    pulls: [],
    labels: new Set(),
    comments: [],
    recorded: [],
    nextIssue: 1,
    cursorCreate: {
      status: 201,
      body: { agent: { id: "bc-1", latestRunId: "run-1" }, run: { id: "run-1", status: "CREATING" } },
    },
    cursorRun: { status: 200, body: { id: "run-1", status: "RUNNING", result: "SENTINEL_MODEL_TEXT" } },
    compare: { status: 200, body: { ahead_by: 2, status: "ahead" } },
    mainRefStatus: 200,
    mainRefBody: { object: { sha: MAIN_SHA } },
    mainRefThrow: false,
    issuesListStatus: 200,
    issuesListThrow: false,
    timerDispatchStatus: 204,
    timerDispatchThrow: false,
  };
}

export function loop(path: string, patch: Partial<LoopState> = {}): LoopState {
  return {
    version: 1,
    spec: path,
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

function header(options: { risk?: string; dispatch?: string; model?: string }): string {
  const lines = ["# t", "- 状态:已冻结(G3)", `- 风险等级:${options.risk ?? "R1"}`, "- 依赖的前置 spec:无"];
  if (options.dispatch !== undefined) lines.push(`- 派活方式:${options.dispatch}`);
  if (options.model !== undefined) lines.push(`- 推荐模型:${options.model}`);
  return lines.join("\n");
}

export function specFile(path: string, options: { risk?: string; dispatch?: string; model?: string } = {}): SpecFile {
  return {
    path,
    text: `${header(options)}\n\n## 1. 背景\nSENTINEL_SPEC_BODY\n`,
  };
}

export function issueFrom(state: LoopState, number = 1): Issue {
  return {
    number,
    title: `[auto-loop] ${state.spec}`,
    body: renderIssueBody(state),
    state: "open",
    labels: [{ name: "auto-loop" }],
  };
}

function json(status: number, payload: unknown): Response {
  return new Response(payload === undefined ? null : JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fakeFetch(box: Auto07World): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    box.recorded.push({ method, url, body });
    const parsed = new URL(url);
    if (parsed.hostname === "api.cursor.com") {
      if (method === "POST" && parsed.pathname === "/v1/agents") return json(box.cursorCreate.status, box.cursorCreate.body);
      if (method === "GET" && /^\/v1\/agents\/[^/]+\/runs\/[^/]+$/.test(parsed.pathname)) return json(box.cursorRun.status, box.cursorRun.body);
      return json(404, { error: { message: "SENTINEL_MODEL_TEXT" } });
    }
    if (parsed.hostname !== "api.github.com") return json(599, { error: "off-host" });
    const path = parsed.pathname;
    if (path === `/repos/${REPO}/git/ref/heads/main` && method === "GET") {
      if (box.mainRefThrow) throw new Error("main ref network error");
      return json(box.mainRefStatus, box.mainRefStatus >= 200 && box.mainRefStatus < 300 ? box.mainRefBody : { message: "failed" });
    }
    if (path.endsWith("/actions/workflows/auto-loop-retry-timer.yml/dispatches") && method === "POST") {
      if (box.timerDispatchThrow) throw new Error("timer dispatch network error");
      return json(box.timerDispatchStatus, box.timerDispatchStatus >= 200 && box.timerDispatchStatus < 300 ? {} : { message: "error" });
    }
    if (path.includes("/compare/")) return json(box.compare.status, box.compare.body);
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
      if (box.issuesListThrow) throw new Error("issues list network error");
      if (box.issuesListStatus >= 400) return json(box.issuesListStatus, { message: "auth" });
      return json(200, box.issues);
    }
    if (path === `/repos/${REPO}/issues` && method === "POST") {
      const payload = JSON.parse(body ?? "{}") as { title: string; body: string; labels: string[] };
      const created: Issue = {
        number: box.nextIssue,
        title: payload.title,
        body: payload.body,
        state: "open",
        labels: payload.labels.map((name) => ({ name })),
      };
      box.nextIssue += 1;
      box.issues.push(created);
      return json(201, created);
    }
    const issuePatch = new RegExp(`^/repos/${REPO}/issues/(\\d+)$`).exec(path);
    if (issuePatch && method === "PATCH") {
      const number = Number(issuePatch[1]);
      const issue = box.issues.find((item) => item.number === number);
      if (!issue) return json(404, {});
      const payload = JSON.parse(body ?? "{}") as { body?: string; state?: "open" | "closed" };
      if (payload.body !== undefined) issue.body = payload.body;
      if (payload.state) issue.state = payload.state;
      return json(200, issue);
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
    const issueComments = new RegExp(`^/repos/${REPO}/issues/(\\d+)/comments$`).exec(path);
    if (issueComments && method === "GET") {
      const number = Number(issueComments[1]);
      return json(200, box.comments.filter((item) => item.number === number).map((item) => ({ body: item.body })));
    }
    if (issueComments && method === "POST") {
      const number = Number(issueComments[1]);
      const payload = JSON.parse(body ?? "{}") as { body: string };
      box.comments.push({ number, body: payload.body });
      return json(201, { body: payload.body });
    }
    if (path === `/repos/${REPO}/pulls` && method === "GET") return json(200, box.pulls);
    const pullFiles = new RegExp(`^/repos/${REPO}/pulls/(\\d+)/files$`).exec(path);
    if (pullFiles && method === "GET") {
      const pull = box.pulls.find((item) => item.number === Number(pullFiles[1]));
      return json(200, pull?.files ?? []);
    }
    const pullOne = new RegExp(`^/repos/${REPO}/pulls/(\\d+)$`).exec(path);
    if (pullOne && method === "GET") {
      const pull = box.pulls.find((item) => item.number === Number(pullOne[1]));
      return pull ? json(200, pull) : json(404, { message: "missing" });
    }
    if (path.endsWith("/merge") && method === "PUT") return json(500, { message: "merge must not be called" });
    return json(404, { message: "unhandled" });
  };
}

export function io(box: Auto07World, files: readonly SpecFile[], warnings: string[], env: DispatchIO["env"] = {}): DispatchIO {
  return {
    fetch: fakeFetch(box),
    env: {
      CURSOR_API_KEY: KEY,
      GITHUB_TOKEN: TOKEN,
      REPO,
      REPO_OWNER: OWNER,
      CURSOR_MODEL: "fallback-model",
      CURSOR_TEST_MODEL: "test-model",
      ...env,
    },
    now: () => NOW,
    readSpecs: () => files,
    warn: (message) => warnings.push(message),
  };
}

export function stateOf(issue: Issue | undefined): LoopState {
  const decoded = decodeState(issue?.body ?? "");
  if (!decoded.ok) throw new Error(decoded.error);
  return decoded.state;
}

export function cursorBodies(
  box: Auto07World,
): { model?: { id?: string }; repos?: { startingRef?: string }[]; autoCreatePR?: boolean }[] {
  return box.recorded
    .filter((call) => call.method === "POST" && call.url === "https://api.cursor.com/v1/agents")
    .map((call) => JSON.parse(call.body ?? "null") as { model?: { id?: string }; repos?: { startingRef?: string }[]; autoCreatePR?: boolean });
}

export function mainRefCalls(box: Auto07World): Recorded[] {
  return box.recorded.filter((call) => call.method === "GET" && call.url.endsWith("/git/ref/heads/main"));
}

export function dispatchPollCalls(box: Auto07World): Recorded[] {
  return box.recorded.filter((call) => call.url.endsWith("/actions/workflows/auto-loop-retry-timer.yml/dispatches"));
}

export function mergeCalls(box: Auto07World): Recorded[] {
  return box.recorded.filter((call) => call.method === "PUT" && call.url.endsWith("/merge"));
}