import { describe, expect, it } from "vitest";

import {
  autoMergeEnabled,
  classifyClaudeOutput,
  planContinueRound,
  readAdjudicateState,
  routeVerdict,
  scopeGate,
  sizeGate,
  type ClaudeDecision,
  type ClaudeRun,
  type GateSnapshot,
  type RouteInput,
  type RouteResult,
} from "../../.github/scripts/auto-loop/adjudicate.ts";
import { decodeState, encodeState, type LoopState } from "../../.github/scripts/auto-loop/logic.ts";

const NOW = "2026-11-30T17:00:00.000Z";
const SHA = "b".repeat(40);

function allowSpec(lines: readonly string[]): string {
  return [
    "# 示例",
    "## 2. 范围",
    "允许新增或修改:",
    "- `secrets.txt`",
    "",
    "## 6. 涉及文件与依赖",
    "允许新增或修改:",
    ...lines,
    "",
    "允许新增的依赖:无。",
    "明确禁止修改:`secret-after.txt`。",
    "",
    "## 7. 非功能要求",
    "- `ignored-later.ts`",
  ].join("\n");
}

const SPEC = allowSpec([
  "- `src/**`",
  "- `src/*`",
  "- `tests/tools/*.test.ts`",
  "- `.github/scripts/auto-loop/**`",
  "- `AGENTS.md`",
  "- `.env*`",
  "- `package.json`(只加 `lumi` 脚本)、`tsconfig.build.json`(新增)",
]);

function decision(status: ClaudeDecision["status"], patch: Partial<ClaudeDecision> = {}): ClaudeDecision {
  return {
    reason: "验收结论写给人看",
    developerPrompt: status === "fix" ? "请补上失败路径的测试" : null,
    humanQuestion: status === "human" ? "请确认是否放宽文件范围" : null,
    acResults: [{ id: "AC-1", verdict: "met", evidence: "测试名" }],
    ...patch,
    status,
  };
}

function gates(patch: Partial<GateSnapshot> = {}): GateSnapshot {
  return { ci: "pass", scope: "pass", size: "pass", kimi: "pass", ...patch };
}

function route(patch: Partial<RouteInput> = {}): RouteResult {
  return routeVerdict({
    gates: gates(),
    claude: { kind: "decision", decision: decision("pass") },
    risk: "R1",
    autoMergeEnabled: true,
    round: 1,
    cursorQuota: false,
    mergeFailure: null,
    ...patch,
  });
}

function passedOutput(reason = "验收通过"): Record<string, unknown> {
  return {
    status: "pass",
    reason,
    ac_results: [{ id: "AC-1", verdict: "met", evidence: "有测试" }],
  };
}

function runOf(fields: Record<string, unknown>, exitCode = 0): ClaudeRun {
  return { exitCode, stdout: JSON.stringify({ is_error: false, ...fields }) };
}

function oldState(): LoopState {
  return {
    version: 1,
    spec: "specs/M0-02-search-tools.md",
    status: "in_review",
    agentId: "bc-1",
    runId: "run-1",
    prUrl: "https://github.com/example/lumi/pull/4",
    prNumber: 4,
    round: 1,
    launchedAt: NOW,
    updatedAt: NOW,
    lastError: null,
  };
}

