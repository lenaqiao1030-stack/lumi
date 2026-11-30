// 把 PR head 浅取到临时目录,删掉会改变 Claude 行为的文件,再把目录设为只读。
// git 不带凭据。测试注入进程运行器,这里不调用真实 git。

import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import type { ProcessRunner } from "./process.ts";

export const GIT_TIMEOUT_MS = 120_000;

const GIT_CONFIG = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "filter.lfs.required=false",
  "-c",
  "filter.lfs.smudge=",
  "-c",
  "filter.lfs.clean=",
  "-c",
  "filter.lfs.process=",
] as const;

const DANGEROUS_FILES = new Set(["CLAUDE.md", "CLAUDE.local.md", ".mcp.json"]);

export function gitCheckoutSteps(repoUrl: string, sha: string, templateDir: string): string[][] {
  return [
    [...GIT_CONFIG, "init", "--template", templateDir],
    [...GIT_CONFIG, "remote", "add", "origin", repoUrl],
    [...GIT_CONFIG, "fetch", "--depth", "1", "origin", sha],
    [...GIT_CONFIG, "checkout", "--detach", "FETCH_HEAD"],
  ];
}

export function gitChildEnv(pathValue: string): Record<string, string> {
  return {
    PATH: pathValue,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
}

export async function checkoutPull(input: {
  runProcess: ProcessRunner;
  pathValue: string;
  repoUrl: string;
  sha: string;
  checkoutDir: string;
  templateDir: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  resetTree(input.checkoutDir);
  mkdirSync(input.templateDir, { recursive: true });
  const env = gitChildEnv(input.pathValue);
  for (const args of gitCheckoutSteps(input.repoUrl, input.sha, input.templateDir)) {
    const result = await input.runProcess({
      command: "git",
      args,
      cwd: input.checkoutDir,
      env,
      timeoutMs: GIT_TIMEOUT_MS,
    });
    if (result.timedOut || result.exitCode !== 0) {
      return { ok: false, reason: "检出 PR 代码失败,本次不调用 Claude" };
    }
  }
  scrubCheckout(input.checkoutDir);
  return { ok: true };
}

export function scrubCheckout(root: string): void {
  removeDangerous(root);
  makeReadOnly(root);
}

function resetTree(root: string): void {
  if (existsSync(root)) {
    makeWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
  mkdirSync(root, { recursive: true });
}

function removeDangerous(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      if (entry.name === ".claude" || DANGEROUS_FILES.has(entry.name)) rmSync(full, { force: true });
      continue;
    }
    if (entry.isDirectory()) {
      if (entry.name === ".claude") {
        rmSync(full, { recursive: true, force: true });
        continue;
      }
      removeDangerous(full);
      continue;
    }
    if (DANGEROUS_FILES.has(entry.name)) rmSync(full, { force: true });
  }
}

function makeWritable(dir: string): void {
  const current = statSync(dir);
  chmodSync(dir, current.mode | 0o200);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) makeWritable(full);
    else chmodSync(full, statSync(full).mode | 0o200);
  }
}

function makeReadOnly(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) makeReadOnly(full);
    else chmodSync(full, statSync(full).mode & ~0o222);
  }
  chmodSync(dir, statSync(dir).mode & ~0o222);
}
