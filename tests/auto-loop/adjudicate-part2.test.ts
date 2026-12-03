import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { classifyClaudeRun, claudeArgs, claudeChildEnv, CLAUDE_CODE_VERSION } from "../../.github/scripts/auto-loop/claude-cli.ts";
import { gitCheckoutSteps, scrubCheckout } from "../../.github/scripts/auto-loop/checkout.ts";
import { planKimiFailure } from "../../.github/scripts/auto-loop/kimi-plan.ts";
import { buildCursorPrompt, type SpecInfo } from "../../.github/scripts/auto-loop/logic.ts";
import {
  REVIEW_DATA_SENTENCE,
  buildFollowupPrompt,
  buildVerdictComment,
  type GateFacts,
} from "../../.github/scripts/auto-loop/prompt.ts";

const SPEC = "specs/M0-02-search-tools.md";

function facts(patch: Partial<GateFacts> = {}): GateFacts {
  return {
    ciConclusion: "success",
    scope: { pass: true, patterns: ["src/**"], violations: [] },
    size: { pass: true, countedLines: 12, excluded: [] },
    kimi: { kind: "pass", status: "ok", blockers: 0 },
    ...patch,
  };
}

function specInfo(): SpecInfo {
  return { path: SPEC, id: "M0-02", frozen: true, risk: "R1", deps: [], model: null };
}

