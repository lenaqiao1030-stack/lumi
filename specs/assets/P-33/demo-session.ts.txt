import { readFileSync } from "node:fs";
import { runServe } from "../cli/serve.js";
import type { CliDeps } from "../cli/run.js";
import { localDate } from "../pa/clock.js";
import type { AppRequest, AppResponse } from "../server/handler.js";
import { createFileStore, type FsLike } from "../store/index.js";
import { createDemoModel } from "./model.js";
import { createDemoFetch, createDemoSearch, resolveDemoHost } from "./web.js";

/** 演示版里每个访客一份独立的数据,只放在内存里;服务实例回收后自然清空。 */

export const DEMO_PORT = 4173;
const DEMO_KEY = "lumi-demo-key-not-a-secret";

export interface DemoSession {
  handle(req: AppRequest): Promise<AppResponse>;
  /** 等后台工作做完(没有待处理事件、没有进行中的任务、模型空闲),最多等 maxMs */
  settle(maxMs: number): Promise<boolean>;
  close(): void;
  lastSeen: number;
  /** 这位访客开始演示的日期(YYYY-MM-DD) */
  start: string;
}

function enoent(path: string): Error {
  const error = new Error(`ENOENT: ${path}`) as Error & { code: string };
  error.code = "ENOENT";
  return error;
}

function normalize(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function createMemoryFs(): { fs: FsLike; files: Map<string, string> } {
  const files = new Map<string, string>();
  const fs: FsLike = {
    readFileSync(path) {
      const text = files.get(normalize(path));
      if (text === undefined) throw enoent(path);
      return text;
    },
    writeFileSync(path, data) {
      files.set(normalize(path), data);
    },
    renameSync(from, to) {
      const text = files.get(normalize(from));
      if (text === undefined) throw enoent(from);
      files.delete(normalize(from));
      files.set(normalize(to), text);
    },
    mkdirSync() {},
  };
  return { fs, files };
}

function countWhere(files: Map<string, string>, name: string, status: string): number {
  const text = files.get(`data/${name}.json`);
  if (text === undefined) return 0;
  try {
    const parsed = JSON.parse(text) as { items?: { status?: string }[] };
    return (parsed.items ?? []).filter((item) => item.status === status).length;
  } catch {
    return 0;
  }
}

const ASSETS = new URL("../../public/", import.meta.url);

export function readDemoAsset(name: string): Uint8Array | null {
  try {
    return readFileSync(new URL(name, ASSETS));
  } catch {
    return null;
  }
}

export async function createDemoSession(now: () => Date = () => new Date()): Promise<DemoSession> {
  const { fs, files } = createMemoryFs();
  const store = createFileStore("data", fs);
  const start = localDate(now());
  // 模型、搜索、网页用的「今天」要跟随演示时钟(快进后会变),从时钟文件里算
  const clockNow = (): Date => {
    const text = files.get("data/clock.json");
    let offset = 0;
    if (text !== undefined) {
      try {
        offset = Number((JSON.parse(text) as { offsetMs?: number }).offsetMs ?? 0) || 0;
      } catch {
        offset = 0;
      }
    }
    return new Date(now().getTime() + offset);
  };
  const today = (): string => localDate(clockNow());
  const model = createDemoModel({ start });
  const controller = new AbortController();
  let resolveHandler: (handler: (req: AppRequest) => Promise<AppResponse>) => void = () => {};
  const ready = new Promise<(req: AppRequest) => Promise<AppResponse>>((resolve) => {
    resolveHandler = resolve;
  });

  const deps: CliDeps = {
    env: {
      LUMI_LLM_API_KEY: DEMO_KEY,
      LUMI_LLM_MODEL: "lumi-demo",
      LUMI_LLM_BASE_URL: "https://model.lumi-demo.example/v1",
      LUMI_SEARCH_API_KEY: DEMO_KEY,
      LUMI_SEARCH_BASE_URL: "https://search.lumi-demo.example/v1",
      LUMI_PORT: String(DEMO_PORT),
    },
    stdout: () => {},
    stderr: () => {},
    writeTrace: () => {},
    fetchImpl: createDemoFetch(today, start),
    resolveHost: resolveDemoHost,
    signal: controller.signal,
    now,
    model,
    searchProvider: createDemoSearch(today),
    writeFile: (path, content) => {
      files.set(normalize(path), content);
    },
    readFile: (path) => files.get(normalize(path)) ?? null,
    listFiles: (dir) => {
      const prefix = `${normalize(dir).replace(/\/$/, "")}/`;
      return [...files.keys()].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length)).filter((key) => !key.includes("/"));
    },
    readAsset: readDemoAsset,
    listen: async ({ handler }) => {
      resolveHandler(handler);
      return { close: async () => {} };
    },
    store,
  };

  const running = runServe(deps);
  const handler = await Promise.race([
    ready,
    running.then((code) => {
      throw new Error(`演示服务没有启动(退出码 ${String(code)})`);
    }),
  ]);

  const session: DemoSession = {
    lastSeen: Date.now(),
    start,
    handle: (req) => handler(req),
    async settle(maxMs) {
      const deadline = Date.now() + maxMs;
      let quiet = 0;
      while (Date.now() < deadline) {
        const busy =
          countWhere(files, "events", "pending") > 0 || countWhere(files, "jobs", "running") > 0 || model.inflight() > 0;
        quiet = busy ? 0 : quiet + 1;
        if (quiet >= 3) return true;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return false;
    },
    close() {
      controller.abort();
    },
  };
  return session;
}