describe("AUTO-02 门禁与路由", () => {
  it("AC-5: 范围门禁匹配显式路径、* 与 **,并拒绝未列出的敏感路径", () => {
    const files = [
      "src/agent/loop.ts",
      "src/a.ts",
      "tests/tools/search.test.ts",
      ".github/scripts/auto-loop/adjudicate.ts",
      "AGENTS.md",
      "package.json",
      "tsconfig.build.json",
    ];
    const allowed = scopeGate(files, SPEC);
    expect(allowed.pass).toBe(true);
    expect(allowed.violations).toEqual([]);
    expect(allowed.patterns).not.toContain("lumi");
    expect(allowed.patterns).not.toContain("secrets.txt");
    expect(allowed.patterns).not.toContain("secret-after.txt");
    expect(allowed.patterns).not.toContain("ignored-later.ts");

    const denied = scopeGate(
      [
        "tests/tools/nested/search.test.ts",
        ".github/workflows/ci.yml",
        ".cursor/rules/security.mdc",
        "README.md",
        "secrets.txt",
        "secret-after.txt",
        "ignored-later.ts",
        "lumi",
      ],
      SPEC,
    );
    expect(denied.pass).toBe(false);
    expect(denied.violations).toEqual([
      "tests/tools/nested/search.test.ts",
      ".github/workflows/ci.yml",
      ".cursor/rules/security.mdc",
      "README.md",
      "secrets.txt",
      "secret-after.txt",
      "ignored-later.ts",
      "lumi",
    ]);

    const broad = allowSpec(["- `**`", "- `*`"]);
    const protectedFiles = scopeGate([".github/workflows/ci.yml", ".cursor/rules/a.mdc", "AGENTS.md", "src/a.ts"], broad);
    expect(protectedFiles.violations).toEqual([".github/workflows/ci.yml", ".cursor/rules/a.mdc", "AGENTS.md"]);
    expect(scopeGate(["src/a.ts", "README.md"], broad).pass).toBe(true);
    expect(scopeGate(["src/a/b.ts"], broad).violations).toEqual([]);
    expect(scopeGate(["src/a/b.ts"], allowSpec(["- `src/*`"])).violations).toEqual(["src/a/b.ts"]);
    expect(scopeGate(["src/a/b.ts"], allowSpec(["- `src/**`"])).pass).toBe(true);
  });

  it("AC-5: M1-01 第 6 节「允许新增:」同一行的路径算允许,旧的列表写法照样通过", () => {
    const section = [
      "## 6. 涉及文件与依赖",
      "",
      "允许新增:`src/schemas/report.ts`、`src/schemas/count.ts`、`src/schemas/validate.ts`、`src/schemas/index.ts`、`tests/schemas/**`。",
      "",
      "允许新增的依赖:无(zod 已有)。",
      "",
      "明确禁止修改:`src/agent/`、`src/model/`、`src/tools/`、`src/cli/`、`.github/`、`.cursor/`、`AGENTS.md`、任何 `.env*`、已有测试。",
      "",
    ].join("\n");
    const gate = scopeGate(
      ["src/schemas/report.ts", "tests/schemas/report.test.ts", ".github/workflows/ci.yml"],
      section,
    );
    expect(gate.patterns).toEqual([
      "src/schemas/report.ts",
      "src/schemas/count.ts",
      "src/schemas/validate.ts",
      "src/schemas/index.ts",
      "tests/schemas/**",
    ]);
    expect(gate.violations).toEqual([".github/workflows/ci.yml"]);

    const legacy = scopeGate(["src/a.ts", ".github/workflows/ci.yml"], allowSpec(["- `src/**`"]));
    expect(legacy.pass).toBe(false);
    expect(legacy.violations).toEqual([".github/workflows/ci.yml"]);
    expect(legacy.patterns).toEqual(["src/**"]);
  });

  it("AC-5: .env* 一律不允许,行数排除 pnpm-lock.yaml,超过 1500 不通过", () => {
    const env = scopeGate([".env", ".env.local", "src/.env", "src/not.env"], allowSpec(["- `**`", "- `.env*`"]));
    expect(env.violations).toEqual([".env", ".env.local", "src/.env"]);
    expect(scopeGate(["src/not.env"], allowSpec(["- `**`"])).pass).toBe(true);
    expect(scopeGate(["../.env", "/tmp/.env"], SPEC).pass).toBe(false);

    const atLimit = sizeGate([
      { path: "pnpm-lock.yaml", additions: 5000, deletions: 0 },
      { path: "src/a.ts", additions: 900, deletions: 600 },
    ]);
    expect(atLimit.pass).toBe(true);
    expect(atLimit.countedLines).toBe(1500);
    expect(atLimit.excluded).toEqual(["pnpm-lock.yaml"]);

    const over = sizeGate([
      { path: "pnpm-lock.yaml", additions: 1, deletions: 0 },
      { path: "src/a.ts", additions: 750, deletions: 751 },
    ]);
    expect(over.pass).toBe(false);
    expect(over.countedLines).toBe(1501);
    expect(sizeGate([{ path: "vendor/pnpm-lock.yaml", additions: 1501, deletions: 0 }]).pass).toBe(false);
    expect(sizeGate([{ path: "src/a.ts", additions: -1, deletions: 0 }])).toMatchObject({ pass: false, countedLines: null });
    expect(sizeGate([]).pass).toBe(true);
  });

  it("AC-7: 不合 schema、缺必填、is_error 或非 0 退出码为 invalid", () => {
    expect(classifyClaudeOutput(runOf({ structured_output: passedOutput() })).kind).toBe("decision");
    expect(classifyClaudeOutput({ exitCode: 0, stdout: "不是 json" }).kind).toBe("invalid");
    expect(classifyClaudeOutput(runOf({ is_error: true, structured_output: passedOutput() })).kind).toBe("invalid");
    expect(classifyClaudeOutput(runOf({ structured_output: passedOutput() }, 1)).kind).toBe("invalid");
    expect(classifyClaudeOutput(runOf({ structured_output: { status: "fix", reason: "要改", ac_results: [] } })).kind).toBe(
      "invalid",
    );
    expect(
      classifyClaudeOutput(
        runOf({ structured_output: { status: "human", reason: "要问", human_question: "   ", ac_results: [] } }),
      ).kind,
    ).toBe("invalid");
    expect(classifyClaudeOutput(runOf({ structured_output: { status: "human", reason: "要问", ac_results: [] } })).kind).toBe(
      "invalid",
    );
    expect(classifyClaudeOutput(runOf({ structured_output: { status: "pass", reason: "   ", ac_results: [] } })).kind).toBe(
      "invalid",
    );
    expect(
      classifyClaudeOutput(runOf({ structured_output: { status: "pass", reason: "中".repeat(1001), ac_results: [] } })).kind,
    ).toBe("invalid");
    expect(
      classifyClaudeOutput(
        runOf({
          structured_output: {
            status: "pass",
            reason: "通过",
            ac_results: [{ id: "AC-1", verdict: "MET", evidence: "大小写不对" }],
          },
        }),
      ).kind,
    ).toBe("invalid");
    expect(classifyClaudeOutput(runOf({ structured_output: { status: "pass", reason: "通过" } })).kind).toBe("invalid");
    expect(classifyClaudeOutput(runOf({})).kind).toBe("invalid");
    const longFix = classifyClaudeOutput(
      runOf({
        structured_output: {
          status: "fix",
          reason: "要改",
          developer_prompt: "改".repeat(4001),
          ac_results: [],
        },
      }),
    );
    expect(longFix.kind).toBe("invalid");
    const longQuestion = classifyClaudeOutput(
      runOf({
        structured_output: {
          status: "human",
          reason: "要问",
          human_question: "问".repeat(1001),
          ac_results: [],
        },
      }),
    );
    expect(longQuestion.kind).toBe("invalid");

    const exact = classifyClaudeOutput(
      runOf({
        structured_output: {
          status: "fix",
          reason: "中".repeat(1000),
          developer_prompt: "改".repeat(4000),
          human_question: "问".repeat(1000),
          ac_results: [{ id: "AC-2", verdict: "unmet", evidence: "" }],
          extra: "忽略",
        },
      }),
    );
    expect(exact).toMatchObject({
      kind: "decision",
      decision: { status: "fix", developerPrompt: "改".repeat(4000), humanQuestion: "问".repeat(1000) },
    });
  });

  it("AC-7: 模型正文里的 quota 或 rate limit 不会被判为额度", () => {
    const text = classifyClaudeOutput(
      runOf({
        result: "quota rate limit",
        structured_output: passedOutput("正文里出现 quota 和 rate limit 仍然通过"),
      }),
    );
    expect(text).toMatchObject({ kind: "decision", decision: { status: "pass" } });

    const proseError = classifyClaudeOutput(
      runOf({
        is_error: true,
        result: "API Error: Rate limit reached",
        error: "you hit a rate limit and quota",
      }),
    );
    expect(proseError.kind).toBe("invalid");

    const messageOnly = classifyClaudeOutput(
      runOf({
        is_error: true,
        error: { message: "rate limit exceeded, quota" },
        result: "rate limit",
      }),
    );
    expect(messageOnly.kind).toBe("invalid");

    expect(classifyClaudeOutput({ exitCode: 1, stdout: "quota rate limit" }).kind).toBe("invalid");
    expect(
      classifyClaudeOutput(
        runOf({ is_error: true, api_error_status: 429, result: "API Error: Rate limit reached" }),
      ).kind,
    ).toBe("quota");
    expect(classifyClaudeOutput(runOf({ is_error: true, error: { code: "usage_limit" } })).kind).toBe("quota");
    expect(classifyClaudeOutput(runOf({ error_code: "rate_limit" }, 1)).kind).toBe("quota");
  });

  it("AC-8: Claude 为 quota 时加 auto-loop-retry 且状态不变", () => {
    const result = route({ claude: { kind: "quota" }, round: 2 });
    expect(result).toMatchObject({
      action: "retry",
      issueStatus: null,
      addLabels: ["auto-loop-retry"],
      nextRound: null,
    });
    expect(result.reason).toContain("额度或限流");
  });

  it("AC-8: 追加修改意见遇到 Cursor 额度错误时重试且轮数不增加", () => {
    const result = route({
      claude: { kind: "decision", decision: decision("fix") },
      round: 1,
      cursorQuota: true,
    });
    expect(result).toMatchObject({
      action: "retry",
      issueStatus: null,
      addLabels: ["auto-loop-retry"],
      nextRound: null,
    });
    const exhausted = route({
      claude: { kind: "decision", decision: decision("fix") },
      round: 3,
      cursorQuota: true,
    });
    expect(exhausted.action).toBe("needs_human");
    expect(exhausted.nextRound).toBeNull();
  });

  it("AC-8: Claude 为 invalid 时 needs_human", () => {
    expect(route({ claude: { kind: "invalid" } })).toMatchObject({
      action: "needs_human",
      issueStatus: "needs_human",
      reason: "Claude 输出无法解析",
      addLabels: ["needs-human"],
    });
  });

  it("AC-8: Claude 为 human 时 needs_human 并附上 human_question", () => {
    const result = route({ claude: { kind: "decision", decision: decision("human") } });
    expect(result.action).toBe("needs_human");
    expect(result.reason).toBe("请确认是否放宽文件范围");
    expect(result.issueStatus).toBe("needs_human");
  });

  it("AC-8: pass 且 CI、范围、Kimi、规模通过并且是 R0 或 R1、开关打开时自动合并", () => {
    expect(route().action).toBe("auto_merge");
    expect(route({ risk: "R0" }).action).toBe("auto_merge");
    expect(route({ risk: "R2" }).action).not.toBe("auto_merge");
    expect(route({ risk: null }).action).not.toBe("auto_merge");
    expect(autoMergeEnabled("true")).toBe(true);
    expect(autoMergeEnabled("false")).toBe(false);
    expect(autoMergeEnabled(undefined)).toBe(false);
  });

  it("AC-8: pass 但 R2、Kimi 不可用、开关关闭或合并失败时 ready-to-merge", () => {
    const r2 = route({ risk: "R2" });
    expect(r2.action).toBe("ready_to_merge");
    expect(r2.issueStatus).toBe("in_review");
    expect(r2.r2ReviewNote).toBe(true);
    expect(r2.addLabels).toEqual(["ready-to-merge"]);
    expect(r2.reason).toContain("可以合并");
    expect(r2.reason).toContain("这是 R2,合并前请把 Files changed 从头看一遍");

    const unavailable = route({ gates: gates({ kimi: "unavailable" }) });
    expect(unavailable.action).toBe("ready_to_merge");
    expect(unavailable.reason).toContain("Kimi 审查不可用,本次由 Claude 单独判断,不自动合并");
    expect(unavailable.r2ReviewNote).toBe(false);

    const closed = route({ autoMergeEnabled: false });
    expect(closed.action).toBe("ready_to_merge");
    expect(closed.reason).toContain("AUTO_MERGE_ENABLED 未打开");

    const failed = route({ mergeFailure: { statusCode: 405 } });
    expect(failed.action).toBe("ready_to_merge");
    expect(failed.reason).toContain("自动合并失败,合并接口返回 405");
  });

  it("AC-8: pass 但 CI 或 Kimi 不通过时不会得到 ready-to-merge", () => {
    const ci = route({ gates: gates({ ci: "fail" }), round: 1 });
    expect(ci.action).toBe("followup");
    expect(ci.action).not.toBe("ready_to_merge");
    expect(ci.nextRound).toBe(2);
    expect(ci.addLabels).toEqual(["auto-fixing"]);

    const kimi = route({ gates: gates({ kimi: "fail" }), round: 2 });
    expect(kimi.action).toBe("followup");
    expect(kimi.nextRound).toBe(3);
    expect(kimi.action).not.toBe("ready_to_merge");
  });

  it("AC-8: 其余情况且轮数小于 3 时追加修改意见", () => {
    const result = route({ claude: { kind: "decision", decision: decision("fix") }, round: 1 });
    expect(result).toMatchObject({
      action: "followup",
      issueStatus: "in_review",
      addLabels: ["auto-fixing"],
      nextRound: 2,
    });
  });

  it("AC-8: 其余情况且轮数已到 3 时 needs_human", () => {
    const result = route({ claude: { kind: "decision", decision: decision("fix") }, round: 3 });
    expect(result.action).toBe("needs_human");
    expect(result.reason).toContain("3 轮仍未通过");
    expect(result.reason).toContain("Claude 结论为修改");
    expect(result.nextRound).toBeNull();
    expect(result.addLabels).toEqual(["needs-human"]);
  });

  it("AC-8: 范围不通过直接 needs_human,即使还在第 1 轮", () => {
    const fixing = route({
      gates: gates({ scope: "fail" }),
      claude: { kind: "decision", decision: decision("fix") },
      round: 1,
    });
    expect(fixing.action).toBe("needs_human");
    expect(fixing.reason).toContain("改动超出 spec 允许的文件范围");
    expect(fixing.nextRound).toBeNull();
    expect(fixing.action).not.toBe("followup");

    const passing = route({ gates: gates({ scope: "fail" }) });
    expect(passing.action).toBe("needs_human");
    expect(passing.action).not.toBe("ready_to_merge");
    expect(passing.action).not.toBe("auto_merge");
  });

  it("AC-10: 第 3 轮后不再追加修改意见", () => {
    expect(route({ claude: { kind: "decision", decision: decision("fix") }, round: 2 }).nextRound).toBe(3);
    const third = route({ claude: { kind: "decision", decision: decision("fix") }, round: 3 });
    expect(third.action).toBe("needs_human");
    expect(third.nextRound).toBeNull();
    const fourth = route({ claude: { kind: "decision", decision: decision("fix") }, round: 4 });
    expect(fourth.action).toBe("needs_human");
    expect(fourth.action).not.toBe("followup");
  });

  it("AC-10: /继续 最多放行到第 5 轮", () => {
    expect(planContinueRound(3)).toEqual({ ok: true, round: 4 });
    expect(planContinueRound(4)).toEqual({ ok: true, round: 5 });
    const stopped = planContinueRound(5);
    expect(stopped.ok).toBe(false);
    if (!stopped.ok) expect(stopped.reason).toContain("5");
    expect(planContinueRound(1)).toEqual({ ok: true, round: 2 });
    expect(planContinueRound(-1).ok).toBe(false);
  });

  it("AC-13: 旧版跟踪状态缺少新字段时仍能读出,并按默认值理解", () => {
    const state = oldState();
    const decoded = decodeState(encodeState("给人看的说明", state));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.state).toEqual(state);
    expect(readAdjudicateState(decoded.state)).toEqual({
      pendingFollowup: null,
      lastVerdictSha: null,
      kimiRetries: {},
      lastNotified: null,
    });

    const newer: LoopState = {
      ...state,
      pendingFollowup: { sha: SHA, text: "请补测试" },
      lastVerdictSha: SHA,
      kimiRetries: { [SHA]: 2 },
      lastNotified: { event: "needs_human", sha: SHA },
    };
    const again = decodeState(encodeState("给人看的说明", newer));
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.state).toEqual(newer);
    expect(readAdjudicateState(again.state)).toEqual({
      pendingFollowup: { sha: SHA, text: "请补测试" },
      lastVerdictSha: SHA,
      kimiRetries: { [SHA]: 2 },
      lastNotified: { event: "needs_human", sha: SHA },
    });

    const bad = `说明\n<!-- auto-loop-state ${JSON.stringify({ ...state, pendingFollowup: { sha: "" } })} -->\n`;
    expect(decodeState(bad).ok).toBe(false);
    expect(decodeState(`说明\n<!-- auto-loop-state ${JSON.stringify({ ...state, kimiRetries: { [SHA]: -1 } })} -->\n`).ok).toBe(
      false,
    );
  });

  it("AC-16: 规模不计 tests/** 与 pnpm-lock.yaml", () => {
    const sized = sizeGate([
      { path: "pnpm-lock.yaml", additions: 9000, deletions: 0 },
      { path: "tests/auto-loop/a.test.ts", additions: 2000, deletions: 2000 },
      { path: "tests/nested/b.test.ts", additions: 10, deletions: 0 },
      { path: "src/a.ts", additions: 1500, deletions: 0 },
    ]);
    expect(sized.pass).toBe(true);
    expect(sized.countedLines).toBe(1500);
    expect(sized.excluded).toEqual([
      "pnpm-lock.yaml",
      "tests/auto-loop/a.test.ts",
      "tests/nested/b.test.ts",
    ]);
    expect(sizeGate([{ path: "src/tests/a.ts", additions: 1501, deletions: 0 }])).toMatchObject({
      pass: false,
      countedLines: 1501,
    });
  });

  it("AC-16: 规模不通过时不返工、不转人工,只是不自动合并", () => {
    const result = route({ gates: gates({ size: "fail" }), round: 1 });
    expect(result.action).toBe("ready_to_merge");
    expect(result.action).not.toBe("auto_merge");
    expect(result.action).not.toBe("followup");
    expect(result.action).not.toBe("needs_human");
    expect(result.issueStatus).toBe("in_review");
    expect(result.nextRound).toBeNull();
    expect(result.reason).toContain("可以合并");
    expect(result.reason).toContain("变更行数超过 1500");
  });
});
