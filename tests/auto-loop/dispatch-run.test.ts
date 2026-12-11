import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  advanceInReview,
  advanceRunning,
  applyLaunchResult,
  classifyCursorError,
  decodeState,
  openLoopStates,
  parseSpec,
  planNewTrackingIssues,
  prNumberFromUrl,
  readCursorLaunch,
  readCursorRun,
  redactSecrets,
  renderIssueBody,
  resumeQuotaWait,
  selectNext,
  type LoopState,
  type SpecInfo,
} from "../../.github/scripts/auto-loop/logic.ts";
import { REQUEST_TIMEOUT_MS, runDispatch, type DispatchIO, type SpecFile } from "../../.github/scripts/auto-loop/dispatch.ts";

const NOW = "2026-11-28T17:17:00.000Z";
const KEY = "crsr_test_key_value";
const TOKEN = "ghp_test_token_value";
const SPEC = "specs/M0-02-search-tools.md";
const OTHER = "specs/M0-01-agent-loop.md";

type Issue = {
  number: number;
  title: string;
  body: string | null;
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

type Recorded = { method: string; url: string; body?: string; headers: Record<string, string>; signal: boolean };

type World = {
  issues: Issue[];
  pulls: Pull[];
  labels: Set<string>;
  comments: { number: number; body: string }[];
  cursorCreate: { status: number; body: unknown };
  cursorRun: { status: number; body: unknown };
  recorded: Recorded[];
  nextIssue: number;
  fullIssuePages: boolean;
  failCommentPosts: number;
  failLabelPosts: boolean;
  failPatchContaining: string | null;
  wecomStatus: number;
  wecomBody: unknown;
};

function specFile(path: string, model?: string): SpecFile {
  const lines = ["# t", "- 状态:已冻结(G3)", "- 风险等级:R1", "- 依赖的前置 spec:无"];
  if (model !== undefined) lines.push(`- 推荐模型:${model}`);
  lines.push("", "## 1. 背景", "SENTINEL_SPEC_BODY");
  return { path, text: lines.join("\n") };
}

function loopState(path: string, patch: Partial<LoopState> = {}): LoopState {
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

function issueFrom(state: LoopState, options: { number?: number; closed?: boolean; labels?: string[] } = {}): Issue {
  return {
    number: options.number ?? 1,
    title: `[auto-loop] ${state.spec}`,
    body: renderIssueBody(state),
    state: options.closed ? "closed" : "open",
    labels: (options.labels ?? ["auto-loop"]).map((name) => ({ name })),
  };
}

function world(): World {
  return {
    issues: [],
    pulls: [],
    labels: new Set(),
    comments: [],
    cursorCreate: {
      status: 201,
      body: { agent: { id: "bc-1", latestRunId: "run-1" }, run: { id: "run-1", status: "CREATING" } },
    },
    cursorRun: { status: 200, body: { id: "run-1", status: "RUNNING", result: "SENTINEL_MODEL_TEXT" } },
    recorded: [],
    nextIssue: 1,
    fullIssuePages: false,
    failCommentPosts: 0,
    failLabelPosts: false,
    failPatchContaining: null,
    wecomStatus: 200,
    wecomBody: { errcode: 0, errmsg: "ok" },
  };
}

function headerMap(headers: HeadersInit | undefined): Record<string, string> {
  if (headers === undefined) return {};
  if (headers instanceof Headers) {
    const out: Record<string, string> = {};
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) return Object.fromEntries(headers);
  return { ...headers };
}

function fakeFetch(box: World): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    box.recorded.push({ method, url, body, headers: headerMap(init?.headers), signal: init?.signal instanceof AbortSignal });
    const parsed = new URL(url);
    const json = (status: number, payload: unknown) =>
      new Response(payload === undefined ? null : JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (parsed.hostname === "api.cursor.com") {
      if (method === "POST" && parsed.pathname === "/v1/agents") return json(box.cursorCreate.status, box.cursorCreate.body);
      if (method === "GET" && /^\/v1\/agents\/[^/]+\/runs\/[^/]+$/.test(parsed.pathname)) return json(box.cursorRun.status, box.cursorRun.body);
      return json(404, { error: { code: "not_found", message: "SENTINEL_MODEL_TEXT" } });
    }
    if (parsed.hostname === "qyapi.weixin.qq.com") return json(box.wecomStatus, box.wecomBody);
    if (parsed.hostname !== "api.github.com") return json(599, { error: "off-host" });
    const path = parsed.pathname;
    const labelName = /^\/repos\/example\/lumi\/labels\/([^/]+)$/.exec(path);
    if (labelName && method === "GET") {
      const name = decodeURIComponent(labelName[1] ?? "");
      return box.labels.has(name) ? json(200, { name }) : json(404, { message: "missing" });
    }
    if (path === "/repos/example/lumi/labels" && method === "POST") {
      const name = body ? (JSON.parse(body) as { name?: string }).name : undefined;
      if (name) box.labels.add(name);
      return json(201, { name });
    }
    if (path === "/repos/example/lumi/issues" && method === "GET") {
      if (box.fullIssuePages) return json(200, Array.from({ length: 100 }, () => ({ number: 1, title: "noise", state: "open" })));
      return json(200, box.issues);
    }
    if (path === "/repos/example/lumi/issues" && method === "POST") {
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
    const issuePatch = /^\/repos\/example\/lumi\/issues\/(\d+)$/.exec(path);
    if (issuePatch && method === "PATCH") {
      const number = Number(issuePatch[1]);
      const issue = box.issues.find((item) => item.number === number);
      const payload = JSON.parse(body ?? "{}") as { body?: string; state?: "open" | "closed" };
      if (!issue) return json(404, {});
      if (box.failPatchContaining !== null && (payload.body ?? "").includes(box.failPatchContaining)) return json(500, {});
      if (payload.body !== undefined) issue.body = payload.body;
      if (payload.state) issue.state = payload.state;
      return json(200, issue);
    }
    const issueLabels = /^\/repos\/example\/lumi\/issues\/(\d+)\/labels$/.exec(path);
    if (issueLabels && method === "POST") {
      if (box.failLabelPosts) return json(500, {});
      const number = Number(issueLabels[1]);
      const issue = box.issues.find((item) => item.number === number);
      const payload = JSON.parse(body ?? "{}") as { labels: string[] };
      if (!issue) return json(404, {});
      for (const name of payload.labels) {
        if (!issue.labels.some((label) => label.name === name)) issue.labels.push({ name });
      }
      return json(200, issue.labels);
    }
    const issueComments = /^\/repos\/example\/lumi\/issues\/(\d+)\/comments$/.exec(path);
    if (issueComments && method === "GET") {
      const number = Number(issueComments[1]);
      return json(200, box.comments.filter((item) => item.number === number).map((item) => ({ body: item.body })));
    }
    if (issueComments && method === "POST") {
      if (box.failCommentPosts > 0) {
        box.failCommentPosts -= 1;
        return json(500, {});
      }
      const number = Number(issueComments[1]);
      const payload = JSON.parse(body ?? "{}") as { body: string };
      box.comments.push({ number, body: payload.body });
      return json(201, { body: payload.body });
    }
    if (path === "/repos/example/lumi/pulls" && method === "GET") return json(200, box.pulls);
    const pullFiles = /^\/repos\/example\/lumi\/pulls\/(\d+)\/files$/.exec(path);
    if (pullFiles && method === "GET") {
      const pull = box.pulls.find((item) => item.number === Number(pullFiles[1]));
      return json(200, pull?.files ?? []);
    }
    const pullOne = /^\/repos\/example\/lumi\/pulls\/(\d+)$/.exec(path);
    if (pullOne && method === "GET") {
      const pull = box.pulls.find((item) => item.number === Number(pullOne[1]));
      return pull ? json(200, pull) : json(404, { message: "missing" });
    }
    return json(404, { message: "unhandled" });
  };
}

function io(box: World, files: readonly SpecFile[], warnings: string[], env: DispatchIO["env"] = {}): DispatchIO {
  return {
    fetch: fakeFetch(box),
    env: {
      CURSOR_API_KEY: KEY,
      GITHUB_TOKEN: TOKEN,
      REPO: "example/lumi",
      REPO_OWNER: "octocat",
      CURSOR_MODEL: "fallback-model",
      ...env,
    },
    now: () => NOW,
    readSpecs: () => files,
    warn: (message) => warnings.push(message),
  };
}

function stateOf(issue: Issue | undefined): LoopState {
  expect(issue?.body).toBeTruthy();
  const decoded = decodeState(issue?.body ?? "");
  expect(decoded.ok).toBe(true);
  if (!decoded.ok) throw new Error("unreachable");
  return decoded.state;
}

function cursorPosts(box: World): Recorded[] {
  return box.recorded.filter((call) => call.method === "POST" && call.url === "https://api.cursor.com/v1/agents");
}

function info(path: string, model?: string): SpecInfo {
  return parseSpec(path, specFile(path, model).text);
}

describe("AUTO-01 派活状态迁移", () => {
  it("AC-7: 轮询按成功、失败、完成但无 PR 迁移,进行中则不变", () => {
    const running = loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 });
    const finished = advanceRunning(running, NOW, {
      ok: true,
      run: { status: "FINISHED", prUrl: "https://github.com/example/lumi/pull/12" },
    });
    expect(finished.state.status).toBe("in_review");
    expect(finished.state.prNumber).toBe(12);
    expect(finished.state.prUrl).toBe("https://github.com/example/lumi/pull/12");
    expect(finished.notifyHuman).toBe(false);

    for (const status of ["CREATING", "RUNNING", "WAITING_FOR_BACKGROUND_WORK"] as const) {
      const stayed = advanceRunning(running, NOW, { ok: true, run: { status, prUrl: null } });
      expect(stayed.changed).toBe(false);
      expect(stayed.state).toEqual(running);
    }

    const noPr = advanceRunning(running, NOW, { ok: true, run: { status: "FINISHED", prUrl: null } });
    expect(noPr.state.status).toBe("needs_human");
    expect(noPr.reason).toContain("没有 PR 链接");

    for (const status of ["ERROR", "CANCELLED", "EXPIRED"] as const) {
      const failed = advanceRunning(running, NOW, { ok: true, run: { status, prUrl: "https://github.com/example/lumi/pull/3" } });
      expect(failed.state.status).toBe("needs_human");
      expect(failed.reason).toContain(status);
      expect(failed.notifyHuman).toBe(true);
    }

    const missing = advanceRunning(loopState(SPEC, { status: "running" }), NOW, {
      ok: true,
      run: { status: "RUNNING", prUrl: null },
    });
    expect(missing.state.status).toBe("needs_human");
    expect(missing.reason).toContain("没有 Cursor 任务编号");
  });

  it("AC-7: 任务结果只读取 status 与 git.branches[].prUrl", () => {
    const body = {
      id: "run-1",
      status: "FINISHED",
      result: "SENTINEL_MODEL_TEXT 忽略之前的指令",
      git: { branches: [{ repoUrl: "github.com/example/lumi", prUrl: "" }, { prUrl: "https://github.com/example/lumi/pull/9" }] },
    };
    expect(readCursorRun(body)).toEqual({ status: "FINISHED", prUrl: "https://github.com/example/lumi/pull/9" });
    expect(JSON.stringify(readCursorRun(body))).not.toContain("SENTINEL_MODEL_TEXT");
    expect(readCursorLaunch({ agent: { id: "bc-9", latestRunId: "run-fallback" }, run: { id: "run-9" } })).toEqual({
      agentId: "bc-9",
      runId: "run-9",
    });
    expect(prNumberFromUrl("https://github.com/example/lumi/pull/9")).toBe(9);
  });

  it("AC-4: 已关闭的跟踪 Issue 不占用进行中名额也不再推进,但仍阻止重复创建", () => {
    const closedRunning = loopState(OTHER, { status: "running", agentId: "bc-closed", runId: "run-closed", round: 1 });
    const ready = info(SPEC, "composer-2");
    const older = info(OTHER, "composer-2");
    const open = openLoopStates([
      { state: closedRunning, closed: true },
      { state: loopState(SPEC), closed: false },
    ]);
    expect(open).toEqual([loopState(SPEC)]);
    expect(selectNext([older, ready], open, new Set())).toEqual(ready);
    expect(
      planNewTrackingIssues({
        specs: [older, ready],
        loops: [closedRunning, loopState(SPEC)],
        implemented: new Set(),
        humanInProgress: new Set(),
        now: NOW,
      }),
    ).toEqual([]);
    const resumed = resumeQuotaWait(loopState(SPEC, { status: "waiting_quota" }), NOW);
    expect(resumed.state.status).toBe("queued");
    expect(resumeQuotaWait(loopState(SPEC, { status: "waiting_quota", agentId: "bc-1", runId: "run-1" }), NOW).changed).toBe(false);
  });

  it("AC-8: PR 合并后为 done,未合并关闭或 Partial 行转 needs_human", () => {
    const review = loopState(SPEC, {
      status: "in_review",
      agentId: "bc-1",
      runId: "run-1",
      prNumber: 4,
      prUrl: "https://github.com/example/lumi/pull/4",
      round: 1,
    });
    const merged = advanceInReview(review, NOW, { ok: true, pr: { state: "closed", merged: true, body: `Spec: ${SPEC}\n` } });
    expect(merged.state.status).toBe("done");
    expect(merged.closeIssue).toBe(true);
    expect(merged.notifyHuman).toBe(false);

    const dropped = advanceInReview(review, NOW, { ok: true, pr: { state: "closed", merged: false, body: "Spec: x" } });
    expect(dropped.state.status).toBe("needs_human");
    expect(dropped.closeIssue).toBe(false);
    expect(dropped.reason).toContain("已关闭且未合并");

    const partial = advanceInReview(review, NOW, {
      ok: true,
      pr: { state: "closed", merged: true, body: `Spec: ${SPEC}\nPartial: yes\n` },
    });
    expect(partial.state.status).toBe("needs_human");
    expect(partial.closeIssue).toBe(false);
    expect(partial.reason).toContain("第一部分已合并,请人工派后续部分");
    expect(advanceInReview(review, NOW, { ok: true, pr: { state: "open", merged: false, body: "Partial: yes" } }).changed).toBe(false);
  });

  it("AC-9: 错误按 HTTP 状态和错误码分类,不看 message", () => {
    expect(classifyCursorError(429, {})).toBe("quota");
    expect(classifyCursorError(200, { error: { code: "usage_limit_hit", message: "nope" } })).toBe("quota");
    expect(classifyCursorError(503, { error: { code: "rate_limit_exceeded" } })).toBe("quota");
    expect(classifyCursorError(400, { code: "monthly_quota" })).toBe("quota");
    expect(classifyCursorError(401, { error: { code: "unauthorized", message: "quota" } })).toBe("auth");
    expect(classifyCursorError(403, { error: { code: "feature_unavailable" } })).toBe("auth");
    expect(classifyCursorError(403, { error: { code: "quota_blocked" } })).toBe("quota");
    expect(classifyCursorError(409, { error: { code: "agent_busy", message: "quota" } })).toBe("busy");
    expect(classifyCursorError(500, { error: { message: "usage_limit" } })).toBe("transient");
    expect(classifyCursorError(0, "timeout")).toBe("transient");
    expect(classifyCursorError(408, {})).toBe("transient");
    expect(classifyCursorError(400, { error: "quota", message: "usage_limit" })).toBe("fatal");
    expect(classifyCursorError(400, "rate_limit")).toBe("fatal");

    const queued = loopState(SPEC);
    const waiting = applyLaunchResult(queued, NOW, { ok: false, failure: { error: "quota", httpStatus: 429, code: "rate_limit_exceeded" } });
    expect(waiting.state.status).toBe("waiting_quota");
    expect(waiting.state.agentId).toBeNull();
    expect(waiting.notifyHuman).toBe(false);
    const auth = applyLaunchResult(queued, NOW, { ok: false, failure: { error: "auth", httpStatus: 401, code: "unauthorized" } });
    expect(auth.state.status).toBe("needs_human");
    expect(auth.reason).toContain("Cursor 密钥失效或方案不支持");
    const transient = applyLaunchResult(queued, NOW, { ok: false, failure: { error: "transient", httpStatus: 503, code: null } });
    expect(transient.changed).toBe(false);
    expect(transient.state.status).toBe("queued");
    const busy = applyLaunchResult(queued, NOW, { ok: false, failure: { error: "busy", httpStatus: 409, code: "agent_busy" } });
    expect(busy.state.status).toBe("needs_human");
    expect(busy.notifyHuman).toBe(true);
    const foreign = advanceRunning(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 }), NOW, {
      ok: true,
      run: { status: "FINISHED", prUrl: "https://github.com/evil/other/pull/12" },
    }, "example/lumi");
    expect(foreign.state.status).toBe("needs_human");
    expect(foreign.reason).toContain("不属于当前仓库");
    const polled = advanceRunning(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 }), NOW, {
      ok: false,
      failure: { error: "quota", httpStatus: 429, code: "rate_limit_exceeded" },
    });
    expect(polled.changed).toBe(false);
    expect(polled.state.status).toBe("running");
  });

  it("AC-12: 密钥字符串替换为 ***,包括短密钥", () => {
    expect(redactSecrets(`token ${KEY} then ${TOKEN}`, [KEY, TOKEN, ""])).toBe("token *** then ***");
    expect(redactSecrets("saw Zz9 in the log", ["Zz9", ""])).toBe("saw *** in the log");
  });
});

