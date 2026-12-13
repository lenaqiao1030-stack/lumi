import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { readBoardMemory } from "../../.github/scripts/auto-loop/board.ts";
import { runReconcile } from "../../.github/scripts/auto-loop/reconcile.ts";
import {
  NOW,
  TOKEN,
  WEBHOOK,
  boardIssue,
  issueFrom,
  loop,
  mergedPull,
  minutesAgo,
  reconcileIo,
  specFile,
  specFileAuto,
  timerDispatches,
  wecomPosts,
  workflowDispatches,
  writeRequests,
  world,
} from "./auto-09-harness.ts";

const RECONCILE_WORKFLOW = ".github/workflows/auto-loop-reconcile.yml";

function seedActiveRun(box: ReturnType<typeof world>): void {
  const path = "specs/P-21-active.md";
  box.issues.push(issueFrom(loop(path, { status: "running", agentId: "bc-1", runId: "r-1", round: 1 }), 21));
  box.pulls.push(mergedPull("specs/P-00-done.md", 1));
}

describe("AUTO-09 调度员 reconcile", () => {
  it("AC-2: 配置不合法时 runReconcile 退出码 1 且没有写请求", async () => {
    const box = world();
    box.configText = '{"version":1}';
    const warnings: string[] = [];
    const result = await runReconcile(reconcileIo(box, [specFile("specs/P-01.md")], warnings));
    expect(result.exitCode).toBe(1);
    expect(writeRequests(box)).toHaveLength(0);
  });

  it("AC-9: 两个 spec 卡住时同一次运行只触发一次派活 workflow", async () => {
    const box = world();
    const a = "specs/P-01-stall.md";
    const b = "specs/P-02-stall.md";
    box.issues.push(
      issueFrom(loop(a, { status: "queued" }), 1),
      issueFrom(loop(b, { status: "running", agentId: "a", runId: "r", round: 1 }), 2),
    );
    box.issues.push(boardIssue(99, `<!-- auto-loop-board ${JSON.stringify({
      version: 1,
      lastRunAt: null,
      lastDigestDate: null,
      stages: {
        [a]: { column: "queued", since: minutesAgo(NOW, 45), alertedAt: null, kickedAt: null },
        [b]: { column: "running", since: minutesAgo(NOW, 130), alertedAt: null, kickedAt: null },
      },
    })} -->`));
    const warnings: string[] = [];
    const result = await runReconcile(reconcileIo(box, [specFileAuto(a), specFile(b)], warnings));
    expect(result.exitCode).toBe(0);
    expect(workflowDispatches(box, "auto-loop-dispatch.yml")).toHaveLength(1);
  });

  it("AC-10: 触发派活失败时 kickedAt 保持 null 且记一行警告,退出码 0", async () => {
    const box = world();
    const path = "specs/P-03-kick-fail.md";
    box.dispatchKickStatus = 500;
    box.issues.push(issueFrom(loop(path, { status: "running", agentId: "a", runId: "r", round: 1 }), 3));
    box.issues.push(
      boardIssue(
        50,
        `<!-- auto-loop-board ${JSON.stringify({
          version: 1,
          lastRunAt: null,
          lastDigestDate: null,
          stages: { [path]: { column: "running", since: minutesAgo(NOW, 130), alertedAt: null, kickedAt: null } },
        })} -->`,
      ),
    );
    const warnings: string[] = [];
    const result = await runReconcile(reconcileIo(box, [specFile(path)], warnings));
    expect(result.exitCode).toBe(0);
    expect(warnings.length).toBeGreaterThanOrEqual(1);
    const board = box.issues.find((issue) => issue.number === 50);
    const memory = readBoardMemory(board?.body ?? "");
    expect(memory.stages[path]?.kickedAt).toBeNull();
  });

  it("AC-11: 卡住项首次发通知,仍卡住不再发,换列后再卡住会再发", async () => {
    const path = "specs/P-04-stall-notify.md";
    const since = minutesAgo(NOW, 130);
    const memoryJson = {
      version: 1,
      lastRunAt: null,
      lastDigestDate: "2026-12-13",
      stages: { [path]: { column: "running", since, alertedAt: null, kickedAt: null } },
    };

    const firstBox = world();
    firstBox.issues.push(issueFrom(loop(path, { status: "running", agentId: "a", runId: "r", round: 1 }), 4));
    firstBox.issues.push(boardIssue(60, `<!-- auto-loop-board ${JSON.stringify(memoryJson)} -->`));
    const firstWarnings: string[] = [];
    await runReconcile(reconcileIo(firstBox, [specFile(path)], firstWarnings));
    expect(wecomPosts(firstBox)).toHaveLength(1);
    expect(wecomPosts(firstBox)[0]?.body).toContain("事件:卡住");

    const secondBox = world();
    secondBox.issues.push(issueFrom(loop(path, { status: "running", agentId: "a", runId: "r", round: 1 }), 4));
    const alerted = {
      ...memoryJson,
      stages: { [path]: { column: "running", since, alertedAt: NOW, kickedAt: null } },
    };
    secondBox.issues.push(boardIssue(60, `<!-- auto-loop-board ${JSON.stringify(alerted)} -->`));
    const secondWarnings: string[] = [];
    await runReconcile(reconcileIo(secondBox, [specFile(path)], secondWarnings));
    expect(wecomPosts(secondBox)).toHaveLength(0);

    const thirdBox = world();
    thirdBox.issues.push(issueFrom(loop(path, { status: "in_review", prNumber: 12 }), 4));
    thirdBox.issues.push(
      boardIssue(
        60,
        `<!-- auto-loop-board ${JSON.stringify({
          version: 1,
          lastRunAt: null,
          lastDigestDate: "2026-12-13",
          stages: { [path]: { column: "in_review", since: minutesAgo(NOW, 100), alertedAt: null, kickedAt: null } },
        })} -->`,
      ),
    );
    thirdBox.pulls.push({ number: 12, state: "open", merged: false, body: `Spec: ${path}\n`, labels: [], files: [{ filename: "src/x.ts" }] });
    const thirdWarnings: string[] = [];
    await runReconcile(reconcileIo(thirdBox, [specFile(path)], thirdWarnings));
    expect(wecomPosts(thirdBox)).toHaveLength(1);
  });

  it("AC-12: 日报在本地小时 ≥ digestHour 且当天未发时发送,同一天第二次不发", async () => {
    const morning = "2026-12-13T01:30:00.000Z";
    const box = world();
    seedActiveRun(box);
    box.issues.push(boardIssue(70));
    const warnings: string[] = [];
    const io = reconcileIo(box, [specFileAuto("specs/P-21-active.md")], warnings);
    const first = await runReconcile({ ...io, now: () => morning });
    expect(first.exitCode).toBe(0);
    expect(wecomPosts(box).some((call) => (call.body ?? "").includes("事件:日报"))).toBe(true);

    const dupBox = world();
    seedActiveRun(dupBox);
    dupBox.issues.push(
      boardIssue(
        70,
        `<!-- auto-loop-board ${JSON.stringify({ version: 1, lastRunAt: morning, lastDigestDate: "2026-12-13", stages: {} })} -->`,
      ),
    );
    const dupWarnings: string[] = [];
    await runReconcile({ ...reconcileIo(dupBox, [specFileAuto("specs/P-21-active.md")], dupWarnings), now: () => morning });
    expect(wecomPosts(dupBox).filter((call) => (call.body ?? "").includes("事件:日报"))).toHaveLength(0);
  });

  it("AC-12: 本地小时 < digestHour 不发日报;发送失败下次再试", async () => {
    const early = "2026-12-13T00:30:00.000Z";
    const box = world();
    seedActiveRun(box);
    box.issues.push(boardIssue(71));
    const warnings: string[] = [];
    await runReconcile({ ...reconcileIo(box, [specFileAuto("specs/P-21-active.md")], warnings), now: () => early });
    expect(wecomPosts(box).some((call) => (call.body ?? "").includes("事件:日报"))).toBe(false);

    const failBox = world();
    seedActiveRun(failBox);
    failBox.webhookStatus = 500;
    failBox.issues.push(boardIssue(72));
    const failWarnings: string[] = [];
    await runReconcile({ ...reconcileIo(failBox, [specFileAuto("specs/P-21-active.md")], failWarnings), now: () => "2026-12-13T02:00:00.000Z" });
    const retryBox = world();
    seedActiveRun(retryBox);
    retryBox.issues.push(boardIssue(72));
    const retryWarnings: string[] = [];
    await runReconcile({
      ...reconcileIo(retryBox, [specFileAuto("specs/P-21-active.md")], retryWarnings),
      now: () => "2026-12-13T02:10:00.000Z",
    });
    expect(wecomPosts(retryBox).some((call) => (call.body ?? "").includes("事件:日报"))).toBe(true);
  });

  it("AC-13: 未配置 webhook 时跳过通知与日报,其他流程照常,退出码 0", async () => {
    const box = world();
    seedActiveRun(box);
    const warnings: string[] = [];
    const result = await runReconcile(
      reconcileIo(box, [specFileAuto("specs/P-21-active.md")], warnings, { WECOM_WEBHOOK_URL: "" }),
    );
    expect(result.exitCode).toBe(0);
    expect(wecomPosts(box)).toHaveLength(0);
    expect(box.issues.some((issue) => issue.labels.some((label) => label.name === "auto-loop-board"))).toBe(true);
  });

  it("AC-16: 没有看板 Issue 时创建并写入正文", async () => {
    const box = world();
    seedActiveRun(box);
    const warnings: string[] = [];
    const result = await runReconcile(reconcileIo(box, [specFileAuto("specs/P-21-active.md")], warnings));
    expect(result.exitCode).toBe(0);
    const board = box.issues.find((issue) => issue.labels.some((label) => label.name === "auto-loop-board"));
    expect(board).toBeDefined();
    expect(board?.body).toContain("<!-- auto-loop-board ");
  });

  it("AC-16: 已有一个看板时只 PATCH 它;有两个时只写编号小的", async () => {
    const box = world();
    seedActiveRun(box);
    box.issues.push(boardIssue(20, "旧 20\n"), boardIssue(10, "旧 10\n"));
    const warnings: string[] = [];
    await runReconcile(reconcileIo(box, [specFileAuto("specs/P-21-active.md")], warnings));
    const patched = box.issues.filter((issue) => issue.body.includes("更新于"));
    expect(patched.map((issue) => issue.number)).toEqual([10]);
    expect(box.issues.find((issue) => issue.number === 20)?.body).toBe("旧 20\n");
  });

  it("AC-17: 看板有未完成项时安排计时,delay 与 workflow 来自配置", async () => {
    const box = world();
    seedActiveRun(box);
    box.issues.push(boardIssue(80));
    const warnings: string[] = [];
    await runReconcile(reconcileIo(box, [specFileAuto("specs/P-21-active.md")], warnings));
    expect(timerDispatches(box)).toHaveLength(1);
    const body = JSON.parse(timerDispatches(box)[0]?.body ?? "{}") as { inputs?: Record<string, string> };
    expect(body.inputs?.delay_minutes).toBe("30");
    expect(body.inputs?.workflow).toBe("auto-loop-reconcile.yml");
  });

  it("AC-17: 全部 done 或看板为空时不安排计时", async () => {
    const empty = world();
    const emptyWarnings: string[] = [];
    await runReconcile(reconcileIo(empty, [], emptyWarnings));
    expect(timerDispatches(empty)).toHaveLength(0);

    const doneBox = world();
    const path = "specs/P-99-done.md";
    doneBox.issues.push(issueFrom(loop(path, { status: "done" }), 99, { closedAt: NOW }));
    doneBox.issues.push(boardIssue(81));
    const doneWarnings: string[] = [];
    await runReconcile(reconcileIo(doneBox, [specFile(path)], doneWarnings));
    expect(timerDispatches(doneBox)).toHaveLength(0);
  });

  it("AC-18: GitHub 返回 401 或 403 时退出码 1,不安排计时,不发通知", async () => {
    const box = world();
    seedActiveRun(box);
    box.authFailPath = "/issues";
    const warnings: string[] = [];
    const result = await runReconcile(reconcileIo(box, [specFileAuto("specs/P-21-active.md")], warnings));
    expect(result.exitCode).toBe(1);
    expect(timerDispatches(box)).toHaveLength(0);
    expect(wecomPosts(box)).toHaveLength(0);
  });

  it("AC-19: 警告里不含 GITHUB_TOKEN 与 webhook 原文", async () => {
    const box = world();
    box.dispatchKickStatus = 500;
    const path = "specs/P-05-redact.md";
    box.issues.push(issueFrom(loop(path, { status: "running", agentId: "a", runId: "r", round: 1 }), 5));
    box.issues.push(
      boardIssue(
        90,
        `<!-- auto-loop-board ${JSON.stringify({
          version: 1,
          lastRunAt: null,
          lastDigestDate: null,
          stages: { [path]: { column: "running", since: minutesAgo(NOW, 130), alertedAt: null, kickedAt: null } },
        })} -->`,
      ),
    );
    const warnings: string[] = [];
    await runReconcile(reconcileIo(box, [specFile(path)], warnings));
    const blob = warnings.join("\n");
    expect(blob).not.toContain(TOKEN);
    expect(blob).not.toContain(WEBHOOK);

    const netBox = world();
    netBox.webhookThrow = true;
    seedActiveRun(netBox);
    netBox.issues.push(boardIssue(91));
    const netWarnings: string[] = [];
    await runReconcile(reconcileIo(netBox, [specFileAuto("specs/P-21-active.md")], netWarnings));
    expect(netWarnings.join("\n")).not.toContain(WEBHOOK);
  });

  it("AC-20: reconcile workflow 触发、permissions、并发组、if、environment 按 3.10", () => {
    const yaml = readFileSync(RECONCILE_WORKFLOW, "utf8");
    expect(yaml).toContain("workflow_dispatch:");
    expect(yaml).toContain('workflows: ["Auto Loop Dispatch", "Auto Loop Adjudicate"]');
    expect(yaml).toContain('cron: "7,37 * * * *"');
    const permissions = yaml.slice(yaml.indexOf("permissions:"), yaml.indexOf("concurrency:"));
    expect([...permissions.matchAll(/^ {2}([a-z-]+):\s*(\S+)/gm)].map((match) => [match[1], match[2]])).toEqual([
      ["contents", "read"],
      ["issues", "write"],
      ["pull-requests", "read"],
      ["actions", "write"],
    ]);
    expect(yaml).toContain("group: auto-loop-reconcile");
    expect(yaml).toContain("cancel-in-progress: false");
    expect(yaml).toContain("environment: auto-loop");
    expect(yaml).toContain("vars.AUTO_LOOP_ENABLED == 'true'");
    const secretRefs = [...yaml.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((match) => match[1]);
    expect([...new Set(secretRefs)].sort()).toEqual(["GITHUB_TOKEN", "WECOM_WEBHOOK_URL"]);
    const runBlocks = [...yaml.matchAll(/run:\s*\|?([\s\S]*?)(?=\n {6}-|\n {4}\S|\njobs:|\n*$)/g)];
    const runLine = yaml.match(/run: node .github\/scripts\/auto-loop\/reconcile\.ts/)?.[0] ?? "";
    expect(runLine.includes("${{")).toBe(false);
    expect([...yaml.matchAll(/uses: actions\/[a-z-]+@([0-9a-f]{40})/g)].every((match) => match[1]?.length === 40)).toBe(true);
    expect(runBlocks.length).toBeGreaterThan(0);
  });

  it("AC-21: retry-timer.ts 白名单同步包含 auto-loop-reconcile.yml", () => {
    const source = readFileSync(".github/scripts/auto-loop/retry-timer.ts", "utf8");
    expect(source).toContain("auto-loop-reconcile.yml");
    const timerYaml = readFileSync(".github/workflows/auto-loop-retry-timer.yml", "utf8");
    expect(timerYaml).toContain("auto-loop-reconcile.yml");
  });

  it("AC-22: reconcile.ts 源码里不出现仓库所有者名、仓库名和项目名", () => {
    const text = readFileSync(".github/scripts/auto-loop/reconcile.ts", "utf8");
    expect(text).not.toMatch(/lumi/i);
    expect(text).not.toMatch(/lenaqiao/i);
    expect(text).toMatch(/REPO/);
  });

  it("AC-23: reconcile 不写跟踪 Issue 与 PR(仅 PATCH 看板 Issue)", async () => {
    const box = world();
    const path = "specs/P-21-active.md";
    box.issues.push(issueFrom(loop(path, { status: "running", agentId: "a", runId: "r", round: 1, prNumber: 44 }), 21));
    box.pulls.push({ number: 44, state: "open", merged: false, body: `Spec: ${path}\n`, labels: [], files: [{ filename: "src/a.ts" }] });
    const warnings: string[] = [];
    await runReconcile(reconcileIo(box, [specFileAuto(path)], warnings));
    const board = box.issues.find((issue) => issue.labels.some((label) => label.name === "auto-loop-board"));
    const boardPatches = box.recorded.filter((call) => call.method === "PATCH" && call.url.endsWith(`/issues/${board?.number}`));
    expect(boardPatches.length).toBeGreaterThanOrEqual(1);
    const otherPatches = box.recorded.filter(
      (call) => call.method === "PATCH" && call.url.includes("/issues/") && !call.url.endsWith(`/issues/${board?.number}`),
    );
    expect(otherPatches).toHaveLength(0);
    expect(box.recorded.some((call) => call.method === "PUT" && call.url.endsWith("/merge"))).toBe(false);
    expect(
      box.recorded.some((call) => call.method === "POST" && call.url.includes("/labels") && !call.url.endsWith("/labels")),
    ).toBe(false);
  });
});