import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { decodeState, encodeState, renderIssueBody, type LoopState } from "../../.github/scripts/auto-loop/logic.ts";
import {
  RETRY_DELAYS_MINUTES,
  readRetryCount,
  retryDelayMinutes,
  runRetryTimer,
} from "../../.github/scripts/auto-loop/retry-timer.ts";
import {
  addSecondPull,
  adjudicate,
  BOT,
  human,
  kimi,
  loop,
  MANUAL_ADJUDICATE_CMD,
  pass,
  PR,
  prComments,
  quota,
  REPO,
  seedRetryRound,
  SHA1,
  SPEC,
  stateJsonKeys,
  stateOf,
  timerCalls,
  mergeCalls,
  wecomCalls,
  world,
  fix,
} from "./auto-06-harness.ts";

const TIMER_WORKFLOW = ".github/workflows/auto-loop-retry-timer.yml";
const LEGACY_RETRY_PHRASE = "等待之后的裁决运行重试";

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

function oldStateWithoutRetryCount(): LoopState {
  return {
    version: 1,
    spec: SPEC,
    status: "in_review",
    agentId: "bc-1",
    runId: "run-1",
    prUrl: "https://github.com/octocat/lumi/pull/8",
    prNumber: 8,
    round: 1,
    launchedAt: "2026-11-30T12:00:00.000Z",
    updatedAt: "2026-11-30T12:00:00.000Z",
    lastError: null,
  };
}