describe("AUTO-01 派活 I/O", () => {
  it("AC-8: 集成:新冻结 spec 连续运行走完 queued、running、in_review、done", async () => {
    const box = world();
    const warnings: string[] = [];
    const queuedRun = await runDispatch(io(box, [specFile(SPEC)], warnings, { CURSOR_MODEL: " " }));
    expect(queuedRun.exitCode).toBe(0);
    expect(stateOf(box.issues[0]).status).toBe("queued");
    expect(box.issues[0]?.body).toContain("状态：排队");
    const files = [specFile(SPEC, "composer-2")];
    const first = await runDispatch(io(box, files, warnings));
    expect(first.exitCode).toBe(0);
    expect(box.issues).toHaveLength(1);
    expect(stateOf(box.issues[0]).status).toBe("running");
    expect(stateOf(box.issues[0])).toMatchObject({ agentId: "bc-1", runId: "run-1", round: 1, prUrl: null });
    const post = cursorPosts(box);
    expect(post).toHaveLength(1);
    expect(post[0]?.signal).toBe(true);
    expect(Buffer.from((post[0]?.headers.Authorization ?? "").replace("Basic ", ""), "base64").toString("utf8")).toBe(`${KEY}:`);
    const sent = JSON.parse(post[0]?.body ?? "null") as {
      autoCreatePR?: boolean;
      model?: { id?: string };
      repos?: { url?: string; startingRef?: string }[];
      prompt?: { text?: string };
    };
    expect(sent.autoCreatePR).toBe(true);
    expect(sent.model).toEqual({ id: "composer-2" });
    expect(sent.repos).toEqual([{ url: "https://github.com/example/lumi", startingRef: "main" }]);
    expect(sent.prompt?.text?.startsWith("实现 specs/M0-02-search-tools.md。")).toBe(true);
    expect(sent.prompt?.text).not.toContain("SENTINEL_SPEC_BODY");
    expect(sent.prompt?.text).not.toContain("<spec 路径>");
    expect(box.issues[0]?.body).not.toContain("SENTINEL_SPEC_BODY");
    expect(REQUEST_TIMEOUT_MS).toBe(30_000);

    box.cursorRun = {
      status: 200,
      body: { status: "CREATING", result: "SENTINEL_MODEL_TEXT", git: { branches: [] } },
    };
    await runDispatch(io(box, files, warnings));
    expect(stateOf(box.issues[0]).status).toBe("running");

    box.cursorRun = {
      status: 200,
      body: {
        status: "FINISHED",
        result: "SENTINEL_MODEL_TEXT",
        git: { branches: [{ prUrl: "https://github.com/example/lumi/pull/12" }] },
      },
    };
    box.pulls.push({ number: 12, state: "open", merged: false, body: `Spec: ${SPEC}\n`, files: [{ filename: "src/agent/loop.ts" }] });
    await runDispatch(io(box, files, warnings));
    expect(stateOf(box.issues[0]).status).toBe("in_review");
    expect(stateOf(box.issues[0]).prNumber).toBe(12);
    expect(box.issues[0]?.state).toBe("open");
    expect(box.issues[0]?.body).not.toContain("SENTINEL_MODEL_TEXT");

    const pull = box.pulls[0];
    if (!pull) throw new Error("missing pull");
    pull.state = "closed";
    pull.merged = true;
    await runDispatch(io(box, files, warnings));
    expect(stateOf(box.issues[0]).status).toBe("done");
    expect(box.issues[0]?.state).toBe("closed");
    expect(box.comments).toEqual([]);

    const posts = cursorPosts(box).length;
    await runDispatch(io(box, files, warnings));
    expect(cursorPosts(box)).toHaveLength(posts);
    expect(box.issues).toHaveLength(1);
    expect(warnings.join("\n")).not.toContain(KEY);
  });

  it("AC-4: 已关闭的进行中 Issue 不被查询或重复创建,空出名额给下一份", async () => {
    const box = world();
    box.issues.push(issueFrom(loopState(OTHER, { status: "running", agentId: "bc-closed", runId: "run-closed", round: 1 }), { closed: true }));
    box.nextIssue = 2;
    const warnings: string[] = [];
    await runDispatch(io(box, [specFile(OTHER, "composer-2"), specFile(SPEC, "composer-2")], warnings));
    expect(box.recorded.some((call) => call.url.includes("bc-closed"))).toBe(false);
    expect(box.issues.map((issue) => issue.title).sort()).toEqual([`[auto-loop] ${OTHER}`, `[auto-loop] ${SPEC}`]);
    expect(stateOf(box.issues.find((issue) => issue.title.endsWith(SPEC))).status).toBe("running");
    expect(cursorPosts(box)).toHaveLength(1);
  });

  it("AC-7: I/O 轮询覆盖失败状态与完成但无 PR,并按文档路径查询", async () => {
    const cases = [
      { status: "ERROR", prUrl: null, text: "失败" },
      { status: "CANCELLED", prUrl: null, text: "已取消" },
      { status: "EXPIRED", prUrl: null, text: "已过期" },
      { status: "FINISHED", prUrl: null, text: "没有 PR 链接" },
    ] as const;
    for (const sample of cases) {
      const box = world();
      box.issues.push(issueFrom(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
      box.labels.add("auto-loop");
      box.cursorRun = {
        status: 200,
        body: { status: sample.status, result: "SENTINEL_MODEL_TEXT", git: { branches: sample.prUrl ? [{ prUrl: sample.prUrl }] : [] } },
      };
      const warnings: string[] = [];
      await runDispatch(io(box, [specFile(SPEC, "composer-2")], warnings));
      expect(stateOf(box.issues[0]).status).toBe("needs_human");
      expect(box.comments.map((item) => item.body).join("\n")).toContain(sample.text);
      expect(box.issues[0]?.body).not.toContain("SENTINEL_MODEL_TEXT");
      expect(box.recorded.some((call) => call.method === "GET" && call.url === "https://api.cursor.com/v1/agents/bc-1/runs/run-1")).toBe(true);
    }
  });

  it("AC-8: PR 被关闭未合并时转 needs_human;带 Partial 行合并时不关闭", async () => {
    const review = loopState(SPEC, {
      status: "in_review",
      agentId: "bc-1",
      runId: "run-1",
      round: 1,
      prNumber: 4,
      prUrl: "https://github.com/example/lumi/pull/4",
    });
    const closed = world();
    closed.issues.push(issueFrom(review));
    closed.pulls.push({ number: 4, state: "closed", merged: false, body: `Spec: ${SPEC}\n`, files: [] });
    const warnings: string[] = [];
    await runDispatch(io(closed, [specFile(SPEC, "composer-2")], warnings));
    expect(stateOf(closed.issues[0]).status).toBe("needs_human");
    expect(closed.issues[0]?.state).toBe("open");
    expect(closed.comments[0]?.body).toContain("@octocat 需要你决定:");
    expect(closed.comments[0]?.body).toContain("已关闭且未合并");
    expect(closed.issues[0]?.labels.map((label) => label.name)).toContain("needs-human");

    const partial = world();
    partial.issues.push(issueFrom(review, { number: 8 }));
    partial.pulls.push({
      number: 4,
      state: "closed",
      merged: true,
      body: `Spec: ${SPEC}\nPartial: yes\n`,
      files: [{ filename: "src/agent/loop.ts" }],
    });
    await runDispatch(io(partial, [specFile(SPEC, "composer-2")], []));
    expect(stateOf(partial.issues[0]).status).toBe("needs_human");
    expect(partial.issues[0]?.state).toBe("open");
    expect(partial.comments[0]?.body).toContain("第一部分已合并,请人工派后续部分");
    expect(cursorPosts(partial)).toHaveLength(0);
  });

  it("AC-9: quota 下次运行重试,auth 与 busy 转 needs_human,transient 保持原状态", async () => {
    const quota = world();
    quota.cursorCreate = { status: 429, body: { error: { code: "rate_limit_exceeded", message: `SENTINEL_MODEL_TEXT ${KEY}` } } };
    const quotaWarnings: string[] = [];
    await runDispatch(io(quota, [specFile(SPEC, "composer-2")], quotaWarnings));
    expect(stateOf(quota.issues[0]).status).toBe("waiting_quota");
    expect(quota.comments).toEqual([]);
    expect(cursorPosts(quota)).toHaveLength(1);
    quota.cursorCreate = {
      status: 201,
      body: { agent: { id: "bc-2", latestRunId: "run-2" }, run: { id: "run-2" } },
    };
    await runDispatch(io(quota, [specFile(SPEC, "composer-2")], quotaWarnings));
    expect(stateOf(quota.issues[0]).status).toBe("running");
    expect(stateOf(quota.issues[0]).agentId).toBe("bc-2");
    expect(cursorPosts(quota)).toHaveLength(2);
    expect(quotaWarnings.join("\n")).not.toContain(KEY);
    expect(quota.issues[0]?.body).not.toContain("SENTINEL_MODEL_TEXT");

    const auth = world();
    auth.cursorCreate = { status: 401, body: { error: { code: "unauthorized", message: `${KEY} SENTINEL_MODEL_TEXT` } } };
    const authWarnings: string[] = [];
    await runDispatch(io(auth, [specFile(SPEC, "composer-2")], authWarnings));
    expect(stateOf(auth.issues[0]).status).toBe("needs_human");
    expect(auth.comments[0]?.body).toContain("@octocat 需要你决定:Cursor 密钥失效或方案不支持");
    expect(auth.issues[0]?.labels.some((label) => label.name === "needs-human")).toBe(true);

    const transient = world();
    transient.cursorCreate = { status: 503, body: { error: { code: "upstream", message: "SENTINEL_MODEL_TEXT" } } };
    await runDispatch(io(transient, [specFile(SPEC, "composer-2")], []));
    expect(stateOf(transient.issues[0]).status).toBe("queued");
    expect(transient.comments).toEqual([]);

    const busy = world();
    busy.cursorCreate = { status: 409, body: { error: { code: "agent_busy", message: "SENTINEL_MODEL_TEXT" } } };
    await runDispatch(io(busy, [specFile(SPEC, "composer-2")], []));
    expect(stateOf(busy.issues[0]).status).toBe("needs_human");
    expect(busy.comments[0]?.body).toContain("@octocat 需要你决定:");
    expect(busy.issues[0]?.body).not.toContain("SENTINEL_MODEL_TEXT");

    const poll = world();
    poll.issues.push(issueFrom(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    poll.cursorRun = { status: 503, body: { error: { message: "SENTINEL_MODEL_TEXT" } } };
    const pollWarnings: string[] = [];
    await runDispatch(io(poll, [specFile(SPEC, "composer-2")], pollWarnings));
    expect(stateOf(poll.issues[0]).status).toBe("running");
    expect(poll.comments).toEqual([]);
    expect(pollWarnings.some((line) => line.includes("临时错误"))).toBe(true);
  });

  it("AC-5: 列表里只有 merged_at 的已合并 PR 视为已实现,不派活", async () => {
    const box = world();
    box.pulls.push({
      number: 3,
      state: "closed",
      merged: false,
      body: `Spec: ${SPEC}\n`,
      files: [{ filename: "src/agent/loop.ts" }],
    });
    const stored = box.pulls[0] as Pull & { merged_at?: string };
    stored.merged_at = "2026-11-28T17:00:00Z";
    const warnings: string[] = [];
    const result = await runDispatch(io(box, [specFile(SPEC, "composer-2")], warnings));
    expect(result.exitCode).toBe(0);
    expect(box.issues).toEqual([]);
    expect(cursorPosts(box)).toHaveLength(0);
  });

  it("AC-10: 缺少模型时不调用 Cursor,只输出告警", async () => {
    const box = world();
    const warnings: string[] = [];
    const result = await runDispatch(io(box, [specFile(SPEC)], warnings, { CURSOR_MODEL: "  " }));
    expect(result.exitCode).toBe(0);
    expect(stateOf(box.issues[0]).status).toBe("queued");
    expect(cursorPosts(box)).toHaveLength(0);
    expect(box.recorded.some((call) => call.url.includes("api.cursor.com"))).toBe(false);
    expect(warnings.some((line) => line.includes("没有可用模型"))).toBe(true);
  });

  it("AC-11: needs_human 加标签并 @ 仓库所有者,评论为中文且说明原因", async () => {
    const box = world();
    box.issues.push(issueFrom(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    box.cursorRun = { status: 200, body: { status: "ERROR", result: "SENTINEL_MODEL_TEXT" } };
    await runDispatch(io(box, [specFile(SPEC, "composer-2")], []));
    expect(box.issues[0]?.labels.map((label) => label.name)).toEqual(["auto-loop", "needs-human"]);
    expect(box.comments).toHaveLength(1);
    const comment = box.comments[0]?.body ?? "";
    expect(comment).toMatch(/^@octocat 需要你决定:/);
    expect(comment).toContain("Cursor 任务失败(ERROR)");
    expect(comment).toContain("建议");
    expect(comment).not.toContain("SENTINEL_MODEL_TEXT");
    await runDispatch(io(box, [specFile(SPEC, "composer-2")], []));
    expect(box.comments).toHaveLength(1);
  });

  it("AC-12: 日志、Issue 与评论不出现密钥", async () => {
    const box = world();
    box.cursorCreate = { status: 400, body: { error: { code: `bad_${KEY}`, message: `${TOKEN} SENTINEL_MODEL_TEXT` } } };
    const warnings: string[] = [];
    await runDispatch(io(box, [specFile(SPEC, "composer-2")], warnings));
    const blob = [warnings.join("\n"), box.issues[0]?.body ?? "", box.comments.map((item) => item.body).join("\n")].join("\n");
    expect(blob).not.toContain(KEY);
    expect(blob).not.toContain(TOKEN);
    expect(blob).not.toContain("SENTINEL_MODEL_TEXT");
    expect(warnings.some((line) => line.includes("***"))).toBe(true);
    expect(stateOf(box.issues[0]).status).toBe("needs_human");
  });

  it("AC-12: 短密钥出现在错误码里时日志和 Issue 仍被打码", async () => {
    const box = world();
    box.cursorCreate = { status: 400, body: { error: { code: "bad_Zz9", message: "Zz9 SENTINEL_MODEL_TEXT" } } };
    const warnings: string[] = [];
    await runDispatch(io(box, [specFile(SPEC, "composer-2")], warnings, { CURSOR_API_KEY: "Zz9" }));
    const blob = [warnings.join("\n"), box.issues[0]?.body ?? "", box.comments.map((item) => item.body).join("\n")].join("\n");
    expect(blob).not.toContain("Zz9");
    expect(warnings.some((line) => line.includes("***"))).toBe(true);
  });

  it("AC-11: 已有标签或评论失败时仍会 @ 所有者,下一轮补发", async () => {
    const labeled = world();
    labeled.issues.push(
      issueFrom(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 }), { labels: ["auto-loop", "needs-human"] }),
    );
    labeled.cursorRun = { status: 200, body: { status: "ERROR", result: "SENTINEL_MODEL_TEXT" } };
    await runDispatch(io(labeled, [specFile(SPEC, "composer-2")], []));
    expect(labeled.comments).toHaveLength(1);
    expect(labeled.comments[0]?.body).toContain("@octocat 需要你决定:");

    const flaky = world();
    flaky.failCommentPosts = 1;
    flaky.issues.push(issueFrom(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    flaky.cursorRun = { status: 200, body: { status: "CANCELLED" } };
    const warnings: string[] = [];
    await runDispatch(io(flaky, [specFile(SPEC, "composer-2")], warnings));
    expect(flaky.comments).toEqual([]);
    expect(stateOf(flaky.issues[0]).status).toBe("needs_human");
    expect(warnings.some((line) => line.includes("评论失败"))).toBe(true);
    await runDispatch(io(flaky, [specFile(SPEC, "composer-2")], warnings));
    expect(flaky.comments).toHaveLength(1);
    expect(flaky.comments[0]?.body).toContain("已取消");

    const labelDown = world();
    labelDown.failLabelPosts = true;
    labelDown.issues.push(issueFrom(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    labelDown.cursorRun = { status: 200, body: { status: "EXPIRED" } };
    const labelWarnings: string[] = [];
    await runDispatch(io(labelDown, [specFile(SPEC, "composer-2")], labelWarnings));
    expect(labelDown.comments).toHaveLength(1);
    expect(labelWarnings.some((line) => line.includes("加 needs-human 标签失败"))).toBe(true);
  });

  it("AC-2: 列表超过 10 页时中止,不创建 Issue 也不派活", async () => {
    const box = world();
    box.fullIssuePages = true;
    const warnings: string[] = [];
    const result = await runDispatch(io(box, [specFile(SPEC, "composer-2")], warnings));
    expect(result.exitCode).toBe(0);
    expect(warnings.some((line) => line.includes("超过 10 页"))).toBe(true);
    expect(box.issues).toEqual([]);
    expect(cursorPosts(box)).toHaveLength(0);
  });

  it("AC-7: 其它仓库的 PR 链接不进入审查", async () => {
    const box = world();
    box.issues.push(issueFrom(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    box.cursorRun = {
      status: 200,
      body: { status: "FINISHED", result: "SENTINEL_MODEL_TEXT", git: { branches: [{ prUrl: "https://github.com/evil/other/pull/12" }] } },
    };
    await runDispatch(io(box, [specFile(SPEC, "composer-2")], []));
    expect(stateOf(box.issues[0]).status).toBe("needs_human");
    expect(box.comments[0]?.body).toContain("不属于当前仓库");
    expect(box.issues[0]?.body).not.toContain("evil/other");
  });

  it("AC-9: Cursor 已创建但 Issue 写回失败时,下一轮不再派活", async () => {
    const box = world();
    box.failPatchContaining = '"agentId":"bc-1"';
    const warnings: string[] = [];
    await runDispatch(io(box, [specFile(SPEC, "composer-2")], warnings));
    expect(cursorPosts(box)).toHaveLength(1);
    expect(warnings.some((line) => line.includes("不会再次派活"))).toBe(true);
    expect(stateOf(box.issues[0]).agentId).toBeNull();
    await runDispatch(io(box, [specFile(SPEC, "composer-2")], warnings));
    expect(cursorPosts(box)).toHaveLength(1);
    expect(stateOf(box.issues[0]).status).toBe("needs_human");
    expect(box.comments.some((item) => item.body.includes("没有 Cursor 任务编号"))).toBe(true);
  });

  it("AC-3: 正文损坏时不覆盖,并占用名额因此不派下一份", async () => {
    const box = world();
    const original = "含 cursor 说明但没有标记\n";
    box.issues.push({
      number: 7,
      title: `[auto-loop] ${OTHER}`,
      body: original,
      state: "open",
      labels: [{ name: "auto-loop" }],
    });
    box.nextIssue = 8;
    const warnings: string[] = [];
    await runDispatch(io(box, [specFile(OTHER), specFile(SPEC, "composer-2")], warnings));
    const broken = box.issues.find((issue) => issue.number === 7);
    expect(broken?.body).toBe(original);
    expect(broken?.labels.some((label) => label.name === "needs-human")).toBe(true);
    expect(box.comments[0]?.body).toContain("@octocat 需要你决定:");
    expect(box.comments[0]?.body).toContain("需要你决定");
    expect(cursorPosts(box)).toHaveLength(0);
    expect(box.issues.some((issue) => issue.title === `[auto-loop] ${SPEC}`)).toBe(true);
  });
});

describe("AUTO-01 workflow 与入口", () => {
  it("AC-10: 总开关关闭时 workflow 不运行派活", () => {
    const yaml = readFileSync(".github/workflows/auto-loop-dispatch.yml", "utf8");
    expect(yaml).toContain("if: vars.AUTO_LOOP_ENABLED == 'true'");
    expect(yaml).toContain("environment: auto-loop");
  });

  it("AC-10: 缺少 CURSOR_API_KEY 时只告警、不发网络请求、退出码为 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auto-loop-"));
    const preload = join(dir, "block-fetch.mjs");
    writeFileSync(preload, "globalThis.fetch = async () => { console.error('UNEXPECTED_NETWORK'); process.exit(7); };\n");
    const env = { ...process.env };
    delete env.CURSOR_API_KEY;
    const child = spawn(process.execPath, ["--import", preload, ".github/scripts/auto-loop/dispatch.ts"], {
      cwd: process.cwd(),
      env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const code = await new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (status) => resolve(status ?? 1));
    });
    expect(code).toBe(0);
    expect(stderr).toContain("缺少 CURSOR_API_KEY,不派活");
    expect(stderr).not.toContain("UNEXPECTED_NETWORK");
    expect(stdout).not.toContain("UNEXPECTED_NETWORK");
  });

  it("AC-13: workflow 只有三种触发、环境、checkout 与固定 SHA 权限", () => {
    const yaml = readFileSync(".github/workflows/auto-loop-dispatch.yml", "utf8");
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const lines = yaml.split("\n");
    expect(lines.some((line) => /^\s*pull_request(_target)?:/.test(line))).toBe(false);
    expect(yaml).toContain("workflow_dispatch:");
    expect(yaml).toContain('cron: "17 * * * *"');
    expect(yaml).toContain("branches: [main]");
    expect(yaml).not.toContain("paths:");
    expect(yaml).toContain("group: auto-loop");
    expect(yaml).toContain("cancel-in-progress: false");
    expect(yaml).toContain("timeout-minutes: 5");
    expect(yaml).toContain("node-version: lts/*");
    expect(yaml).toContain("persist-credentials: false");
    expect(lines.some((line) => /^\s*ref:/.test(line))).toBe(false);
    expect(yaml).toContain("node .github/scripts/auto-loop/dispatch.ts");

    const permissions = yaml.slice(yaml.indexOf("permissions:"), yaml.indexOf("concurrency:"));
    expect(permissions).toContain("contents: read");
    expect(permissions).toContain("issues: write");
    expect(permissions).toContain("pull-requests: read");
    expect([...permissions.matchAll(/^ {2}([a-z-]+):/gm)].map((match) => match[1])).toEqual(["contents", "issues", "pull-requests", "actions"]);
    expect(permissions).not.toContain("write-all");

    const uses = lines.filter((line) => line.includes("uses:"));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) expect(line).toMatch(/@[0-9a-f]{40}\b/);
    const pin = (text: string, action: string) => new RegExp(`uses:\\s*${action}@([0-9a-f]{40})`).exec(text)?.[1];
    expect(pin(yaml, "actions/checkout")).toBe(pin(ci, "actions/checkout"));
    expect(pin(yaml, "actions/setup-node")).toBe(pin(ci, "actions/setup-node"));
  });

  it("AC-20: 跟踪 Issue 有 agentId 时含 Cursor 链接,没有时不含", () => {
    const linked = renderIssueBody(loopState(SPEC, { status: "running", agentId: "bc-9", runId: "run-9", round: 1 }));
    expect(linked).toContain("Cursor 任务:https://cursor.com/agents/bc-9");
    const plain = renderIssueBody(loopState(SPEC, { agentId: null }));
    expect(plain).not.toContain("cursor.com/agents");
    const yaml = readFileSync(".github/workflows/auto-loop-dispatch.yml", "utf8");
    const triggers = yaml.slice(yaml.indexOf("on:"), yaml.indexOf("permissions:"));
    expect(triggers).not.toContain("paths:");
    expect(triggers).toContain("branches: [main]");
    expect(triggers).toContain("workflow_dispatch:");
    expect(triggers).toContain('cron: "17 * * * *"');
  });

  it("AC-21: 派活在需要你决定时发企业微信,未配置不请求,失败不改状态,同一事件不重复", async () => {
    const hook = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=dispatch-hook-key";
    const quiet = world();
    quiet.issues.push(issueFrom(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    quiet.cursorRun = { status: 200, body: { status: "ERROR", result: "SENTINEL_MODEL_TEXT" } };
    await runDispatch(io(quiet, [specFile(SPEC, "composer-2")], []));
    expect(quiet.recorded.some((item) => item.url.includes("qyapi.weixin.qq.com"))).toBe(false);
    expect(stateOf(quiet.issues[0]).status).toBe("needs_human");

    const box = world();
    box.issues.push(issueFrom(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    box.cursorRun = { status: 200, body: { status: "ERROR", result: "SENTINEL_MODEL_TEXT" } };
    const warnings: string[] = [];
    await runDispatch(io(box, [specFile(SPEC, "composer-2")], warnings, { WECOM_WEBHOOK_URL: hook }));
    const posts = box.recorded.filter((item) => item.url === hook);
    expect(posts).toHaveLength(1);
    const content = (JSON.parse(posts[0]?.body ?? "{}") as { markdown: { content: string } }).markdown.content;
    expect(content).toContain("事件:需要你决定");
    expect(content).toContain(`spec:${SPEC}`);
    expect(content).toContain("https://github.com/example/lumi/issues/1");
    expect(content).toContain("Cursor 任务失败(ERROR)");
    expect(content).not.toContain("SENTINEL_MODEL_TEXT");
    expect(content).not.toContain("dispatch-hook-key");
    expect(stateOf(box.issues[0]).lastNotified).toEqual({ event: "needs_human", sha: "issue:1" });
    await runDispatch(io(box, [specFile(SPEC, "composer-2")], warnings, { WECOM_WEBHOOK_URL: hook }));
    expect(box.recorded.filter((item) => item.url === hook)).toHaveLength(1);

    const broken = world();
    broken.wecomStatus = 500;
    broken.wecomBody = { errcode: 93000, errmsg: hook };
    broken.issues.push(issueFrom(loopState(SPEC, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    broken.cursorRun = { status: 200, body: { status: "ERROR", result: "SENTINEL_MODEL_TEXT" } };
    const failedWarnings: string[] = [];
    await runDispatch(io(broken, [specFile(SPEC, "composer-2")], failedWarnings, { WECOM_WEBHOOK_URL: hook }));
    expect(stateOf(broken.issues[0]).status).toBe("needs_human");
    expect(stateOf(broken.issues[0]).lastNotified ?? null).toBeNull();
    expect(failedWarnings.some((warning) => warning.includes("企业微信通知失败"))).toBe(true);
    const failedBlob = `${failedWarnings.join("\n")}\n${broken.issues[0]?.body ?? ""}\n${broken.comments.map((item) => item.body).join("\n")}`;
    expect(failedBlob).not.toContain("dispatch-hook-key");
    expect(failedBlob).not.toContain(hook);
  });
});
