import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { buildCursorPrompt, parseSpec, planCursorLaunch, planImplLaunch } from "../../.github/scripts/auto-loop/logic.ts";
import {
  DISPATCH_POLL_MINUTES,
  needsDispatchPoll,
  runDispatch,
} from "../../.github/scripts/auto-loop/dispatch.ts";
import { runRetryTimer } from "../../.github/scripts/auto-loop/retry-timer.ts";
import {
  cursorBodies,
  dispatchPollCalls,
  ENV_SHA,
  issueFrom,
  io,
  loop,
  MAIN_SHA,
  mainRefCalls,
  mergeCalls,
  R1,
  R2,
  REPO,
  specFile,
  world,
} from "./auto-07-harness.ts";

const TIMER_WORKFLOW = ".github/workflows/auto-loop-retry-timer.yml";
const DISPATCH_WORKFLOW = ".github/workflows/auto-loop-dispatch.yml";

function pollPayload(box: ReturnType<typeof world>): { ref: string; inputs: { delay_minutes: string; workflow: string } } {
  const call = dispatchPollCalls(box)[0];
  expect(call?.body).toBeTruthy();
  return JSON.parse(call?.body ?? "{}") as { ref: string; inputs: { delay_minutes: string; workflow: string } };
}

describe("AUTO-07 派活从最新提交开工,运行中自己定时回看", () => {
  it("AC-1: 新派 R1 任务时 Cursor 的 startingRef 等于 main 的 40 位 SHA", async () => {
    const box = world();
    const warnings: string[] = [];
    await runDispatch(io(box, [specFile(R1, { model: "composer-2" })], warnings));
    expect(mainRefCalls(box).length).toBeGreaterThanOrEqual(1);
    expect(cursorBodies(box)).toHaveLength(1);
    expect(cursorBodies(box)[0]?.repos).toEqual([{ url: `https://github.com/${REPO}`, startingRef: MAIN_SHA }]);
  });

  it("AC-2: 新派 R2 第一步 startingRef 为 main SHA,第二步仍为 test-first 分支", async () => {
    const box = world();
    await runDispatch(io(box, [specFile(R2, { risk: "R2", dispatch: "自动", model: "spec-model" })], []));
    expect(cursorBodies(box)[0]?.repos?.[0]?.startingRef).toBe(MAIN_SHA);
    expect(cursorBodies(box)[0]?.autoCreatePR).toBe(false);

    box.cursorRun = { status: 200, body: { status: "FINISHED", git: { branches: [] } } };
    box.cursorCreate = { status: 201, body: { agent: { id: "bc-impl", latestRunId: "run-impl" }, run: { id: "run-impl" } } };
    await runDispatch(io(box, [specFile(R2, { risk: "R2", dispatch: "自动", model: "spec-model" })], []));
    const sent = cursorBodies(box);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.repos?.[0]?.startingRef).toBe("test-first/M9-01");
    expect(planImplLaunch({ spec: parseSpec(R2, specFile(R2, { risk: "R2", dispatch: "自动" }).text), repo: REPO, branch: "test-first/M9-01", ahead: 1, cursorModel: "impl" }).ok).toBe(
      true,
    );
  });

  it("AC-3: 读 main 失败时用 GITHUB_SHA;仍不合法时用 main 并记警告", async () => {
    const fromEnv = world();
    fromEnv.mainRefStatus = 500;
    const envWarnings: string[] = [];
    await runDispatch(io(fromEnv, [specFile(R1, { model: "composer-2" })], envWarnings, { GITHUB_SHA: ENV_SHA }));
    expect(cursorBodies(fromEnv)[0]?.repos?.[0]?.startingRef).toBe(ENV_SHA);

    const fallback = world();
    fallback.mainRefStatus = 500;
    fallback.mainRefBody = { object: { sha: "not-a-sha" } };
    const fallWarnings: string[] = [];
    await runDispatch(io(fallback, [specFile(R1, { model: "composer-2" })], fallWarnings, { GITHUB_SHA: "also-bad" }));
    expect(cursorBodies(fallback)[0]?.repos?.[0]?.startingRef).toBe("main");
    expect(fallWarnings.some((line) => line.length > 0)).toBe(true);

    const network = world();
    network.mainRefThrow = true;
    const netWarnings: string[] = [];
    await runDispatch(io(network, [specFile(R1, { model: "composer-2" })], netWarnings, { GITHUB_SHA: ENV_SHA }));
    expect(cursorBodies(network)[0]?.repos?.[0]?.startingRef).toBe(ENV_SHA);
  });

  it("AC-4: planCursorLaunch 不传 startingRef 时请求体与改动前完全一致", () => {
    const path = R1;
    const spec = parseSpec(path, specFile(path, { model: "composer-2" }).text);
    const planned = planCursorLaunch(spec, REPO, "fallback-model");
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.request).toEqual({
      method: "POST",
      url: "https://api.cursor.com/v1/agents",
      body: {
        prompt: { text: buildCursorPrompt(spec) },
        model: { id: "composer-2" },
        repos: [{ url: `https://github.com/${REPO}`, startingRef: "main" }],
        autoCreatePR: true,
      },
    });
  });

  it("AC-5: 运行结束时有 running 或 waiting_quota 时安排 10 分钟派活计时", async () => {
    expect(DISPATCH_POLL_MINUTES).toBe(10);
    expect(needsDispatchPoll([loop(R1, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })])).toBe(true);
    expect(needsDispatchPoll([loop(R1, { status: "waiting_quota" })])).toBe(true);

    const running = world();
    running.issues.push(issueFrom(loop(R1, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    running.cursorRun = { status: 200, body: { status: "RUNNING" } };
    await runDispatch(io(running, [specFile(R1, { model: "composer-2" })], []));
    expect(dispatchPollCalls(running)).toHaveLength(1);
    expect(pollPayload(running)).toEqual({
      ref: "main",
      inputs: { delay_minutes: "10", workflow: "auto-loop-dispatch.yml" },
    });

    const quota = world();
    quota.issues.push(issueFrom(loop(R1, { status: "waiting_quota", lastError: "额度" })));
    await runDispatch(io(quota, [specFile(R1, { model: "composer-2" })], []));
    expect(dispatchPollCalls(quota)).toHaveLength(1);
    expect(pollPayload(quota).inputs.workflow).toBe("auto-loop-dispatch.yml");
  });

  it("AC-6: 只有 queued、in_review、needs_human、done 时不安排计时;没有可派 spec 也按同一规则", async () => {
    expect(needsDispatchPoll([loop(R1, { status: "queued" })])).toBe(false);
    expect(needsDispatchPoll([loop(R1, { status: "in_review", prNumber: 1, prUrl: "https://x/pull/1" })])).toBe(false);
    expect(needsDispatchPoll([loop(R1, { status: "needs_human" })])).toBe(false);
    expect(needsDispatchPoll([loop(R1, { status: "done" })])).toBe(false);

    const queuedWhileBlocked = world();
    queuedWhileBlocked.issues.push(
      issueFrom(loop(R1, { status: "in_review", prNumber: 3, prUrl: "https://github.com/example/lumi/pull/3" }), 1),
    );
    queuedWhileBlocked.issues.push(issueFrom(loop("specs/M0-01-agent-loop.md", { status: "queued" }), 2));
    await runDispatch(io(queuedWhileBlocked, [specFile(R1, { model: "composer-2" }), specFile("specs/M0-01-agent-loop.md")], []));
    expect(dispatchPollCalls(queuedWhileBlocked)).toHaveLength(0);

    const inReview = world();
    inReview.issues.push(issueFrom(loop(R1, { status: "in_review", prNumber: 2, prUrl: "https://github.com/example/lumi/pull/2" })));
    await runDispatch(io(inReview, [specFile(R1, { model: "composer-2" })], []));
    expect(dispatchPollCalls(inReview)).toHaveLength(0);

    const nothingToPick = world();
    nothingToPick.issues.push(
      issueFrom(loop(R1, { status: "in_review", prNumber: 5, prUrl: "https://github.com/example/lumi/pull/5" }), 1),
    );
    await runDispatch(io(nothingToPick, [specFile(R1, { model: "composer-2" })], []));
    expect(cursorBodies(nothingToPick)).toHaveLength(0);
    expect(dispatchPollCalls(nothingToPick)).toHaveLength(0);

    const stillRunning = world();
    stillRunning.issues.push(
      issueFrom(loop(R1, { status: "running", agentId: "bc-busy", runId: "run-busy", round: 1 }), 1),
    );
    stillRunning.issues.push(issueFrom(loop("specs/M0-01-agent-loop.md", { status: "needs_human" }), 2));
    stillRunning.cursorRun = { status: 200, body: { status: "RUNNING" } };
    await runDispatch(io(stillRunning, [specFile(R1, { model: "composer-2" })], []));
    expect(cursorBodies(stillRunning)).toHaveLength(0);
    expect(dispatchPollCalls(stillRunning)).toHaveLength(1);
  });

  it("AC-7: 计时 dispatches 失败时退出码不变且记警告", async () => {
    const box = world();
    box.issues.push(issueFrom(loop(R1, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    box.cursorRun = { status: 200, body: { status: "RUNNING" } };
    box.timerDispatchStatus = 500;
    const warnings: string[] = [];
    const result = await runDispatch(io(box, [specFile(R1, { model: "composer-2" })], warnings));
    expect(result.exitCode).toBe(0);
    expect(dispatchPollCalls(box)).toHaveLength(1);
    expect(warnings.some((line) => line.length > 0)).toBe(true);

    const thrown = world();
    thrown.issues.push(issueFrom(loop(R1, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    thrown.cursorRun = { status: 200, body: { status: "RUNNING" } };
    thrown.timerDispatchThrow = true;
    const throwWarnings: string[] = [];
    const thrownResult = await runDispatch(io(thrown, [specFile(R1, { model: "composer-2" })], throwWarnings));
    expect(thrownResult.exitCode).toBe(0);
    expect(throwWarnings.some((line) => line.length > 0)).toBe(true);
  });

  it("AC-8: 令牌失效的 halt 路径不调用计时 dispatches", async () => {
    const box = world();
    box.issuesListStatus = 401;
    box.issues.push(issueFrom(loop(R1, { status: "running", agentId: "bc-1", runId: "run-1", round: 1 })));
    const warnings: string[] = [];
    const result = await runDispatch(io(box, [specFile(R1, { model: "composer-2" })], warnings));
    expect(result.exitCode).toBe(0);
    expect(dispatchPollCalls(box)).toHaveLength(0);
    expect(cursorBodies(box)).toHaveLength(0);
    expect(warnings.some((line) => line.includes("令牌"))).toBe(true);
  });

  it("AC-9: 计时 workflow 输入、并发组与 runRetryTimer 行为符合 3.3", () => {
    const yaml = readFileSync(TIMER_WORKFLOW, "utf8");
    const triggers = yaml.slice(yaml.indexOf("on:"), yaml.indexOf("permissions:"));
    expect(triggers).toContain("workflow:");
    expect(triggers).toContain("type: choice");
    expect(triggers).toContain("auto-loop-adjudicate.yml");
    expect(triggers).toContain("auto-loop-dispatch.yml");
    expect(triggers).toContain("auto-loop-reconcile.yml");
    const timerOptions = [...triggers.matchAll(/^\s+-\s+(auto-loop-.+\.yml)\s*$/gm)].map((match) => match[1]);
    expect(timerOptions).toEqual([
      "auto-loop-adjudicate.yml",
      "auto-loop-dispatch.yml",
      "auto-loop-reconcile.yml",
      "auto-loop-accept.yml",
    ]);
    expect(triggers).toContain("default: auto-loop-adjudicate.yml");
    expect(yaml).toContain("group: auto-loop-retry-timer-${{ inputs.workflow || 'auto-loop-adjudicate.yml' }}");
    expect(yaml).toContain("cancel-in-progress: true");
    const runBlocks = [...yaml.matchAll(/run:\s*\|([\s\S]*?)(?=\n\S|\n*$)/g)].map((match) => match[1] ?? "");
    for (const block of runBlocks) {
      expect(block.includes("${{")).toBe(false);
      expect(block).toContain("TARGET");
    }
  });

  it("AC-9: runRetryTimer 无效 TARGET 退出 1;DELAY=10 且派活目标时 sleep 600 秒后触发 dispatch", async () => {
    const ghCalls: string[][] = [];
    const sleeps: number[] = [];
    const runGh = async (args: readonly string[]): Promise<number> => {
      ghCalls.push([...args]);
      return 0;
    };
    const base = { repo: REPO, token: "t", delay: "10", sleep: async (seconds: number) => { sleeps.push(seconds); }, runGh };
    for (const workflow of ["", "other.yml", "auto-loop-adjudicate.yml.invalid"]) {
      ghCalls.length = 0;
      sleeps.length = 0;
      const code = await runRetryTimer({ ...base, workflow });
      expect(code).not.toBe(0);
      expect(ghCalls).toHaveLength(0);
      expect(sleeps).toHaveLength(0);
    }
    ghCalls.length = 0;
    sleeps.length = 0;
    const dispatchCode = await runRetryTimer({ ...base, workflow: "auto-loop-dispatch.yml" });
    expect(dispatchCode).toBe(0);
    expect(sleeps).toEqual([600]);
    expect(ghCalls).toEqual([["workflow", "run", "auto-loop-dispatch.yml", "-R", REPO, "--ref", "main"]]);

    ghCalls.length = 0;
    sleeps.length = 0;
    const defaultCode = await runRetryTimer({ ...base, delay: "20" });
    expect(defaultCode).toBe(0);
    expect(sleeps).toEqual([1200]);
    expect(ghCalls).toEqual([["workflow", "run", "auto-loop-adjudicate.yml", "-R", REPO, "--ref", "main"]]);
  });

  it("AC-10: 派活 workflow permissions 恰好含 actions:write,触发条件与并发组不变", () => {
    const yaml = readFileSync(DISPATCH_WORKFLOW, "utf8");
    const permissions = yaml.slice(yaml.indexOf("permissions:"), yaml.indexOf("concurrency:"));
    expect([...permissions.matchAll(/^ {2}([a-z-]+):\s*(\S+)/gm)].map((match) => [match[1], match[2]])).toEqual([
      ["contents", "read"],
      ["issues", "write"],
      ["pull-requests", "read"],
      ["actions", "write"],
    ]);
    expect(yaml).toContain("group: auto-loop");
    expect(yaml).toContain("cancel-in-progress: false");
    expect(yaml).toContain("environment: auto-loop");
    const triggers = yaml.slice(yaml.indexOf("on:"), yaml.indexOf("permissions:"));
    expect(triggers).toContain("branches: [main]");
    expect(triggers).toContain("workflow_dispatch:");
    expect(triggers).toContain('cron: "17 * * * *"');
  });

  it("AC-11: R2 派活与推进不调用合并接口", async () => {
    const box = world();
    await runDispatch(io(box, [specFile(R2, { risk: "R2", dispatch: "自动" })], []));
    box.cursorRun = { status: 200, body: { status: "FINISHED", git: { branches: [] } } };
    box.cursorCreate = { status: 201, body: { agent: { id: "bc-impl", latestRunId: "run-impl" }, run: { id: "run-impl" } } };
    await runDispatch(io(box, [specFile(R2, { risk: "R2", dispatch: "自动" })], []));
    expect(mergeCalls(box)).toHaveLength(0);
    expect(cursorBodies(box).length).toBeGreaterThanOrEqual(2);
  });
});