describe("AUTO-02 返工文字、评论与 Claude 参数", () => {
  it("AC-6: Claude 参数只开放 Read、Grep、Glob,并带上 schema、限制与隔离标志", () => {
    const schema = readFileSync(".github/auto-loop/decision.schema.json", "utf8");
    const args = claudeArgs(schema, "/work/.github/auto-loop/claude-prompt.md");
    expect(args.slice(0, 7)).toEqual(["-p", "--output-format", "json", "--json-schema", schema, "--max-turns", "30"]);
    expect(args).toContain("--tools");
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Grep,Glob");
    expect(args).toContain("--disallowedTools");
    expect(args).toContain("mcp__*");
    expect(args).toContain("--restricted");
    expect(args).toContain("--permission-mode");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--system-prompt-file");
    expect(args).not.toContain("--bare");
    expect(args).not.toContain("--add-dir");
    expect(CLAUDE_CODE_VERSION).toBe("2.1.325");

    const env = claudeChildEnv("/usr/bin", "/tmp/empty-home", "token");
    expect(Object.keys(env).sort()).toEqual(["CLAUDE_CODE_OAUTH_TOKEN", "HOME", "PATH"]);
    expect(env.HOME).toBe("/tmp/empty-home");
  });

  it("AC-6: decision.schema.json 没有 $schema,也没有 $defs、prefixItems、unevaluatedProperties", () => {
    const schema = JSON.parse(readFileSync(".github/auto-loop/decision.schema.json", "utf8")) as unknown;
    const banned = ["$schema", "$defs", "prefixItems", "unevaluatedProperties"];
    const found: string[] = [];
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
        return;
      }
      if (value === null || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        if (banned.includes(key)) found.push(key);
        walk(child);
      }
    };
    walk(schema);
    expect(found).toEqual([]);
  });

  it("AC-6: decision.schema.json 顶层没有 oneOf、allOf、anyOf、if、then、else", () => {
    const schema = JSON.parse(readFileSync(".github/auto-loop/decision.schema.json", "utf8")) as unknown;
    expect(schema !== null && typeof schema === "object" && !Array.isArray(schema)).toBe(true);
    const top = schema as Record<string, unknown>;
    const banned = ["oneOf", "allOf", "anyOf", "if", "then", "else"];
    expect(banned.filter((key) => Object.prototype.hasOwnProperty.call(top, key))).toEqual([]);
    expect(top).toEqual({
      type: "object",
      required: ["status", "reason", "ac_results"],
      properties: {
        status: { enum: ["pass", "fix", "human"] },
        reason: { type: "string", minLength: 1, maxLength: 1000 },
        developer_prompt: { type: "string", maxLength: 4000 },
        human_question: { type: "string", maxLength: 1000 },
        ac_results: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "verdict", "evidence"],
            properties: {
              id: { type: "string", minLength: 1 },
              verdict: { enum: ["met", "unmet", "unknown"] },
              evidence: { type: "string" },
            },
          },
        },
      },
    });
  });

  it("AC-9: 修改意见沿用派活模板第 2 到 8 条,developer_prompt 只出现在审查数据句之后", () => {
    const dispatched = buildCursorPrompt(specInfo());
    const prompt = buildFollowupPrompt({
      specPath: SPEC,
      developerPrompt: "请补失败路径的测试",
      ownerNote: null,
      facts: facts({ ciConclusion: "failure", kimi: { kind: "fail", status: "ok", blockers: 2 } }),
    });
    for (const line of dispatched.split("\n")) {
      if (/^[2-8]\. /.test(line)) expect(prompt).toContain(line.replaceAll("<spec 路径>", SPEC));
    }
    expect(prompt).toContain("9. 在同一个 PR 上追加提交");
    const sentenceAt = prompt.indexOf(REVIEW_DATA_SENTENCE);
    const promptAt = prompt.indexOf("请补失败路径的测试");
    const ciAt = prompt.indexOf("- CI:检查 check 的结论是 failure,不是 success");
    const kimiAt = prompt.indexOf("- Kimi:评论 status=ok,阻塞问题数量为 2,需要为 0");
    expect(sentenceAt).toBeGreaterThan(0);
    expect(promptAt).toBeGreaterThan(sentenceAt);
    expect(ciAt).toBeGreaterThan(promptAt);
    expect(kimiAt).toBeGreaterThan(promptAt);
  });

  it("AC-9: Claude 判 pass 但 CI 或 Kimi 没过时,返工文字仍写明哪个门禁以及为什么没过", () => {
    const prompt = buildFollowupPrompt({
      specPath: SPEC,
      developerPrompt: null,
      ownerNote: null,
      facts: facts({ ciConclusion: "failure", kimi: { kind: "fail", status: "failed", blockers: "unknown" } }),
    });
    expect(prompt).toContain(REVIEW_DATA_SENTENCE);
    expect(prompt.indexOf("- CI:")).toBeGreaterThan(prompt.indexOf(REVIEW_DATA_SENTENCE));
    expect(prompt).toContain("- Kimi:评论 status=failed,审查没有成功");
    expect(prompt.trim().length).toBeGreaterThan(REVIEW_DATA_SENTENCE.length);
    const owner = buildFollowupPrompt({
      specPath: SPEC,
      developerPrompt: null,
      ownerNote: "请补超时测试",
      facts: facts(),
    });
    expect(owner.indexOf("请补超时测试")).toBeGreaterThan(-1);
    expect(owner.indexOf("请补超时测试")).toBeLessThan(owner.indexOf(REVIEW_DATA_SENTENCE));
  });

  it("AC-12: 裁决评论含标记、结论、门禁表、AC 判定与下一步", () => {
    const sha = "a".repeat(40);
    const comment = buildVerdictComment({
      sha,
      round: 2,
      status: "ready_to_merge",
      reason: "可以合并。没有自动合并:自动合并尚未上线",
      facts: facts(),
      acResults: [{ id: "AC-1", verdict: "met", evidence: "测试名以 AC-1 开头" }],
      nextStep: "@octocat 可以合并,请人合并",
      kimiUnavailableNote: false,
    });
    expect(comment).toContain(`<!-- claude-verdict sha=${sha} round=2 status=ready_to_merge -->`);
    expect(comment).toContain("结论:可以合并。没有自动合并:自动合并尚未上线");
    expect(comment).toContain("门禁结果:");
    expect(comment).toContain("| CI | 通过 |");
    expect(comment).toContain("| Kimi | 通过 |");
    expect(comment).toContain("AC 判定:");
    expect(comment).toContain("- AC-1: met — 测试名以 AC-1 开头");
    expect(comment).toContain("下一步:@octocat 可以合并,请人合并");
  });

  it("AC-17: Kimi 评论缺失时,运行未结束则等待;运行已结束则进入重跑,满 2 次后不可用", () => {
    const finished = { id: 9, completed: true };
    const running = { id: 10, completed: false };
    expect(planKimiFailure({ event: "other", retries: 0, retryLabel: false, comment: "absent", latestRun: null }).kind).toBe(
      "wait",
    );
    expect(
      planKimiFailure({ event: "other", retries: 0, retryLabel: false, comment: "absent", latestRun: running }).kind,
    ).toBe("wait");
    expect(
      planKimiFailure({ event: "other", retries: 0, retryLabel: false, comment: "absent", latestRun: finished }).kind,
    ).toBe("mark_retry");
    expect(
      planKimiFailure({ event: "schedule", retries: 0, retryLabel: false, comment: "failed", latestRun: finished }).kind,
    ).toBe("mark_retry");
    expect(
      planKimiFailure({ event: "schedule", retries: 0, retryLabel: true, comment: "failed", latestRun: finished }),
    ).toEqual({ kind: "rerun", runId: 9 });
    expect(
      planKimiFailure({ event: "schedule", retries: 1, retryLabel: true, comment: "failed", latestRun: running }).kind,
    ).toBe("wait");
    expect(
      planKimiFailure({ event: "other", retries: 2, retryLabel: true, comment: "failed", latestRun: finished }).kind,
    ).toBe("unavailable");
    expect(
      planKimiFailure({ event: "schedule", retries: 2, retryLabel: true, comment: "absent", latestRun: finished }).kind,
    ).toBe("unavailable");
    expect(
      planKimiFailure({ event: "schedule", retries: 0, retryLabel: true, comment: "failed", latestRun: null }).kind,
    ).toBe("rerun_missing");
  });

  it("AC-22: 检出目录里各层的 Claude 配置文件被删除,其余文件变为只读", () => {
    const root = mkdtempSync(join(tmpdir(), "scrub-"));
    mkdirSync(join(root, ".claude", "commands"), { recursive: true });
    mkdirSync(join(root, "src", "nested"), { recursive: true });
    writeFileSync(join(root, ".claude", "settings.json"), "{}\n");
    writeFileSync(join(root, "CLAUDE.md"), "指令\n");
    writeFileSync(join(root, "src", "CLAUDE.local.md"), "指令\n");
    writeFileSync(join(root, "src", "nested", ".mcp.json"), "{}\n");
    writeFileSync(join(root, "src", "keep.ts"), "export const keep = 1;\n");
    try {
      scrubCheckout(root);
      expect(existsSync(join(root, ".claude"))).toBe(false);
      expect(existsSync(join(root, "CLAUDE.md"))).toBe(false);
      expect(existsSync(join(root, "src", "CLAUDE.local.md"))).toBe(false);
      expect(existsSync(join(root, "src", "nested", ".mcp.json"))).toBe(false);
      expect(readFileSync(join(root, "src", "keep.ts"), "utf8")).toContain("keep");
      expect(statSync(root).mode & 0o222).toBe(0);
      expect(statSync(join(root, "src")).mode & 0o222).toBe(0);
      expect(statSync(join(root, "src", "keep.ts")).mode & 0o222).toBe(0);
    } finally {
      chmodSync(root, 0o755);
      for (const dir of [root, join(root, "src"), join(root, "src", "nested")]) {
        if (existsSync(dir)) chmodSync(dir, 0o755);
      }
      const kept = join(root, "src", "keep.ts");
      if (existsSync(kept)) chmodSync(kept, 0o644);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("AC-22: gitCheckoutSteps 的每一步都带 core.symlinks=false", () => {
    const steps = gitCheckoutSteps("https://github.com/octocat/lumi.git", "a".repeat(40), "/tmp/git-template");
    expect(steps).toHaveLength(4);
    for (const step of steps) {
      const at = step.indexOf("core.symlinks=false");
      expect(step[at - 1]).toBe("-c");
    }
  });

  it("AC-22: 任意层级的符号链接都会被删除,指向目录的也删除,普通文件保留且只读", () => {
    const root = mkdtempSync(join(tmpdir(), "scrub-link-"));
    const outside = mkdtempSync(join(tmpdir(), "link-target-"));
    mkdirSync(join(outside, "secret-dir"));
    writeFileSync(join(outside, "secret-dir", "kept"), "outside\n");
    mkdirSync(join(root, "src", "nested"), { recursive: true });
    writeFileSync(join(root, "src", "keep.ts"), "export const keep = 1;\n");
    symlinkSync("/proc/self/environ", join(root, "environ-link"));
    symlinkSync(join(outside, "secret-dir"), join(root, "src", "nested", "dir-link"));
    symlinkSync(join(outside, "secret-dir", "kept"), join(root, "src", "file-link"));
    try {
      scrubCheckout(root);
      expect(existsSync(join(root, "environ-link"))).toBe(false);
      expect(existsSync(join(root, "src", "nested", "dir-link"))).toBe(false);
      expect(existsSync(join(root, "src", "file-link"))).toBe(false);
      expect(lstatSync(join(root, "src", "keep.ts")).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(root, "src", "keep.ts"), "utf8")).toContain("keep");
      expect(statSync(join(root, "src", "keep.ts")).mode & 0o222).toBe(0);
      expect(statSync(root).mode & 0o222).toBe(0);
      expect(readFileSync(join(outside, "secret-dir", "kept"), "utf8")).toBe("outside\n");
    } finally {
      chmodSync(root, 0o755);
      for (const dir of [join(root, "src"), join(root, "src", "nested")]) {
        if (existsSync(dir)) chmodSync(dir, 0o755);
      }
      const kept = join(root, "src", "keep.ts");
      if (existsSync(kept)) chmodSync(kept, 0o644);
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("AC-23: 结论里出现令牌值时按 invalid 处理", () => {
    const token = "oauth_test_token_value";
    const leaked = classifyClaudeRun(
      {
        exitCode: 0,
        stdout: JSON.stringify({
          is_error: false,
          structured_output: { status: "pass", reason: `结论里有 ${token}`, ac_results: [] },
        }),
      },
      token,
    );
    expect(leaked.kind).toBe("invalid");
    const clean = classifyClaudeRun(
      {
        exitCode: 0,
        stdout: JSON.stringify({
          is_error: false,
          structured_output: {
            status: "pass",
            reason: "验收通过",
            ac_results: [{ id: "AC-1", verdict: "met", evidence: "有" }],
          },
        }),
      },
      token,
    );
    expect(clean.kind).toBe("decision");
  });

  it("AC-15: 裁决 workflow 只在 CI 或 Kimi 完成、整点与所有者指令时运行,权限不超过 spec 且 contents 可写", () => {
    const yaml = readFileSync(".github/workflows/auto-loop-adjudicate.yml", "utf8");
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const triggers = yaml.slice(yaml.indexOf("on:"), yaml.indexOf("permissions:"));
    expect(triggers).toContain('workflows: ["CI", "Kimi Review"]');
    expect(triggers).toContain("types: [completed]");
    expect(triggers).toContain('cron: "47 * * * *"');
    expect(triggers).toContain("issue_comment:");
    expect(triggers).toContain("types: [created]");
    expect([...triggers.matchAll(/^ {2}([A-Za-z0-9_-]+):/gm)].map((match) => match[1])).toEqual([
      "workflow_run",
      "schedule",
      "workflow_dispatch",
      "issue_comment",
    ]);
    expect(triggers).not.toContain("pull_request:");
    expect(triggers).not.toContain("push:");

    const permissions = yaml.slice(yaml.indexOf("permissions:"), yaml.indexOf("concurrency:"));
    expect([...permissions.matchAll(/^ {2}([a-z-]+):\s*(\S+)/gm)].map((match) => [match[1], match[2]])).toEqual([
      ["contents", "write"],
      ["issues", "write"],
      ["pull-requests", "write"],
      ["checks", "read"],
      ["actions", "write"],
    ]);
    expect(permissions).toContain("contents: write");

    expect(yaml).toContain("group: auto-loop");
    expect(yaml).toContain("cancel-in-progress: false");
    expect(yaml).toContain("vars.AUTO_LOOP_ENABLED == 'true'");
    expect(yaml).toContain("github.event.comment.author_association == 'OWNER'");
    expect(yaml).toContain("startsWith(github.event.comment.body, '/继续')");
    expect(yaml).toContain("startsWith(github.event.comment.body, '/重审')");
    expect(yaml).toContain("github.event.issue.pull_request");
    expect(yaml).toContain("timeout-minutes: 25");
    expect(yaml).toContain("environment: auto-loop");
    expect(yaml).toContain("node-version: lts/*");
    expect(yaml).toContain("persist-credentials: false");
    expect(yaml).not.toMatch(/^\s*ref:/m);
    expect(yaml).toContain("@anthropic-ai/claude-code@2.1.325");
    expect(yaml).toContain("node .github/scripts/auto-loop/adjudicate-run.ts");
    expect(yaml.split("\n").filter((line) => line.includes("actions/checkout"))).toHaveLength(1);
    expect(pin(yaml, "actions/checkout")).toBe(pin(ci, "actions/checkout"));
    expect(pin(yaml, "actions/setup-node")).toBe(pin(ci, "actions/setup-node"));
  });
});

function pin(yaml: string, action: string): string {
  const line = yaml.split("\n").find((item) => item.includes(`uses: ${action}@`));
  const sha = line?.split("@")[1]?.slice(0, 40);
  if (sha === undefined || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`缺少 ${action} 的 SHA`);
  return sha;
}