describe("AUTO-06 裁决重试不依赖定时运行", () => {
  it("AC-1: 计时 workflow 只有 workflow_dispatch、权限与并发组符合 3.1", () => {
    const yaml = readFileSync(TIMER_WORKFLOW, "utf8");
    const triggers = yaml.slice(yaml.indexOf("on:"), yaml.indexOf("permissions:"));
    expect(triggers).toContain("workflow_dispatch:");
    expect(triggers).toContain("delay_minutes:");
    expect(triggers).not.toContain("schedule:");
    expect(yaml).toContain("actions: write");
    expect(yaml).toContain("contents: read");
    expect(yaml).toContain("group: auto-loop-retry-timer-${{ inputs.workflow || 'auto-loop-adjudicate.yml' }}");
    expect(yaml).toContain("cancel-in-progress: true");
    expect(yaml).toMatch(/timeout-minutes:\s*31[0-9]/);
    expect(yaml).toContain("vars.AUTO_LOOP_ENABLED == 'true'");
    expect(yaml.includes("actions/checkout")).toBe(false);
    expect(/^(\s*)environment:/m.test(yaml)).toBe(false);
    expect(yaml.includes("secrets.GITHUB_TOKEN")).toBe(true);
    expect(yaml.includes("secrets.")).toBe(true);
    const secretRefs = [...yaml.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((match) => match[1]);
    expect([...new Set(secretRefs)]).toEqual(["GITHUB_TOKEN"]);
    const runBlocks = [...yaml.matchAll(/run:\s*\|([\s\S]*?)(?=\n\S|\n*$)/g)].map((match) => match[1] ?? "");
    for (const block of runBlocks) {
      expect(block.includes("${{")).toBe(false);
    }
  });

  it("AC-2: 无效 DELAY 退出非 0 且不调用 gh;DELAY=20 时 sleep 1200 秒后触发裁决", async () => {
    const ghCalls: string[][] = [];
    const sleeps: number[] = [];
    const runGh = async (args: readonly string[]): Promise<number> => {
      ghCalls.push([...args]);
      return 0;
    };
    const base = { repo: REPO, token: "t", sleep: async (seconds: number) => { sleeps.push(seconds); }, runGh };
    for (const delay of ["0", "301", "abc", ""]) {
      ghCalls.length = 0;
      sleeps.length = 0;
      const code = await runRetryTimer({ ...base, delay });
      expect(code).not.toBe(0);
      expect(ghCalls).toHaveLength(0);
      expect(sleeps).toHaveLength(0);
    }
    ghCalls.length = 0;
    sleeps.length = 0;
    const ok = await runRetryTimer({ ...base, delay: "20" });
    expect(ok).toBe(0);
    expect(sleeps).toEqual([1200]);
    expect(ghCalls).toEqual([["workflow", "run", "auto-loop-adjudicate.yml", "-R", REPO, "--ref", "main"]]);
  });

  it("AC-3: Claude 额度信号时 retryCount=1、触发 timer delay_minutes=20、评论含第 1/4 次提示", async () => {
    const box = world();
    box.claude.push(quota());
    const result = await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(result.exitCode).toBe(0);
    expect(readRetryCount(stateOf(box))).toBe(1);
    expect(box.pulls.get(8)?.labels.has("auto-loop-retry")).toBe(true);
    expect(timerCalls(box)).toHaveLength(1);
    const payload = JSON.parse(timerCalls(box)[0]?.body ?? "{}") as { ref: string; inputs: { delay_minutes: string } };
    expect(payload).toEqual({ ref: "main", inputs: { delay_minutes: "20" } });
    expect(prComments(box).some((body) => body.includes("已安排 20 分钟后自动重试(第 1 / 4 次)"))).toBe(true);
  });

  it("AC-4: retryDelayMinutes 对 1～4 返回 20/40/80/160,对 5 返回 null", () => {
    expect(RETRY_DELAYS_MINUTES).toEqual([20, 40, 80, 160]);
    expect(retryDelayMinutes(1)).toBe(20);
    expect(retryDelayMinutes(2)).toBe(40);
    expect(retryDelayMinutes(3)).toBe(80);
    expect(retryDelayMinutes(4)).toBe(160);
    expect(retryDelayMinutes(5)).toBeNull();
  });

  it.each([
    { existing: 1, expectedMinutes: "40", attempt: "第 2 / 4 次" },
    { existing: 2, expectedMinutes: "80", attempt: "第 3 / 4 次" },
    { existing: 3, expectedMinutes: "160", attempt: "第 4 / 4 次" },
  ])(
    "AC-4: 状态 retryCount=$existing 再次额度重试安排 $expectedMinutes 分钟",
    async ({ existing, expectedMinutes, attempt }) => {
      const box = world({ retryCount: existing });
      seedRetryRound(box, 8, 3, SHA1, 1, "上次仍失败");
      box.claude.push(quota());
      await adjudicate(box, { type: "schedule" }, { risk: "R1", merge: true });
      expect(readRetryCount(stateOf(box))).toBe(existing + 1);
      expect(timerCalls(box)).toHaveLength(1);
      const payload = JSON.parse(timerCalls(box)[0]?.body ?? "{}") as { inputs: { delay_minutes: string } };
      expect(payload.inputs.delay_minutes).toBe(expectedMinutes);
      expect(prComments(box).some((body) => body.includes(`已安排 ${expectedMinutes} 分钟后自动重试(${attempt})`))).toBe(true);
    },
  );

  it("AC-5: retryCount=4 再次重试转人工,不触发 timer,retryCount 写回省略", async () => {
    const box = world({ retryCount: 4 });
    seedRetryRound(box, 8, 3, SHA1, 4, "连续失败");
    box.claude.push(quota());
    await adjudicate(box, { type: "schedule" }, { risk: "R1", merge: true });
    expect(stateOf(box).status).toBe("needs_human");
    expect(stateOf(box).lastError?.startsWith("连续 4 次重试仍失败")).toBe(true);
    expect(box.pulls.get(8)?.labels.has("needs-human")).toBe(true);
    expect(box.pulls.get(8)?.labels.has("auto-loop-retry")).toBe(false);
    expect(timerCalls(box)).toHaveLength(0);
    expect(wecomCalls(box)).toBe(1);
    expect(stateJsonKeys(box)).not.toContain("retryCount");
  });

  it.each([
    { label: "needs_human", claude: () => human() },
    { label: "ready_to_merge", claude: () => pass() },
    { label: "followup", claude: () => fix() },
  ])("AC-6: 有 retryCount=2 时得到 $label 后状态不含 retryCount", async ({ claude }) => {
    const box = world({ retryCount: 2 });
    box.claude.push(claude());
    await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(stateJsonKeys(box)).not.toContain("retryCount");
  });

  it("AC-7: 同一次运行两个 PR 需重试时只触发一次 timer 且 delay_minutes=20", async () => {
    const box = world();
    addSecondPull(box, { retryCount: 2 });
    seedRetryRound(box, 8, 3, SHA1, 1, "等待");
    box.claude.push(quota(), quota());
    await adjudicate(box, { type: "schedule" }, { risk: "R1", merge: true });
    expect(timerCalls(box)).toHaveLength(1);
    const payload = JSON.parse(timerCalls(box)[0]?.body ?? "{}") as { inputs: { delay_minutes: string } };
    expect(payload.inputs.delay_minutes).toBe("20");
  });

  it("Kimi 失败走 mark_retry 时只触发一次 60 分钟计时且不改 retryCount", async () => {
    const box = world({ retryCount: 2 });
    box.comments = [{ number: PR, user: BOT, body: kimi(SHA1, "failed", "1") }];
    await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(box.pulls.get(8)?.labels.has("auto-loop-retry")).toBe(true);
    expect(readRetryCount(stateOf(box))).toBe(2);
    expect(timerCalls(box)).toHaveLength(1);
    const payload = JSON.parse(timerCalls(box)[0]?.body ?? "{}") as { inputs: { delay_minutes: string } };
    expect(payload.inputs.delay_minutes).toBe("60");
  });

  it("AC-8: 读取 diff 失败时安排 60 分钟且不增加 retryCount", async () => {
    const box = world({ retryCount: 2 });
    box.diffStatus = 500;
    seedRetryRound(box, 8, 3, SHA1, 1, "等待");
    await adjudicate(box, { type: "schedule" }, { risk: "R1", merge: true });
    expect(readRetryCount(stateOf(box))).toBe(2);
    expect(timerCalls(box)).toHaveLength(1);
    const payload = JSON.parse(timerCalls(box)[0]?.body ?? "{}") as { inputs: { delay_minutes: string } };
    expect(payload.inputs.delay_minutes).toBe("60");
  });

  it("AC-9: 计时触发失败时手动命令接在同一条重试评论末尾", async () => {
    const box = world();
    box.timerDispatchStatus = 500;
    box.claude.push(quota());
    const result = await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(result.exitCode).toBe(0);
    const comments = prComments(box).filter((body) => body.includes(MANUAL_ADJUDICATE_CMD));
    expect(comments).toHaveLength(1);
    const verdict = comments[0] ?? "";
    expect(verdict.includes("已安排 20 分钟后自动重试(第 1 / 4 次)")).toBe(true);
    expect(verdict.indexOf("已安排 20 分钟后自动重试(第 1 / 4 次)")).toBeLessThan(verdict.indexOf(MANUAL_ADJUDICATE_CMD));
  });

  it("AC-9: timer dispatches 返回 500 时本次运行不失败且评论含手动命令", async () => {
    const box = world();
    box.timerDispatchStatus = 500;
    box.claude.push(quota());
    const result = await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(result.exitCode).toBe(0);
    expect(box.warnings.some((line) => line.length > 0)).toBe(true);
    expect(prComments(box).some((body) => body.includes(MANUAL_ADJUDICATE_CMD))).toBe(true);
  });

  it("AC-9: timer dispatches 抛错时本次运行不失败且评论含手动命令", async () => {
    const box = world();
    box.timerDispatchThrow = true;
    box.claude.push(quota());
    const result = await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R1", merge: true });
    expect(result.exitCode).toBe(0);
    expect(prComments(box).some((body) => body.includes(MANUAL_ADJUDICATE_CMD))).toBe(true);
  });

  it("AC-10: 旧状态无 retryCount 按 0 读;retryCount=0 编码与改动前一致", () => {
    const legacy = oldStateWithoutRetryCount();
    const decoded = decodeState(encodeState("说明", legacy));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(readRetryCount(decoded.state)).toBe(0);

    const baseline = renderIssueBody(loop());
    const withZero = renderIssueBody(loop({ retryCount: 0 }));
    expect(withZero).toBe(baseline);
    expect(stateJsonKeys(world())).not.toContain("retryCount");
  });

  it("AC-11: 自动闭环代码与 workflow 不含旧的重试等待措辞", () => {
    const scripts = listTsFiles(".github/scripts/auto-loop");
    for (const file of scripts) {
      expect(readFileSync(file, "utf8").includes(LEGACY_RETRY_PHRASE), file).toBe(false);
    }
    const workflows = [".github/workflows/auto-loop-adjudicate.yml", TIMER_WORKFLOW];
    for (const file of workflows) {
      expect(readFileSync(file, "utf8").includes(LEGACY_RETRY_PHRASE), file).toBe(false);
    }
  });

  it("AC-11: R2 任何情况下不调用合并接口", async () => {
    const box = world();
    box.mergeable = true;
    box.claude.push(pass());
    await adjudicate(box, { type: "workflow_run", headSha: SHA1 }, { risk: "R2", merge: true });
    expect(mergeCalls(box)).toHaveLength(0);
  });
});