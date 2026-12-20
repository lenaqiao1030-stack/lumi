import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const WORKFLOW = ".github/workflows/daily-eval.yml";

function workflowYaml(): string {
  return readFileSync(WORKFLOW, "utf8");
}

function section(yaml: string, start: string, end: string): string {
  const from = yaml.indexOf(start);
  const to = yaml.indexOf(end, from + start.length);
  expect(from, start).toBeGreaterThanOrEqual(0);
  expect(to, end).toBeGreaterThan(from);
  return yaml.slice(from, to);
}

describe("AUTO-12 每日评测 workflow", () => {
  it("AC-1: 文件存在,含定时、kimi-review、写作评测与 Issue 评论约定", () => {
    expect(existsSync(WORKFLOW)).toBe(true);
    const yaml = workflowYaml();
    expect(yaml).toContain('cron: "17 22 * * *"');
    expect(yaml).toContain("environment: kimi-review");
    expect(yaml).toContain("pnpm -s lumi eval > eval.log 2>&1");
    expect(yaml).toContain('gh issue comment "$num"');
    expect(yaml).toContain('--title "Lumi 每日评测"');
  });

  it("AC-2: 触发只有 schedule 和 workflow_dispatch,没有 pull_request、push", () => {
    const yaml = workflowYaml();
    const triggers = section(yaml, "\non:", "\npermissions:");
    const triggerKeys = [...triggers.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]);
    expect(triggerKeys).toEqual(["schedule", "workflow_dispatch"]);
    expect(triggers).not.toMatch(/pull_request/);
    expect(triggers).not.toMatch(/^\s*push:/m);
    expect(yaml).not.toMatch(/^\s*pull_request(_target)?:/m);
    expect(yaml).not.toMatch(/^\s*push:/m);
  });

  it("AC-3: 权限只有 contents: read 和 issues: write; checkout 设 persist-credentials: false", () => {
    const yaml = workflowYaml();
    const permissions = section(yaml, "\npermissions:", "\nconcurrency:");
    expect(permissions).toContain("contents: read");
    expect(permissions).toContain("issues: write");
    expect([...permissions.matchAll(/^ {2}([a-z-]+):/gm)].map((match) => match[1])).toEqual([
      "contents",
      "issues",
    ]);
    expect(permissions).not.toContain("write-all");
    expect(yaml).toContain("persist-credentials: false");
  });

  it("AC-4: 模型密钥取 secrets.KIMI_API_KEY;搜索密钥是字面量 eval-no-search;secrets. 只出现一次", () => {
    const yaml = workflowYaml();
    expect(yaml).toContain("LUMI_LLM_API_KEY: ${{ secrets.KIMI_API_KEY }}");
    expect(yaml).toContain("LUMI_SEARCH_API_KEY: eval-no-search");
    expect(yaml.match(/secrets\./g) ?? []).toHaveLength(1);
  });

  it("AC-5: 所有 uses: 都钉在 40 位提交哈希上", () => {
    const yaml = workflowYaml();
    const uses = yaml.split("\n").filter((line) => line.includes("uses:"));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) {
      expect(line, line).toMatch(/@[0-9a-f]{40}\b/);
    }
  });
});
