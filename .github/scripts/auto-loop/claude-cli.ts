// Claude Code CLI 的命令与环境。参数来自官方文档,见回执里的链接。
// 不读 PR 里的设置,不把令牌以外的密钥传给子进程。

import { classifyClaudeOutput, type ClaudeClassification, type ClaudeRun } from "./adjudicate.ts";

/** npm 发布时间 2026-11-13T20:07:25Z,至 2026-11-30 已超过 14 天。 */
export const CLAUDE_CODE_VERSION = "2.1.325";

export const CLAUDE_TIMEOUT_MS = 15 * 60 * 1000;

export function claudeArgs(schema: string, systemPromptPath: string): string[] {
  return [
    "-p",
    "--output-format",
    "json",
    "--json-schema",
    schema,
    "--max-turns",
    "30",
    "--tools",
    "Read,Grep,Glob",
    "--disallowedTools",
    "mcp__*",
    "--restricted",
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--system-prompt-file",
    systemPromptPath,
  ];
}

/** 子进程只拿这三个变量。HOME 必须是本次新建的空目录。 */
export function claudeChildEnv(pathValue: string, home: string, token: string): Record<string, string> {
  return {
    PATH: pathValue,
    HOME: home,
    CLAUDE_CODE_OAUTH_TOKEN: token,
  };
}

/** 结论的任何字段(整段 stdout)出现令牌值时,不采用模型输出。 */
export function classifyClaudeRun(run: ClaudeRun, token: string): ClaudeClassification {
  if (token !== "" && run.stdout.includes(token)) return { kind: "invalid" };
  return classifyClaudeOutput(run);
}
