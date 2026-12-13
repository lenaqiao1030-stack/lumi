// 验收 judge:只把 spec、记录、截图和文件列表交给只读 Claude。
// 仓库名只来自环境变量 REPO,由调用方传入。不运行 PR 代码。

import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { classifyClaudeOutput } from "./adjudicate.ts";
import {
  parseAcceptDecision,
  planAcceptJudgeRetry,
  readAcceptRetryCount,
  textHasCredential,
  type AcceptDecision,
  type SmokeSummary,
} from "./accept.ts";
import { claudeArgs, claudeChildEnv } from "./claude-cli.ts";
import { redactSecrets } from "./logic.ts";
import { runProcess } from "./process.ts";

export const REPO_ENV = "REPO";

export type JudgeRun = { exitCode: number; stdout: string; stderr: string; timedOut: boolean };

export type AcceptJudgeIO = {
  repo: string;
  token: string;
  repoRoot: string;
  specPath: string;
  specText: string;
  resultsJson: string;
  screenshots: readonly string[];
  changedFiles: readonly string[];
  prSourcesDir: string;
  runClaude: (request: { cwdFiles: string[] }) => Promise<JudgeRun>;
  listDir: (dir: string) => string[];
};

export type JudgeOutcome =
  | { kind: "human" }
  | { kind: "retry"; attempt: number }
  | { kind: "decision"; decision: AcceptDecision };

export function judgeWorkspaceFiles(io: { specPath: string; screenshots: readonly string[] }): string[] {
  const shots = io.screenshots.map((shot) => baseName(shot));
  return [io.specPath, "results.json", ...shots, "changed-files.txt"];
}

export function judgeWorkspaceIsReadOnly(io: AcceptJudgeIO): { ok: boolean } {
  let sources: string[];
  try {
    sources = io.listDir(io.prSourcesDir);
  } catch {
    return { ok: false };
  }
  const sourceSet = new Set(sources);
  const leaked = judgeWorkspaceFiles(io).some((name) => sourceSet.has(name) || name.startsWith(io.prSourcesDir));
  return { ok: !leaked };
}

export async function runAcceptJudge(io: AcceptJudgeIO): Promise<JudgeOutcome> {
  if (!judgeWorkspaceIsReadOnly(io).ok) return { kind: "human" };
  const run = await io.runClaude({ cwdFiles: judgeWorkspaceFiles(io) });
  return judgeFromRun(run, io.token, smokeFromResults(io.resultsJson));
}

export function judgeFromRun(run: JudgeRun, token: string, smoke: SmokeSummary): JudgeOutcome {
  const blob = `${run.stdout}\n${run.stderr}`;
  if ((token !== "" && blob.includes(token)) || textHasCredential(blob)) return { kind: "human" };
  const classified = classifyClaudeOutput({ exitCode: run.exitCode, stdout: run.stdout });
  if (classified.kind === "quota") return { kind: "retry", attempt: 1 };
  if (run.timedOut) return { kind: "human" };
  const parsed = parseAcceptDecision(decisionText(run.stdout), smoke);
  if (parsed.kind === "human") return { kind: "human" };
  return parsed;
}

export function smokeFromResults(resultsJson: string): SmokeSummary {
  try {
    const value: unknown = JSON.parse(resultsJson);
    if (!isRecord(value)) return { buildOk: false, startOk: false };
    const build = isRecord(value.build) && value.build.ok === true;
    const start = isRecord(value.start) && value.start.ok === true;
    return { buildOk: build, startOk: start };
  } catch {
    return { buildOk: false, startOk: false };
  }
}

function decisionText(stdout: string): string {
  try {
    const value: unknown = JSON.parse(stdout);
    if (isRecord(value) && value.structured_output !== undefined && value.structured_output !== null) {
      return JSON.stringify(value.structured_output);
    }
  } catch {
    return stdout;
  }
  return stdout;
}

function baseName(path: string): string {
  const name = path.split(/[/\\]/).pop();
  return name === undefined || name === "" ? path : name;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined || entry === "") return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

function envValue(name: string): string {
  return process.env[name]?.trim() ?? "";
}

function writeOutput(name: string, value: string): void {
  const file = process.env.GITHUB_OUTPUT;
  if (file === undefined || file === "") return;
  if (value.includes("\n")) {
    const marker = "ACCEPT_JSON";
    writeFileSync(file, `${readIf(file)}${name}<<${marker}\n${value.replaceAll(marker, "ACCEPT_JSON_")}\n${marker}\n`);
    return;
  }
  writeFileSync(file, `${readIf(file)}${name}=${value}\n`);
}

