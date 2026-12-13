import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  mergeDecisionAllowsSquash,
  parseAcceptDecision,
  pickCandidate,
  planAcceptFollowUp,
  planAcceptJudgeRetry,
  planRequestedPr,
  pickGithubOutputs,
  runAcceptMerge,
  runAcceptOwnerOnly,
  handleAcceptSlashComment,
  type AcceptDecision,
  type SmokeSummary,
} from "../../.github/scripts/auto-loop/accept.ts";
import { parseBoardConfig, planKicks, renderBoard, type BoardItem, type BoardStage } from "../../.github/scripts/auto-loop/board.ts";
import { gitChildPlan } from "../../.github/scripts/auto-loop/accept-judge.ts";
import { classifyClaudeRun, claudeArgs } from "../../.github/scripts/auto-loop/claude-cli.ts";
import { autoMergeEnabled, routeVerdict, type GateSnapshot } from "../../.github/scripts/auto-loop/adjudicate.ts";
import { runAcceptJudge, judgeWorkspaceIsReadOnly, type AcceptJudgeIO } from "../../.github/scripts/auto-loop/accept-judge.ts";
import { runRetryTimer } from "../../.github/scripts/auto-loop/retry-timer.ts";
import {
  ACCEPTANCE,
  BOARD_BASE,
  PR,
  REPO,
  SHA_A,
  SHA_B,
  SPEC,
  ISSUE,
  OWNER,
  TOKEN,
  WEBHOOK,
  NOW,
  boardConfig,
  candidate,
  readyPull,
  tracked,
  validOutputs,
  world,
  type AcceptWorld,
  type GithubFn,
  type PickPull,
} from "./auto-10-harness.ts";

const ACCEPT_WORKFLOW = ".github/workflows/auto-loop-accept.yml";
const TIMER_WORKFLOW = ".github/workflows/auto-loop-retry-timer.yml";

function decision(status: AcceptDecision["status"], steps: AcceptDecision["steps"]): AcceptDecision {
  return { status, summary: "摘要", steps };
}

