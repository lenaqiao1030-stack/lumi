import { randomBytes } from "node:crypto";
import type { ModelClient } from "../agent/index.js";
import type { EvidenceStore } from "../assistant/harness/evidence.js";
import type { ResearchContextAggregate } from "../assistant/harness/pipeline.js";
import type { ToolContextCompactionPolicy } from "../assistant/harness/tool-context.js";
import type { RecheckOptions } from "../assistant/recheck/index.js";
import type { CliDeps } from "../cli/run.js";
import type { ModelTask } from "../model/index.js";
import { runServe } from "../cli/serve.js";
import { newBriefingId } from "../pa/ids.js";
import { createUndoRegistry } from "../pa/undo.js";
import { briefingsFileSchema } from "../schemas/index.js";
import type { AppRequest, AppResponse } from "../server/handler.js";
import { createFileStore, type FsLike } from "../store/index.js";
import type { SearchProvider } from "../tools/index.js";
import { CloudDbConflictError, type CloudDb, type SharedReport } from "./db.js";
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
  /** saved 可安全离开；saving 正在保存/等待重试；conflict 要重新打开会话。 */
  storageStatus(): "saved" | "saving" | "conflict";
  /** 数据库里还是我手上这一版；别的进程改过就返回 false */
  fresh?(): Promise<boolean>;
  /** 这一步还能撤销；快照只在内存里，会话收起或重启后就没有了 */
  undoActive?(undoId: string): boolean;
  /** 这一句已经交给模型，还没问完 */
  chatTaken?(requestKey: string): boolean;
  close(): Promise<void>;
}

export interface SessionOptions {
  visitorId: string;
  db: Pick<CloudDb, "touchVisitor" | "loadVersionedFiles" | "saveVersionedFiles"> & Partial<Pick<CloudDb, "releaseMessage">>;
  /** 表单口令；同一位访客每次打开都一样，旧页面上的按钮才不会失效 */
  csrfToken?: string;
  env: Record<string, string | undefined>;
  model: ModelClient;
  modelForTask?: (task: ModelTask) => ModelClient;
  search: SearchProvider;
  evidenceStore?: EvidenceStore;
  researchContextCompaction?: ToolContextCompactionPolicy;
  onResearchContextStats?: (stats: ResearchContextAggregate) => void;
  /** 传入才先比对再问模型 */
  recheck?: RecheckOptions;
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
  const loaded = await options.db.loadVersionedFiles(options.visitorId);
  const files = loaded.files;
  const versions = loaded.versions;
  const dirty = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<boolean> | null = null;
  let storage: "saved" | "saving" | "conflict" = "saved";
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
        return text === undefined ? [] : [[path, { content: text, expectedVersion: versions.get(path) ?? 0 }] as const];
      }));
      try {
        const saved = await options.db.saveVersionedFiles(options.visitorId, changed);
        for (const [path, version] of saved) versions.set(path, version);
        storage = dirty.size === 0 ? "saved" : "saving";
      } catch (error) {
        for (const path of paths) dirty.add(path);
        if (error instanceof CloudDbConflictError) {
          storage = "conflict";
          return false;
        }
        storage = "saving";
        schedule(SAVE_RETRY_MS);
        return false;
      }
    }
    return true;
  }

  function flush(): Promise<boolean> {
    if (dirty.size > 0 && storage !== "conflict") storage = "saving";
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
    if (storage !== "conflict") storage = "saving";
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

  function showFailed(day: string): void {
    const file = store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    if (file.items.some((item) => item.date === day && item.reportId === null)) return;
    store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [...file.items, {
        id: newBriefingId(day, Math.random),
        userId: "me",
        date: day,
        reportId: null,
        digestNoticeIds: [],
        askNoticeIds: [],
        createdAt: options.now().toISOString(),
      }],
    });
  }

  const ready = await options.reports.latest();
  if (ready !== null) show(ready);

  const controller = new AbortController();
  const undo = createUndoRegistry();
  const asking = new Set<string>();
  let newsWriting = false;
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
    modelForTask: options.modelForTask,
    searchProvider: options.search,
    evidenceStore: options.evidenceStore,
    evidenceUserId: options.visitorId,
    researchContextCompaction: options.researchContextCompaction,
    onResearchContextStats: options.onResearchContextStats,
    readFile: (path) => (normalize(path) === "data/rules.json" ? RULES : (files.get(normalize(path)) ?? null)),
    writeFile: put,
    listFiles: () => [],
    readAsset: options.readAsset,
    store,
    undo,
    hosted: {
      recheck: options.recheck,
      csrfToken: options.csrfToken ?? randomBytes(16).toString("hex"),
      onChat(key, stage) {
        if (stage === "started") {
          asking.add(key);
          return;
        }
        asking.delete(key);
        // 问完了还没确认，就是一次也没发出去：把这句还给访客。已确认的不受影响
        void options.db.releaseMessage?.(options.visitorId, key).catch(() => {});
      },
      newsWriting: () => newsWriting,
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

  const waiting = (): boolean => /"status": "pending"/.test(files.get("data/events.json") ?? "");
  // 打开时补扫的事先做完，第一眼就能看到要你定的
  for (let count = 0; count < 100 && waiting(); count += 1) await new Promise((resolve) => setTimeout(resolve, 5));

  return {
    async handle(req) {
      // 打开页面只读取已有早报，不触发模型或搜索费用。
      const report = await options.reports.latest();
      if (report !== null) show(report);
      const state = await options.reports.todayState();
      if (state?.status === "failed") showFailed(state.day);
      newsWriting = state?.status === "generating";
      return handler(req);
    },
    busy() {
      return /"status": "running"/.test(files.get("data/jobs.json") ?? "") || waiting();
    },
    async fresh() {
      const stored = (await options.db.loadVersionedFiles(options.visitorId)).versions;
      return [...stored].every(([path, version]) => version <= (versions.get(path) ?? 0));
    },
    undoActive: (undoId) => undo.isActive(undoId, options.now().getTime()) !== null,
    chatTaken: (key) => asking.has(key),
    flush,
    storageStatus() {
      return storage;
    },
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
