import type { ModelClient } from "../agent/index.js";
import type { CliDeps } from "../cli/run.js";
import { runServe } from "../cli/serve.js";
import { newBriefingId } from "../pa/ids.js";
import { briefingsFileSchema } from "../schemas/index.js";
import type { AppRequest, AppResponse } from "../server/handler.js";
import { createFileStore, type FsLike } from "../store/index.js";
import type { SearchProvider } from "../tools/index.js";
import type { CloudDb, SharedReport } from "./db.js";
import { reportIdOf, type SharedReports } from "./reports.js";

/** 一位访客的 Lumi：数据先放内存，改动随后存进数据库；下次打开从数据库读回来。 */

export const SESSION_PORT = 4173;
const SAVE_DELAY_MS = 400;
const SAVE_RETRY_MS = 5_000;
/** 模型调用记录只留在内存里，不存进数据库 */
const NOT_SAVED = /^data\/traces\//;

/** 真实模型比代码默认值慢，按本机实测放宽 */
const RULES = JSON.stringify({ researcher: { maxTurns: 8, maxToolCalls: 16, maxDurationSec: 300 }, assistant: { timeoutSec: 90 } });

export interface CloudSession {
  handle(req: AppRequest): Promise<AppResponse>;
  /** 有正在做的事（对话、检查）时不能收起 */
  busy(): boolean;
  /** 立刻把没存的改动存进数据库；全部存上返回 true */
  flush(): Promise<boolean>;
  close(): Promise<void>;
}

export interface SessionOptions {
  visitorId: string;
  db: Pick<CloudDb, "touchVisitor" | "loadFiles" | "saveFiles">;
  env: Record<string, string | undefined>;
  model: ModelClient;
  search: SearchProvider;
  reports: SharedReports;
  fetchImpl: typeof fetch;
  resolveHost: (host: string) => Promise<string[]>;
  readAsset: (name: string) => Uint8Array | null;
  now: () => Date;
}

function enoent(path: string): Error {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
}

function normalize(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

export async function openCloudSession(options: SessionOptions): Promise<CloudSession> {
  await options.db.touchVisitor(options.visitorId);
  const files = await options.db.loadFiles(options.visitorId);
  const dirty = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<boolean> | null = null;
  let closed = false;

  function schedule(ms: number): void {
    if (timer !== null || closed) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, ms);
    timer.unref();
  }

  async function saveOnce(): Promise<boolean> {
    while (dirty.size > 0) {
      const paths = [...dirty];
      dirty.clear();
      const changed = new Map(paths.flatMap((path) => {
        const text = files.get(path);
        return text === undefined ? [] : [[path, text] as const];
      }));
      try {
        await options.db.saveFiles(options.visitorId, changed);
      } catch {
        for (const path of paths) dirty.add(path);
        schedule(SAVE_RETRY_MS);
        return false;
      }
    }
    return true;
  }

  function flush(): Promise<boolean> {
    saving ??= saveOnce().finally(() => {
      saving = null;
    });
    return saving;
  }

  function put(path: string, text: string): void {
    const name = normalize(path);
    files.set(name, text);
    if (name.endsWith(".tmp") || NOT_SAVED.test(name)) return;
    dirty.add(name);
    schedule(SAVE_DELAY_MS);
  }

  const fs: FsLike = {
    readFileSync(path) {
      const text = files.get(normalize(path));
      if (text === undefined) throw enoent(path);
      return text;
    },
    writeFileSync: put,
    renameSync(from, to) {
      const text = files.get(normalize(from));
      if (text === undefined) throw enoent(from);
      files.delete(normalize(from));
      put(to, text);
    },
    mkdirSync() {},
  };
  const store = createFileStore("data", fs);

  function attach(report: SharedReport): string {
    const id = reportIdOf(report);
    const path = `reports/${id}.json`;
    if (files.get(path) !== report.content) put(path, report.content);
    return id;
  }

  /** 把全站早报放进这位访客的看板；同一天只放一次 */
  function show(report: SharedReport): void {
    const reportId = attach(report);
    const file = store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    if (file.items.some((item) => item.date === report.day && item.reportId !== null)) return;
    const record = {
      id: newBriefingId(report.day, Math.random),
      userId: "me",
      date: report.day,
      reportId,
      digestNoticeIds: [],
      askNoticeIds: [],
      createdAt: options.now().toISOString(),
    };
    store.write("briefings", briefingsFileSchema, { version: 1, items: [...file.items, record] });
  }

  const ready = await options.reports.latest();
  if (ready !== null) show(ready);

  const controller = new AbortController();
  let resolveHandler: (handler: (req: AppRequest) => Promise<AppResponse>) => void = () => {};
  const listening = new Promise<(req: AppRequest) => Promise<AppResponse>>((resolve) => {
    resolveHandler = resolve;
  });
  const deps: CliDeps = {
    env: { ...options.env, LUMI_PORT: String(SESSION_PORT) },
    stdout: () => {},
    stderr: () => {},
    writeTrace: () => {},
    fetchImpl: options.fetchImpl,
    resolveHost: options.resolveHost,
    signal: controller.signal,
    now: options.now,
    model: options.model,
    searchProvider: options.search,
    readFile: (path) => (normalize(path) === "data/rules.json" ? RULES : (files.get(normalize(path)) ?? null)),
    writeFile: put,
    listFiles: () => [],
    readAsset: options.readAsset,
    store,
    async runBriefing() {
      const report = await options.reports.today();
      return report === null ? { reportId: null, error: "今天的早报没有生成成功" } : { reportId: attach(report) };
    },
    listen: async ({ handler }) => {
      resolveHandler(handler);
      return { close: async () => {} };
    },
  };
  const running = runServe(deps);
  const handler = await Promise.race([
    listening,
    running.then((code) => {
      throw new Error(`访客的 Lumi 没有启动（退出码 ${String(code)}）`);
    }),
  ]);

  // 今天的早报还没有时在后台生成，好了直接放上看板
  void options.reports.today().then((report) => {
    if (report !== null && !closed) show(report);
  });

  return {
    handle: (req) => handler(req),
    busy() {
      const jobs = files.get("data/jobs.json") ?? "";
      const events = files.get("data/events.json") ?? "";
      return /"status": "running"/.test(jobs) || /"status": "pending"/.test(events);
    },
    flush,
    async close() {
      controller.abort();
      await running;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      await flush();
      closed = true;
      if (dirty.size > 0) await flush();
    },
  };
}