describe("AUTO-10 验收与合并", () => {
  describe("pick", () => {
    it("AC-1: 候选须满足 3.2 规则,多选最小 PR 号,requested 时只看该 PR", () => {
      const config = boardConfig();
      const baseTracked = [tracked({ status: "in_review", prNumber: PR })];
      const good = pickCandidate({
        pulls: [readyPull()],
        tracked: baseTracked,
        config,
        requested: null,
      });
      expect(good).toMatchObject({ prNumber: PR, specPath: SPEC, headSha: SHA_A });

      const path7 = "specs/P-07.md";
      const smaller = pickCandidate({
        pulls: [
          readyPull({ number: 99 }),
          readyPull({ number: 7, body: `Spec: ${path7}\n`, files: ["src/b.ts"] }),
        ],
        tracked: [
          tracked({ status: "in_review", prNumber: 7, spec: path7 }),
          tracked({ status: "in_review", prNumber: 99, spec: "specs/P-99.md" }),
        ],
        config,
        requested: null,
      });
      expect(smaller?.prNumber).toBe(7);

      const onlyRequested = pickCandidate({
        pulls: [readyPull({ number: 99 }), readyPull({ number: 7 })],
        tracked: [tracked({ prNumber: 7 }), tracked({ prNumber: 99 })],
        config,
        requested: 99,
      });
      expect(onlyRequested?.prNumber).toBe(99);

      const negatives: PickPull[] = [
        readyPull({ draft: true }),
        readyPull({ labels: new Set(["ready-to-merge", "needs-owner"]) }),
        readyPull({ labels: new Set(["ready-to-merge", "accept-failed"]) }),
        readyPull({ body: "没有 Spec 行\n" }),
        readyPull({ state: "closed" }),
      ];
      for (const pull of negatives) {
        expect(
          pickCandidate({ pulls: [pull], tracked: baseTracked, config, requested: null }),
          JSON.stringify(pull),
        ).toBeNull();
      }
      expect(
        pickCandidate({
          pulls: [readyPull()],
          tracked: [tracked({ status: "running" })],
          config,
          requested: null,
        }),
      ).toBeNull();
    });

    it("AC-2: ownerOnly 改动走 3.6,不进入 verify 输出", async () => {
      const box = world();
      const cand = candidate({ ownerOnly: true });
      const outputs = await runAcceptOwnerOnly({
        repo: REPO,
        token: TOKEN,
        webhook: WEBHOOK,
        candidate: cand,
        files: [".github/workflows/x.yml"],
        issueNumber: ISSUE,
        prNumber: PR,
        github: (async (method: string, path: string, body?: unknown) => {
          box.recorded.push({ method, url: path, body: body === undefined ? undefined : JSON.stringify(body) });
          if (path.endsWith("/labels") && method === "POST") {
            const labels = (body as { labels: string[] }).labels;
            for (const name of labels) box.labels.add(name);
            const pull = box.pulls.get(PR);
            if (pull) for (const name of labels) pull.labels.add(name);
            return { kind: "ok" as const };
          }
          if (path.includes("/issues/comments") && method === "POST") {
            box.comments.push({ number: box.comments.length + 1, body: (body as { body: string }).body, user: "bot" });
            return { kind: "ok" as const };
          }
          if (path.includes("/issues/") && method === "PATCH") {
            const issue = box.issues.get(ISSUE);
            if (issue && body && typeof body === "object" && "body" in body) issue.body = (body as { body: string }).body;
            return { kind: "ok" as const };
          }
          if (path.endsWith("/dispatches") && method === "POST") return { kind: "ok" as const };
          return { kind: "ok" as const };
        }) satisfies GithubFn,
        deliverWecom: async (content: string) => {
          box.webhookBodies.push(content);
          return { kind: "sent" as const };
        },
      });
      expect(outputs).toEqual({ handledOwnerOnly: true, githubOutputs: null });
      expect([...box.pulls.get(PR)?.labels ?? []]).toContain("needs-owner");
      expect(box.comments.some((item) => item.body.includes("自动化本身"))).toBe(true);
      expect(box.issues.get(ISSUE)?.body).toContain("needs_human");
      expect(box.webhookBodies.length).toBe(1);
      expect(pickGithubOutputs(candidate({ ownerOnly: true }))).toBeNull();
    });

    it("AC-3: PR 号、SHA、spec 路径格式不合法时不输出", () => {
      expect(pickGithubOutputs(candidate({ prNumber: 0 }))).toBeNull();
      expect(pickGithubOutputs(candidate({ headSha: "short" }))).toBeNull();
      expect(pickGithubOutputs(candidate({ specPath: "docs/x.md" }))).toBeNull();
      expect(pickGithubOutputs(candidate())).toEqual(validOutputs());
    });
  });

  it("AC-4: auto-loop-accept.yml verify job 权限与检出约束", () => {
    expect(existsSync(ACCEPT_WORKFLOW)).toBe(true);
    const yaml = readFileSync(ACCEPT_WORKFLOW, "utf8");
    const verifyBlock = yaml.slice(yaml.indexOf("verify:"), yaml.indexOf("judge:"));
    expect(verifyBlock).toContain("permissions:");
    expect(verifyBlock).toMatch(/contents:\s*read/);
    expect(verifyBlock).not.toContain("environment:");
    const secretRefs = [...verifyBlock.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((match) => match[1]);
    expect(secretRefs).toEqual([]);
    expect(verifyBlock).toContain("persist-credentials: false");
    expect(verifyBlock).toMatch(/ref:\s*\$\{\{\s*needs\.pick\.outputs\.sha\s*\}\}/);
  });

  describe("judge", () => {
    it("AC-9: judge 工作区只有允许的材料,Claude 参数沿用 claudeArgs", async () => {
      const schemaPath = ".github/auto-loop/accept-decision.schema.json";
      expect(existsSync(schemaPath)).toBe(true);
      const schema = readFileSync(schemaPath, "utf8");
      const args = claudeArgs(schema, ".github/auto-loop/accept-prompt.md");
      expect(args[args.indexOf("--tools") + 1]).toBe("Read,Grep,Glob");

      const seen: string[] = [];
      const io: AcceptJudgeIO = {
        repo: REPO,
        token: TOKEN,
        repoRoot: process.cwd(),
        specPath: SPEC,
        specText: "# spec",
        resultsJson: "{}",
        screenshots: ["1.png"],
        changedFiles: ["src/a.ts"],
        prSourcesDir: "/tmp/pr-src",
        runClaude: async (request: { cwdFiles: string[] }) => {
          seen.push(...request.cwdFiles);
          return { exitCode: 0, stdout: "{}", stderr: "", timedOut: false };
        },
        listDir: (dir: string) => (dir === "/tmp/pr-src" ? ["src/a.ts", "tests/b.test.ts"] : []),
      };
      const allowed = judgeWorkspaceIsReadOnly(io);
      expect(allowed.ok).toBe(true);
      await runAcceptJudge(io);
      expect(seen.every((name) => ["results.json", "1.png", "changed-files.txt", SPEC].includes(name) || name.endsWith(".md"))).toBe(
        true,
      );
      expect(seen.some((name) => name.includes("src/a.ts") && !name.endsWith("changed-files.txt"))).toBe(false);
    });

    it("AC-10: 结构非法、含令牌原文、build 或 start 失败却 pass 时按 human 处理", () => {
      const smokeBad: SmokeSummary = { buildOk: false, startOk: true };
      expect(parseAcceptDecision("", smokeBad).kind).toBe("human");
      expect(parseAcceptDecision('{"status":"pass","summary":"x","steps":[]}', smokeBad).kind).toBe("human");
      const token = "ghp_test_token_value";
      expect(parseAcceptDecision(JSON.stringify({ status: "pass", summary: token, steps: [] }), { buildOk: true, startOk: true }).kind).toBe(
        "human",
      );
      expect(
        parseAcceptDecision(
          JSON.stringify({
            status: "pass",
            summary: "过",
            steps: [{ step: "s", result: "pass", evidence: "1" }],
          }),
          { buildOk: true, startOk: false },
        ).kind,
      ).toBe("human");
    });

    it("AC-11: 额度或限流安排 60 分钟后重跑,同一 PR 第 3 次转人工", () => {
      expect(planAcceptJudgeRetry(1)).toEqual({ kind: "schedule", minutes: 60, acceptRetryCount: 1 });
      expect(planAcceptJudgeRetry(2)).toEqual({ kind: "schedule", minutes: 60, acceptRetryCount: 2 });
      expect(planAcceptJudgeRetry(3).kind).toBe("human");
    });
  });

  describe("merge", () => {
    it("AC-12: 全部合并条件成立才应合并,sha 参数等于 pick 时 head SHA", () => {
      const passDecision = decision("pass", [{ step: "1", result: "pass", evidence: "1" }]);
      const localOnly = decision("pass", [
        { step: "1", result: "pass", evidence: "1" },
        { step: "2", result: "local_only", evidence: "2" },
      ]);
      const base = {
        decision: passDecision,
        pickSha: SHA_A,
        pr: { state: "open" as const, headSha: SHA_A, labels: new Set(["ready-to-merge"]), mergeable: true },
        autoAcceptEnabled: true,
      };
      expect(mergeDecisionAllowsSquash(base)).toBe(true);
      expect(mergeDecisionAllowsSquash({ ...base, decision: localOnly })).toBe(true);
      expect(mergeDecisionAllowsSquash({ ...base, autoAcceptEnabled: false })).toBe(false);
      expect(mergeDecisionAllowsSquash({ ...base, pr: { ...base.pr, headSha: SHA_B } })).toBe(false);
      expect(mergeDecisionAllowsSquash({ ...base, pr: { ...base.pr, mergeable: false } })).toBe(false);
      expect(
        mergeDecisionAllowsSquash({
          ...base,
          decision: decision("fail", [{ step: "1", result: "fail", evidence: "1" }]),
        }),
      ).toBe(false);
    });

    it("AC-13: 合并后关闭跟踪 Issue,local_only 清单与 needs-local-check,并触发派活与调度员", async () => {
      const box = world();
      let mergeSha = "";
      const result = await runAcceptMerge({
        repo: REPO,
        token: TOKEN,
        webhook: WEBHOOK,
        candidate: candidate(),
        decision: decision("pass", [
          { step: "a", result: "pass", evidence: "1" },
          { step: "b", result: "local_only", evidence: "2" },
        ]),
        autoAcceptEnabled: true,
        hasMoreCandidates: false,
        github: async (method: string, path: string, body?: unknown) => {
          if (path.endsWith("/merge") && method === "PUT") mergeSha = (body as { sha: string }).sha;
          return applyAcceptGithub(box, method, path, body);
        },
        deliverWecom: async () => ({ kind: "sent" as const }),
        dispatchWorkflow: async (workflow: string) => {
          box.recorded.push({ method: "POST", url: workflow });
        },
      });
      expect(result.merged).toBe(true);
      expect(mergeSha).toBe(SHA_A);
      expect(box.issues.get(ISSUE)?.body).toContain("done");
      expect(box.comments.some((item) => item.body.includes("待本机核实"))).toBe(true);
      expect([...box.issues.get(ISSUE)?.labels ?? []]).toContain("needs-local-check");
      expect(box.recorded.map((item) => item.url)).toEqual(
        expect.arrayContaining(["auto-loop-dispatch.yml", "auto-loop-reconcile.yml"]),
      );
    });

    it("AC-14: fail 或 human 时改标签与评论,不调用合并", async () => {
      const box = world();
      const result = await runAcceptMerge({
        repo: REPO,
        token: TOKEN,
        webhook: WEBHOOK,
        candidate: candidate(),
        decision: decision("fail", [{ step: "1", result: "fail", evidence: "1.png" }]),
        autoAcceptEnabled: true,
        hasMoreCandidates: false,
        github: async (method: string, path: string, body?: unknown) => applyAcceptGithub(box, method, path, body),
        deliverWecom: async () => ({ kind: "sent" as const }),
        dispatchWorkflow: async () => {},
      });
      expect(result.merged).toBe(false);
      expect(box.mergeCalled).toBe(false);
      expect([...box.pulls.get(PR)?.labels ?? []]).toContain("accept-failed");
      expect(box.comments.some((item) => item.body.includes("1.png"))).toBe(true);
      expect(box.issues.get(ISSUE)?.body).toContain("needs_human");
    });

    it("AC-15: 还有候选时安排 1 分钟后验收,否则不安排", () => {
      expect(planAcceptFollowUp(true)).toEqual({ delayMinutes: 1, workflow: "auto-loop-accept.yml" });
      expect(planAcceptFollowUp(false)).toBeNull();
    });
  });

  it("AC-16: OWNER 在 needs-owner 的 PR 下评论 /验收 才触发,跳过 ownerOnly 判断", async () => {
    const box = world();
    box.pulls.get(PR)?.labels.add("needs-owner");
    const ignored = await handleAcceptSlashComment({
      repo: REPO,
      token: TOKEN,
      owner: OWNER,
      commentAuthor: "other",
      commentBody: "/验收 继续",
      pull: box.pulls.get(PR)!,
      issueNumber: ISSUE,
      github: async () => ({ kind: "ok" as const }),
      dispatchAccept: async () => {
        throw new Error("should not dispatch");
      },
    });
    expect(ignored).toBe("ignored");

    let dispatched = false;
    const triggered = await handleAcceptSlashComment({
      repo: REPO,
      token: TOKEN,
      owner: OWNER,
      commentAuthor: OWNER,
      commentBody: "/验收 请继续",
      pull: box.pulls.get(PR)!,
      issueNumber: ISSUE,
      github: (async (method: string, path: string) => {
        if (path.endsWith("/labels") && method === "DELETE") {
          box.pulls.get(PR)?.labels.delete("needs-owner");
        }
        return { kind: "ok" as const };
      }) satisfies GithubFn,
      dispatchAccept: async (pr: number) => {
        dispatched = true;
        expect(pr).toBe(PR);
        expect(
          pickCandidate({
            pulls: [readyPull({ labels: new Set(["ready-to-merge"]), files: [".github/x.yml"] })],
            tracked: [tracked()],
            config: boardConfig(),
            requested: PR,
            skipOwnerOnly: true,
          })?.ownerOnly,
        ).toBe(true);
      },
    });
    expect(triggered).toBe("triggered");
    expect(dispatched).toBe(true);
    expect(box.pulls.get(PR)?.labels.has("needs-owner")).toBe(false);
  });

  it("AC-17: ready_to_merge 卡住时 planKicks 触发 auto-loop-accept.yml 且 kickedAt 不重复踢", () => {
    const stalls = [{ specPath: SPEC, column: "ready_to_merge" as BoardStage, minutes: 130, reason: "r" }];
    const kicks = planKicks(stalls, {
      version: 1,
      lastRunAt: null,
      lastDigestDate: null,
      stages: { [SPEC]: { column: "ready_to_merge", since: NOW, alertedAt: null, kickedAt: NOW } },
    });
    expect(kicks.filter((kick) => kick.specPath === SPEC)).toHaveLength(0);
    const fresh = planKicks(stalls, { version: 1, lastRunAt: null, lastDigestDate: null, stages: {} });
    expect(fresh).toEqual([{ specPath: SPEC, workflow: "auto-loop-accept.yml" }]);
  });

  it("AC-18: retry-timer 白名单含 auto-loop-accept.yml,acceptance baseUrl 须本机地址", async () => {
    const timerSource = readFileSync(".github/scripts/auto-loop/retry-timer.ts", "utf8");
    expect(timerSource).toContain("auto-loop-accept.yml");
    const timerYaml = readFileSync(TIMER_WORKFLOW, "utf8");
    expect(timerYaml).toContain("auto-loop-accept.yml");

    const raw = { ...BOARD_BASE, acceptance: ACCEPTANCE };
    expect(parseBoardConfig(raw).ok).toBe(true);
    const bad = {
      ...raw,
      acceptance: { ...ACCEPTANCE, baseUrl: "https://example.test" },
    };
    expect(parseBoardConfig(bad).ok).toBe(false);

    const ghCalls: string[][] = [];
    const code = await runRetryTimer({
      repo: REPO,
      token: TOKEN,
      delay: "1",
      workflow: "auto-loop-accept.yml",
      sleep: async () => {},
      runGh: async (args) => {
        ghCalls.push([...args]);
        return 0;
      },
    });
    expect(code).toBe(0);
    expect(ghCalls).toEqual([["workflow", "run", "auto-loop-accept.yml", "-R", REPO, "--ref", "main"]]);
  });

  it("AC-19: R0/R1 自动合并路由不变,accept 新增源码不含仓库所有者名与项目名", () => {
    const gates: GateSnapshot = { ci: "pass", scope: "pass", size: "pass", kimi: "pass" };
    const passDecision = {
      status: "pass" as const,
      reason: "过",
      developerPrompt: null,
      humanQuestion: null,
      acResults: [{ id: "AC-1", verdict: "met" as const, evidence: "e" }],
    };
    expect(routeVerdict({ gates, claude: { kind: "decision", decision: passDecision }, risk: "R0", autoMergeEnabled: true, round: 1, cursorQuota: false, mergeFailure: null }).action).toBe("auto_merge");
    expect(routeVerdict({ gates, claude: { kind: "decision", decision: passDecision }, risk: "R1", autoMergeEnabled: true, round: 1, cursorQuota: false, mergeFailure: null }).action).toBe("auto_merge");
    expect(autoMergeEnabled("true")).toBe(true);
    expect(
      classifyClaudeRun(
        {
          exitCode: 0,
          stdout: JSON.stringify({
            structured_output: {
              status: passDecision.status,
              reason: passDecision.reason,
              developer_prompt: passDecision.developerPrompt,
              human_question: passDecision.humanQuestion,
              ac_results: passDecision.acResults,
            },
          }),
        },
        TOKEN,
      ).kind,
    ).not.toBe("invalid");

    for (const file of [".github/scripts/auto-loop/accept.ts", ".github/scripts/auto-loop/accept-smoke.ts", ".github/scripts/auto-loop/accept-judge.ts"]) {
      expect(existsSync(file)).toBe(true);
      const text = readFileSync(file, "utf8");
      expect(text).not.toMatch(/lumi/i);
      expect(text).not.toMatch(/lenaqiao/i);
      expect(text).toMatch(/REPO/);
    }
  });

  it("AC-1: pr 输入不是正整数时停止,不挑选其他候选", () => {
    expect(planRequestedPr(undefined)).toEqual({ action: "pick", requested: null });
    expect(planRequestedPr("")).toEqual({ action: "pick", requested: null });
    expect(planRequestedPr("  ")).toEqual({ action: "pick", requested: null });
    expect(planRequestedPr("44")).toEqual({ action: "pick", requested: 44 });
    expect(planRequestedPr("0")).toEqual({ action: "stop" });
    expect(planRequestedPr("abc")).toEqual({ action: "stop" });
    expect(planRequestedPr("-3")).toEqual({ action: "stop" });
  });

  it("AC-10: 结论超出 schema(多余字段、空步骤、超长摘要)时按 human 处理", () => {
    const smoke = { buildOk: true, startOk: true };
    const ok = { status: "pass", summary: "过", steps: [{ step: "打开首页", result: "pass", evidence: "1" }] };
    expect(parseAcceptDecision(JSON.stringify(ok), smoke).kind).toBe("decision");
    expect(parseAcceptDecision(JSON.stringify({ ...ok, extra: 1 }), smoke).kind).toBe("human");
    expect(parseAcceptDecision(JSON.stringify({ ...ok, steps: [{ step: "", result: "pass", evidence: "1" }] }), smoke).kind).toBe("human");
    expect(parseAcceptDecision(JSON.stringify({ ...ok, steps: [{ step: "s", result: "pass", evidence: "" }] }), smoke).kind).toBe("human");
    expect(parseAcceptDecision(JSON.stringify({ ...ok, steps: [{ step: "s", result: "pass", evidence: "1", note: "x" }] }), smoke).kind).toBe("human");
    expect(parseAcceptDecision(JSON.stringify({ ...ok, summary: "字".repeat(1001) }), smoke).kind).toBe("human");
  });

  it("AC-12: 重读 PR 失败时不合并,评论原因并保持标签", async () => {
    const box = world();
    const result = await runAcceptMerge({
      repo: REPO,
      token: TOKEN,
      webhook: WEBHOOK,
      candidate: candidate(),
      decision: decision("pass", [{ step: "1", result: "pass", evidence: "1" }]),
      autoAcceptEnabled: true,
      hasMoreCandidates: true,
      github: async (method: string, path: string, body?: unknown) => {
        box.recorded.push({ method, url: path, body: body === undefined ? undefined : JSON.stringify(body) });
        if (path.endsWith("/merge")) box.mergeCalled = true;
        if (method === "POST" && path.includes("/issues/comments") && body && typeof body === "object" && "body" in body) {
          box.comments.push({ number: box.comments.length + 1, body: (body as { body: string }).body, user: "bot" });
        }
        return { kind: "ok" as const };
      },
      deliverWecom: async () => ({ kind: "sent" as const }),
      dispatchWorkflow: async () => {},
    });
    expect(result.merged).toBe(false);
    expect(box.mergeCalled).toBe(false);
    expect([...box.pulls.get(PR)?.labels ?? []]).toEqual(["ready-to-merge"]);
    expect(box.comments.some((item) => item.body.includes("不合并"))).toBe(true);
    expect(box.recorded.some((item) => item.url.includes("auto-loop-retry-timer.yml"))).toBe(true);
  });

  it("AC-13: needs-local-check 加在跟踪 Issue 上", async () => {
    const labelPaths: string[] = [];
    await runAcceptMerge({
      repo: REPO,
      token: TOKEN,
      webhook: WEBHOOK,
      candidate: candidate(),
      decision: decision("pass", [
        { step: "a", result: "pass", evidence: "1" },
        { step: "b", result: "local_only", evidence: "2" },
      ]),
      autoAcceptEnabled: true,
      hasMoreCandidates: false,
      github: async (method: string, path: string) => {
        if (method === "GET" && path.includes("/pulls/")) {
          return {
            kind: "ok" as const,
            body: { state: "open", head: { sha: SHA_A }, labels: [{ name: "ready-to-merge" }], mergeable: true },
          };
        }
        if (method === "POST" && path.endsWith("/labels")) labelPaths.push(path);
        return { kind: "ok" as const };
      },
      deliverWecom: async () => ({ kind: "sent" as const }),
      dispatchWorkflow: async () => {},
    });
    expect(labelPaths).toEqual([`/repos/${REPO}/issues/${ISSUE}/labels`]);
  });

  it("AC-2: 等你决定且原因是改动涉及自动化本身时提示评论 /验收 继续", () => {
    const base: BoardItem = {
      specPath: SPEC,
      specId: "P-44",
      title: "演示",
      column: "needs_human",
      phase: null,
      issueNumber: ISSUE,
      prNumber: PR,
      waitingFor: [],
      lastError: "这份改动涉及自动化本身(.github/x.yml),按约定等你看过再合并。",
      doneAt: null,
    };
    const body = renderBoard(
      [base, { ...base, specPath: "specs/P-45.md", specId: "P-45", lastError: "别的原因", prNumber: 45 }],
      { version: 1, lastRunAt: null, lastDigestDate: null, stages: {} },
      boardConfig(),
      NOW,
      {},
    );
    const hinted = body.split("\n").find((line) => line.includes("P-44"));
    const plain = body.split("\n").find((line) => line.includes("P-45"));
    expect(hinted?.endsWith("评论 /验收 继续")).toBe(true);
    expect(plain?.includes("评论 /验收 继续")).toBe(false);
  });

  it("AC-9: 浅取认证头只在环境变量里,不进入命令参数", () => {
    const planned = gitChildPlan(TOKEN, "/usr/bin", ["fetch", "--depth", "1", "origin", SHA_A]);
    const args = planned.args.join(" ");
    expect(args).not.toContain(TOKEN);
    expect(args).not.toContain("extraheader");
    expect(planned.args).toEqual(["fetch", "--depth", "1", "origin", SHA_A]);
    const header = planned.env.GIT_CONFIG_VALUE_0 ?? "";
    expect(planned.env.GIT_CONFIG_COUNT).toBe("1");
    expect(planned.env.GIT_CONFIG_KEY_0).toBe("http.extraheader");
    expect(header.startsWith("AUTHORIZATION: basic ")).toBe(true);
    expect(header).toContain(Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
  });
});

function applyAcceptGithub(box: AcceptWorld, method: string, path: string, body?: unknown): { kind: "ok"; body?: unknown } {
  if (method === "GET" && path.includes("/pulls/") && !path.endsWith("/files")) {
    const pull = box.pulls.get(PR);
    return {
      kind: "ok",
      body: {
        state: pull?.state ?? "open",
        head: { sha: pull?.headSha ?? SHA_A },
        labels: [...(pull?.labels ?? [])].map((name) => ({ name })),
        mergeable: pull?.mergeable ?? true,
      },
    };
  }
  if (method === "PUT" && path.endsWith("/merge")) {
    box.mergeCalled = true;
    return { kind: "ok" };
  }
  if (path.endsWith("/labels") && (method === "POST" || method === "DELETE")) {
    const labels = labelsOf(body);
    const number = numberIn(path);
    const target = number === ISSUE ? box.issues.get(ISSUE)?.labels : box.pulls.get(number ?? PR)?.labels;
    if (target) {
      for (const name of labels) {
        if (method === "POST") target.add(name);
        else target.delete(name);
      }
    }
    return { kind: "ok" };
  }
  if (method === "POST" && path.includes("/issues/comments")) {
    const text = body && typeof body === "object" && "body" in body ? (body as { body: string }).body : "";
    box.comments.push({ number: box.comments.length + 1, body: text, user: "bot" });
    return { kind: "ok" };
  }
  if (method === "PATCH" && path.includes("/issues/")) {
    const issue = box.issues.get(ISSUE);
    if (issue && body && typeof body === "object" && "body" in body) issue.body = (body as { body: string }).body;
    return { kind: "ok" };
  }
  return { kind: "ok" };
}

function labelsOf(body: unknown): string[] {
  if (!body || typeof body !== "object" || !("labels" in body) || !Array.isArray((body as { labels: unknown }).labels)) return [];
  return (body as { labels: unknown[] }).labels.filter((name): name is string => typeof name === "string");
}

function numberIn(path: string): number | null {
  const match = /\/issues\/(\d+)\/labels$/.exec(path);
  if (!match?.[1]) return null;
  return Number(match[1]);
}