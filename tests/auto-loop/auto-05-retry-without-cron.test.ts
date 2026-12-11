import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { eventFromEnv } from "../../.github/scripts/auto-loop/adjudicate-run.ts";
import { renderIssueBody } from "../../.github/scripts/auto-loop/logic.ts";
import {
  adjudicate,
  BUSY_FALLBACK,
  BUSY_POLL_LIMIT,
  BUSY_WAIT_MS,
  cursorPollUrls,
  cursorPostBodies,
  fix,
  loop,
  PR,
  pullOf,
  prComments,
  QUOTA_FALLBACK,
  runStatus,
  SHA1,
  SHA2,
  seedPendingRetry,
  stateOf,
  TRANSIENT_FALLBACK,
  TRANSIENT_WAITS_MS,
  wecomCalls,
  world,
  type Auto05World,
} from "./auto-05-harness.ts";
import type { ProcessResult } from "../../.github/scripts/auto-loop/process.ts";

function pass(reason = "验收通过"): ProcessResult {
  return {
    exitCode: 0,
    stderr: "",
    timedOut: false,
    stdout: JSON.stringify({
      is_error: false,
      structured_output: {
        status: "pass",
        reason,
        ac_results: [{ id: "AC-1", verdict: "met", evidence: "测试名以 AC-1 开头" }],
      },
    }),
  };
}

function mergeAttempts(box: Auto05World): number {
  return box.recorded.filter((item) => item.method === "PUT" && item.url.includes("/merge")).length;
}

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) out.push(...listTsFiles(path));
    else if (path.endsWith(".ts")) out.push(path);
  }
  return out;
}