function readIf(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

async function judgeMain(): Promise<number> {
  const repoRoot = process.env.ACCEPT_ROOT ?? process.cwd();
  const specPath = envValue("ACCEPT_SPEC");
  const sha = envValue("ACCEPT_SHA");
  const token = envValue("CLAUDE_CODE_OAUTH_TOKEN");
  const artifact = envValue("ACCEPT_IN");
  let specText = "";
  try {
    specText = readFileSync(join(repoRoot, specPath), "utf8");
  } catch {
    specText = "";
  }
  let resultsJson = "";
  try {
    resultsJson = readFileSync(join(artifact, "results.json"), "utf8");
  } catch {
    resultsJson = "";
  }
  const screenshots = screenshotNames(artifact);
  const changedFiles = await changedFileList(envValue("GITHUB_TOKEN"), envValue("REPO"), sha);
  const prSourcesDir = join(tmpdir(), "accept-pr-unused");
  const outcome = await runAcceptJudge({
    repo: envValue("REPO"),
    token,
    repoRoot,
    specPath,
    specText,
    resultsJson,
    screenshots,
    changedFiles,
    prSourcesDir,
    listDir: () => [],
    runClaude: async (request) => {
      const dir = mkdtempSync(join(tmpdir(), "accept-judge-"));
      try {
        writeWorkspace(dir, request.cwdFiles, specText, resultsJson, artifact, screenshots, changedFiles);
        const home = mkdtempSync(join(tmpdir(), "accept-home-"));
        const schema = readFileSync(join(repoRoot, ".github/auto-loop/accept-decision.schema.json"), "utf8");
        const prompt = join(repoRoot, ".github/auto-loop/accept-prompt.md");
        return await runProcess({
          command: envValue("CLAUDE_BIN") || "claude",
          args: claudeArgs(schema, prompt),
          cwd: dir,
          env: claudeChildEnv(process.env.PATH ?? "", home, token),
          stdin: "请只根据当前目录里的材料给出结论。\n",
          timeoutMs: 15 * 60 * 1000,
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  });
  const comments = await commentBodies(envValue("GITHUB_TOKEN"), envValue("REPO"), envValue("ACCEPT_PR"));
  const previous = readAcceptRetryCount(comments, sha);
  if (outcome.kind === "retry") {
    const plan = planAcceptJudgeRetry(previous + 1);
    if (plan.kind === "human") {
      writeOutput("status", "human");
      writeOutput("decision", JSON.stringify({ status: "human", summary: "额度或限流已连续 3 次", steps: [] }));
      return 0;
    }
    writeOutput("status", "retry");
    writeOutput("retry", String(plan.acceptRetryCount));
    return 0;
  }
  if (outcome.kind === "human") {
    writeOutput("status", "human");
    writeOutput("decision", JSON.stringify({ status: "human", summary: "验收结论无法解析", steps: [] }));
    return 0;
  }
  writeOutput("status", outcome.decision.status);
  writeOutput("decision", JSON.stringify(outcome.decision));
  return 0;
}

function writeWorkspace(
  dir: string,
  names: readonly string[],
  specText: string,
  resultsJson: string,
  artifact: string,
  screenshots: readonly string[],
  changedFiles: readonly string[],
): void {
  for (const name of names) {
    const target = join(dir, name);
    mkdirSync(resolve(target, ".."), { recursive: true });
    if (name === "results.json") writeFileSync(target, resultsJson);
    else if (name === "changed-files.txt") writeFileSync(target, `${changedFiles.join("\n")}\n`);
    else if (name.endsWith(".png")) {
      const source = screenshots.find((shot) => baseName(shot) === baseName(name)) ?? join(artifact, baseName(name));
      try {
        writeFileSync(target, readFileSync(source));
      } catch {
        writeFileSync(target, "");
      }
    } else writeFileSync(target, specText);
  }
}

function screenshotNames(artifact: string): string[] {
  try {
    return readdirSync(artifact).filter((name) => name.endsWith(".png")).map((name) => join(artifact, name));
  } catch {
    return [];
  }
}

/** 认证头只放进子进程环境,不放进命令参数,调用方不打印 args、env 或 stderr。 */
export function gitChildPlan(
  token: string,
  pathValue: string,
  args: readonly string[],
): { args: readonly string[]; env: Record<string, string> } {
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  return {
    args,
    env: {
      PATH: pathValue,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.extraheader",
      GIT_CONFIG_VALUE_0: header,
    },
  };
}

async function changedFileList(token: string, repo: string, sha: string): Promise<string[]> {
  if (token === "" || repo === "" || sha === "") return [];
  const dir = mkdtempSync(join(tmpdir(), "accept-diff-"));
  try {
    const git = async (args: readonly string[]): Promise<{ code: number; stdout: string }> => {
      const planned = gitChildPlan(token, process.env.PATH ?? "", args);
      const result = await runProcess({
        command: "git",
        args: planned.args,
        cwd: dir,
        env: planned.env,
        timeoutMs: 120_000,
      });
      return { code: result.exitCode, stdout: result.stdout };
    };
    const url = `https://github.com/${repo}.git`;
    if ((await git(["init"])).code !== 0) return [];
    if ((await git(["remote", "add", "origin", url])).code !== 0) return [];
    if ((await git(["fetch", "--depth", "1", "origin", `${sha}:refs/heads/prhead`])).code !== 0) return [];
    if ((await git(["fetch", "--depth", "1", "origin", "main:refs/heads/mainhead"])).code !== 0) return [];
    const diff = await git(["diff", "--name-only", "mainhead", "prhead"]);
    if (diff.code !== 0) return [];
    return diff.stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function commentBodies(token: string, repo: string, pr: string): Promise<string[]> {
  if (token === "" || repo === "" || pr === "") return [];
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/issues/${pr}/comments?per_page=100`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "User-Agent": "auto-loop",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!response.ok) return [];
    const value: unknown = await response.json();
    if (!Array.isArray(value)) return [];
    const bodies: string[] = [];
    for (const item of value) {
      if (isRecord(item) && typeof item.body === "string") bodies.push(item.body);
    }
    return bodies;
  } catch {
    return [];
  }
}

if (isDirectRun()) {
  judgeMain()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "验收判断失败";
      console.warn(redactSecrets(message, [process.env.CLAUDE_CODE_OAUTH_TOKEN ?? "", process.env.GITHUB_TOKEN ?? ""]));
      process.exitCode = 0;
    });
}
