import { lookup } from "node:dns/promises";
import { appendFileSync, mkdirSync } from "node:fs";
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
});

process.exitCode = code;