describe("AUTO-05 重发修改意见不依赖定时运行", () => {
  it("AC-1: 409 后首次查询为 RUNNING、第二次为 FINISHED 时,等待两次 60 秒后重发成功", async () => {
    const box = world();
    box.claude.push(fix());
    box.cursorPosts.push(
      { status: 409, body: { code: "agent_busy" } },
      { status: 201, body: {} },
    );
    box.cursorGets.push(runStatus("RUNNING"), runStatus("FINISHED"));
    await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(cursorPostBodies(box)).toHaveLength(2);
    expect(cursorPollUrls(box)).toHaveLength(2);
    expect(box.sleeps.filter((ms) => ms === BUSY_WAIT_MS)).toHaveLength(2);
    expect(stateOf(box).pendingFollowup).toBeNull();
    expect(pullOf(box).labels.has("auto-loop-retry")).toBe(false);
    expect(wecomCalls(box)).toBe(0);
    expect(prComments(box).some((body) => body.includes(BUSY_FALLBACK))).toBe(false);
    expect(stateOf(box).round).toBe(2);
  });

  it("AC-2: 409 且状态一直 RUNNING 时,共等 10 次 60 秒并走 busy 兜底", async () => {
    const box = world({ runId: "run-1" });
    box.claude.push(fix());
    box.cursorPosts.push({ status: 409, body: { code: "agent_busy" } });
    for (let index = 0; index < BUSY_POLL_LIMIT; index += 1) {
      box.cursorGets.push(runStatus("RUNNING"));
    }
    await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(box.sleeps.filter((ms) => ms === BUSY_WAIT_MS)).toHaveLength(BUSY_POLL_LIMIT);
    expect(cursorPollUrls(box).length).toBeGreaterThanOrEqual(BUSY_POLL_LIMIT);
    expect(stateOf(box).pendingFollowup?.sha).toBe(SHA1);
    expect(pullOf(box).labels.has("auto-loop-retry")).toBe(true);
    expect(prComments(box).some((body) => body.includes(BUSY_FALLBACK))).toBe(true);
    expect(wecomCalls(box)).toBe(1);
    expect(stateOf(box).round).toBe(1);
  });

  it("AC-3: 状态查询失败视为仍忙;没有 runId 时改为每 60 秒直接重试 POST", async () => {
    const polled = world();
    polled.claude.push(fix());
    polled.cursorPosts.push({ status: 409, body: { code: "agent_busy" } });
    for (let index = 0; index < BUSY_POLL_LIMIT; index += 1) {
      polled.cursorGets.push({ status: 503, body: { error: "upstream" } });
    }
    await adjudicate(polled, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(polled.sleeps.filter((ms) => ms === BUSY_WAIT_MS)).toHaveLength(BUSY_POLL_LIMIT);
    expect(stateOf(polled).pendingFollowup?.sha).toBe(SHA1);

    const direct = world({ runId: null });
    direct.claude.push(fix());
    for (let index = 0; index <= BUSY_POLL_LIMIT; index += 1) {
      direct.cursorPosts.push({ status: 409, body: { code: "agent_busy" } });
    }
    await adjudicate(direct, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(cursorPollUrls(direct)).toHaveLength(0);
    expect(direct.sleeps.filter((ms) => ms === BUSY_WAIT_MS)).toHaveLength(BUSY_POLL_LIMIT);
    expect(cursorPostBodies(direct).length).toBeGreaterThanOrEqual(BUSY_POLL_LIMIT + 1);
    expect(stateOf(direct).pendingFollowup?.sha).toBe(SHA1);
  });

  it("AC-4: transient 按 60 与 120 秒重试;quota 与 auth 不等待", async () => {
    const transient = world();
    transient.claude.push(fix());
    for (let index = 0; index < 3; index += 1) {
      transient.cursorPosts.push({ status: 502, body: { error: "upstream" } });
    }
    await adjudicate(transient, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(transient.sleeps).toEqual([...TRANSIENT_WAITS_MS]);
    expect(prComments(transient).some((body) => body.includes(TRANSIENT_FALLBACK))).toBe(true);
    expect(stateOf(transient).pendingFollowup?.sha).toBe(SHA1);

    const quota = world();
    quota.claude.push(fix());
    quota.cursorPosts.push({ status: 429, body: { error: { code: "rate_limit_exceeded" } } });
    await adjudicate(quota, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(quota.sleeps).toHaveLength(0);
    expect(prComments(quota).some((body) => body.includes(QUOTA_FALLBACK))).toBe(true);
    expect(cursorPostBodies(quota)).toHaveLength(1);

    const auth = world();
    auth.claude.push(fix());
    auth.cursorPosts.push({ status: 401, body: { error: "unauthorized" } });
    await adjudicate(auth, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(auth.sleeps).toHaveLength(0);
    expect(stateOf(auth).pendingFollowup).toBeNull();
    expect(stateOf(auth).status).toBe("needs_human");
    expect(cursorPostBodies(auth)).toHaveLength(1);
  });

  it("AC-5: workflow_run 与 workflow_dispatch 在 sha 一致时重发 pending;sha 不一致不重发", async () => {
    const match = world();
    seedPendingRetry(match, "待重发修改意见");
    match.cursorPosts.push({ status: 201, body: {} });
    await adjudicate(match, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(cursorPostBodies(match)).toEqual(["待重发修改意见"]);
    expect(stateOf(match).pendingFollowup).toBeNull();
    expect(pullOf(match).labels.has("auto-loop-retry")).toBe(false);
    expect(stateOf(match).round).toBe(2);

    const dispatch = world();
    seedPendingRetry(dispatch, "dispatch 待重发");
    dispatch.cursorPosts.push({ status: 201, body: {} });
    await adjudicate(dispatch, { type: "schedule" }, { risk: "R1", merge: true });
    expect(cursorPostBodies(dispatch)).toEqual(["dispatch 待重发"]);
    expect(stateOf(dispatch).pendingFollowup).toBeNull();

    const mismatch = world();
    mismatch.issues.get(3)!.body = renderIssueBody(
      loop({ pendingFollowup: { sha: SHA2, text: "旧 sha" }, lastError: BUSY_FALLBACK, lastVerdictSha: null }),
    );
    pullOf(mismatch).labels.add("auto-loop-retry");
    mismatch.comments.push({
      number: PR,
      user: "github-actions[bot]",
      body: `<!-- claude-verdict sha=${SHA1} round=1 status=retry -->\n结论:${BUSY_FALLBACK}`,
    });
    await adjudicate(mismatch, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(cursorPostBodies(mismatch)).toHaveLength(0);
    expect(stateOf(mismatch).pendingFollowup?.sha).toBe(SHA2);
  });

  it("AC-6: 同一 sha 的第二次 busy 兜底不再重复 PR 评论与企业微信", async () => {
    const box = world({ runId: "run-1" });
    box.claude.push(fix());
    box.cursorPosts.push({ status: 409, body: { code: "agent_busy" } });
    for (let index = 0; index < BUSY_POLL_LIMIT; index += 1) {
      box.cursorGets.push(runStatus("RUNNING"));
    }
    await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    const busyComments = prComments(box).filter((body) => body.includes(BUSY_FALLBACK)).length;
    const firstWecom = wecomCalls(box);
    expect(busyComments).toBeGreaterThanOrEqual(1);
    expect(firstWecom).toBe(1);

    const beforeComments = box.comments.length;
    box.cursorPosts = [{ status: 409, body: { code: "agent_busy" } }];
    box.cursorGets = Array.from({ length: BUSY_POLL_LIMIT }, () => runStatus("RUNNING"));
    await adjudicate(box, { type: "schedule" }, { risk: "R1", merge: true });
    const afterBusyComments = prComments(box).filter((body) => body.includes(BUSY_FALLBACK)).length;
    expect(afterBusyComments).toBe(busyComments);
    expect(wecomCalls(box)).toBe(firstWecom);
    expect(box.comments.length).toBeGreaterThanOrEqual(beforeComments);
  });

  it("AC-6: 同一 sha 先 busy 再 transient 仍不重复评论与企业微信", async () => {
    const box = world({ runId: "run-1" });
    box.claude.push(fix());
    box.cursorPosts.push({ status: 409, body: { code: "agent_busy" } });
    for (let index = 0; index < BUSY_POLL_LIMIT; index += 1) {
      box.cursorGets.push(runStatus("RUNNING"));
    }
    await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    const busyComments = prComments(box).filter((body) => body.includes(BUSY_FALLBACK)).length;
    const firstWecom = wecomCalls(box);
    expect(busyComments).toBeGreaterThanOrEqual(1);
    expect(firstWecom).toBe(1);

    box.cursorPosts = [
      { status: 502, body: { error: "upstream" } },
      { status: 502, body: { error: "upstream" } },
      { status: 502, body: { error: "upstream" } },
    ];
    box.cursorGets = [];
    await adjudicate(box, { type: "schedule" }, { risk: "R1", merge: true });
    expect(prComments(box).filter((body) => body.includes(BUSY_FALLBACK))).toHaveLength(busyComments);
    expect(prComments(box).some((body) => body.includes(TRANSIENT_FALLBACK))).toBe(false);
    expect(wecomCalls(box)).toBe(firstWecom);
  });

  it("AC-4: busy 已等待 10 分钟后再遇 5xx 不再额外等待", async () => {
    const box = world();
    box.claude.push(fix());
    box.cursorPosts.push({ status: 409, body: { code: "agent_busy" } }, { status: 502, body: { error: "upstream" } });
    for (let index = 0; index < BUSY_POLL_LIMIT - 1; index += 1) {
      box.cursorGets.push(runStatus("RUNNING"));
    }
    box.cursorGets.push(runStatus("FINISHED"));
    await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(box.sleeps).toEqual(Array.from({ length: BUSY_POLL_LIMIT }, () => BUSY_WAIT_MS));
    expect(cursorPostBodies(box)).toHaveLength(2);
    expect(stateOf(box).pendingFollowup?.sha).toBe(SHA1);
    expect(prComments(box).some((body) => body.includes(TRANSIENT_FALLBACK))).toBe(true);
    expect(wecomCalls(box)).toBe(1);
  });

  it("AC-7: 裁决 workflow 含 workflow_dispatch,且与 schedule 触发方式一致", () => {
    const yaml = readFileSync(".github/workflows/auto-loop-adjudicate.yml", "utf8");
    const triggers = yaml.slice(yaml.indexOf("on:"), yaml.indexOf("permissions:"));
    expect(triggers).toContain("workflow_dispatch:");
    expect(triggers).toContain('workflows: ["CI", "Kimi Review"]');
    expect(triggers).toContain('cron: "47 * * * *"');
    expect(triggers).toContain("issue_comment:");
    expect(eventFromEnv({ EVENT_NAME: "workflow_dispatch" })).toEqual({ type: "schedule" });
    expect(eventFromEnv({ EVENT_NAME: "schedule" })).toEqual({ type: "schedule" });
  });

  it("AC-8: 代码与 workflow 不含「下一个整点」,三条兜底提示文字各有断言", () => {
    const adjudicateYaml = readFileSync(".github/workflows/auto-loop-adjudicate.yml", "utf8");
    expect(adjudicateYaml.includes("下一个整点")).toBe(false);
    const scripts = listTsFiles(".github/scripts/auto-loop");
    for (const file of scripts) {
      expect(readFileSync(file, "utf8").includes("下一个整点"), file).toBe(false);
    }
    expect(BUSY_FALLBACK).toContain("gh workflow run auto-loop-adjudicate.yml");
    expect(TRANSIENT_FALLBACK.startsWith("Cursor 暂时失败,重试 2 次仍未成功")).toBe(true);
    expect(QUOTA_FALLBACK).toContain("之后的裁决运行会自动重试");
  });

  it("AC-9: R2 裁决任何情况下都不调用合并接口", async () => {
    const box = world();
    box.mergeable = true;
    box.claude.push(pass());
    await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R2", merge: true });
    expect(mergeAttempts(box)).toBe(0);
    expect(box.recorded.some((item) => item.url.includes("/actions/workflows/auto-loop-dispatch.yml/dispatches"))).toBe(false);
  });
});