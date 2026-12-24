import { lookup } from "node:dns/promises";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import type { AppRequest, AppResponse } from "../server/handler.js";
import { runEvalAgent } from "./eval-agent.js";
import { runEvalRescore } from "./eval-rescore.js";
import { runCli, type CliDeps } from "./run.js";

const BODY_LIMIT = 16 * 1024;

const controller = new AbortController();
process.on("SIGINT", () => {
  controller.abort();
});

const ASSETS = new URL("../../public/", import.meta.url);

function readAsset(name: string): Uint8Array | null {
  try {
    return readFileSync(new URL(name, ASSETS));
  } catch {
    return null;
  }
}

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

function headersOf(req: IncomingMessage): Record<string, string | undefined> {
  const headers: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers[key] = value;
    else if (Array.isArray(value)) headers[key] = value.join(", ");
  }
  return headers;
}

function rawPathAndSearch(url: string): { pathname: string; search: string } | null {
  if (!url.startsWith("/")) return null;
  const index = url.indexOf("?");
  if (index === -1) return { pathname: url, search: "" };
  return { pathname: url.slice(0, index), search: url.slice(index) };
}

function hasDotSegment(pathname: string): boolean {
  return pathname.split("/").some((part) => part === "." || part === "..");
}

export function requestPath(url: string | undefined): string {
  if (url === undefined || url.length === 0) return "/";
  try {
    const raw = rawPathAndSearch(url);
    if (raw !== null && raw.pathname.startsWith("/assets/") && hasDotSegment(raw.pathname)) {
      return raw.pathname + raw.search;
    }
    const parsed = new URL(url, "http://127.0.0.1");
    return parsed.pathname + parsed.search;
  } catch {
    return "/";
  }
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string | Uint8Array): void {
  if (res.writableEnded) return;
  res.writeHead(status, headers);
  res.end(body);
}

function listen(opts: {
  host: "127.0.0.1";
  port: number;
  handler: (req: AppRequest) => Promise<AppResponse>;
}): Promise<{ close(): Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let stopped = false;
    req.on("data", (chunk: Buffer) => {
      if (stopped) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        stopped = true;
        req.pause();
        send(res, 413, { "content-type": "text/plain; charset=utf-8" }, "");
        res.on("finish", () => {
          req.destroy();
        });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (stopped) return;
      stopped = true;
      void opts
        .handler({
          method: req.method ?? "GET",
          path: requestPath(req.url),
          headers: headersOf(req),
          body: Buffer.concat(chunks).toString("utf8"),
        })
        .then((response) => {
          send(res, response.status, response.headers, response.bytes ?? response.body);
        })
        .catch(() => {
          send(res, 500, { "content-type": "text/plain; charset=utf-8" }, "");
        });
    });
    req.on("error", () => {
      if (stopped) return;
      stopped = true;
      send(res, 500, { "content-type": "text/plain; charset=utf-8" }, "");
    });
  });
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(error);
    };
    server.once("error", onError);
    server.listen(opts.port, opts.host, () => {
      server.off("error", onError);
      resolve({
        close() {
          return new Promise((closeResolve, closeReject) => {
            server.close((error) => {
              if (error) closeReject(error);
              else closeResolve();
            });
            if (typeof server.closeAllConnections === "function") server.closeAllConnections();
          });
        },
      });
    });
  });
}

const entry = process.argv[1];
const launched = entry !== undefined && import.meta.url === pathToFileURL(entry).href;
/** 评测只在这里接上：run.ts 还要打包进演示版，不带评测的代码 */
function start(argv: string[], deps: CliDeps): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "eval-agent" || command === "eval-compare") return runEvalAgent(command, rest, deps);
  if (command === "eval-rescore") return Promise.resolve(runEvalRescore(rest, deps));
  return runCli(argv, deps);
}

const code = launched
  ? await start(process.argv.slice(2), {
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
  listen,
  readAsset,
})
  : 0;

if (launched) process.exitCode = code;
