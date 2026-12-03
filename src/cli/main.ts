import { lookup } from "node:dns/promises";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { runCli } from "./run.js";

const controller = new AbortController();
process.on("SIGINT", () => {
  controller.abort();
});

const traced = new Set<string>();

function writeTrace(runId: string, line: string): void {
  if (!traced.has(runId)) {
    mkdirSync("runs", { recursive: true });
    traced.add(runId);
  }
  appendFileSync(`runs/${runId}.jsonl`, line);
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function readFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function listFiles(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (error) {
    if (isEnoent(error)) return [];
    throw error;
  }
}

const code = await runCli(process.argv.slice(2), {
  env: process.env,
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
  writeTrace,
  fetchImpl: fetch,
  resolveHost: async (host) => {
    const records = await lookup(host, { all: true });
    return records.map((record) => record.address);
  },
  signal: controller.signal,
  now: () => new Date(),
  readFile,
  writeFile,
  listFiles,
});

process.exitCode = code;
