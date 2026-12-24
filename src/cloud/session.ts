import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { ModelClient } from "../agent/index.js";
import type { EvidenceStore } from "../assistant/harness/evidence.js";
import type { ResearchContextAggregate } from "../assistant/harness/pipeline.js";
import type { ResearchLimits } from "../assistant/harness/researcher.js";
import type { ToolContextCompactionPolicy } from "../assistant/harness/tool-context.js";
import type { QuotaGate } from "../assistant/quota.js";
import type { Turns } from "../assistant/turns.js";
import type { RecheckOptions } from "../assistant/recheck/index.js";
import type { CliDeps } from "../cli/run.js";
import type { ModelTask } from "../model/index.js";
import { runServe } from "../cli/serve.js";
import { newBriefingId } from "../pa/ids.js";
import { CATCH_UP_FILES, owedToday, readCatchUpData } from "../pa/catch-up.js";
import { parseRules } from "../pa/rules.js";
import { createUndoRegistry } from "../pa/undo.js";
import { briefingsFileSchema, jobsFileSchema } from "../schemas/index.js";
import type { AppRequest, AppResponse } from "../server/handler.js";
import { createFileStore, type FsLike } from "../store/index.js";
import type { SearchProvider } from "../tools/index.js";
import { CloudDbConflictError, type CloudDb, type LoadedFiles, type SharedReport } from "./db.js";
import { reportIdOf, type SharedReports } from "./reports.js";

/** 一位访客的 Lumi：数据先放内存，改动随后存进数据库；下次打开从数据库读回来。 */

export const SESSION_PORT = 4173;
const SAVE_DELAY_MS = 400;
const SAVE_RETRY_MS = 5_000;
/** 模型调用记录只留在内存里，不存进数据库 */
const NOT_SAVED = /^data\/traces\//;

/** 真实模型比代码默认值慢，按本机实测放宽 */
export const SESSION_RULES = JSON.stringify({ researcher: { maxTurns: 6, maxToolCalls: 10, maxDurationSec: 300 }, assistant: { timeoutSec: 90 } });
/** 一次研究最多搜几次、每个网页最多放多少字进上下文 */
export const SESSION_RESEARCH_LIMITS: ResearchLimits = { maxSearches: 4, pageChars: 8_000 };

/** 一次最多输出多少 token，思考算在内。线上思考调低以后最多用到 470（P-61） */
export const SESSION_OUTPUT_TOKENS = { chat: 2_000, research: 2_000, check: 2_000, material: 3_000 } as const;

/** 对话最多排 75 秒、答 90 秒；比它早的「正在答」一定是中断了 */
const CHAT_ALIVE_MS = 170_000;

/** 谁在替这位访客做今天的事。存在访客自己的数据里，靠版本号保证同一时间只有一个实例在做 */
export const CLAIM_FILE = "data/round.json";
const CLAIM_MS = 10 * 60 * 1000;
const TICK_MS = 60 * 1000;
const claimSchema = z.object({ holder: z.string(), expiresAt: z.string() });

export function claimedByOther(text: string | undefined, now: Date, holder: string | null): boolean {
  if (text === undefined) return false;
  try {
    const claim = claimSchema.parse(JSON.parse(text));
    return claim.holder !== holder && claim.expiresAt > now.toISOString();
  } catch {
    return false; // 读不懂就当没人占着
  }
}

export interface DayTally {
  watches: number;
  changed: number;
  failed: number;
}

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
  /** 补上今天 09:00 欠的追踪和备资料；排上就返回，不等查完。false 是别的实例正在做，或手上不是最新的数据 */
  catchUp(): Promise<boolean>;
  /** 这个时间以后查了几条、几条有变化、几件没做成 */
  tally(sinceIso: string): DayTally;
  close(): Promise<void>;
}

export interface SessionOptions {
  visitorId: string;
  /** 收起时还可以再等多久（毫秒），让正在答、正在查的做完；平时是 0，服务要停时才有 */
  graceMs?: () => number;
  /** 主模型停着：后台的检查先不开始 */
  paused?: () => boolean;
  /** 打开时如果别的实例正在答，最多等这么久、多久看一次；测试用 */
  handover?: { waitMs: number; pollMs: number };
  /** 不是访客自己打开的：不更新「最近来过」 */
  quiet?: boolean;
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
  /** 传入才先看额度再开始检查、备资料和目标研究 */
  quota?: QuotaGate;
  /** 人多时排队 */
  turns?: Turns;
  reports: SharedReports;
  /** 没配早报钟点 */
  newsOff?: boolean;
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

/** 有一句正在答，而且还没到时限 */
function answering(files: ReadonlyMap<string, string>, now: Date): boolean {
  const text = files.get("data/jobs.json");
  if (text === undefined || !text.includes('"status": "running"')) return false;
  const since = new Date(now.getTime() - CHAT_ALIVE_MS).toISOString();
  try {
    return jobsFileSchema.parse(JSON.parse(text)).items.some((job) => job.kind === "chat" && job.status === "running" && job.startedAt > since);
  } catch {
    return false;
  }
}

/** 发布时新旧两个实例会同时在：旧的正在答这位访客的话，就等它答完再打开，免得把那句当成断了 */
async function loadWhenAnswered(options: SessionOptions): Promise<LoadedFiles> {
  const { waitMs, pollMs } = options.handover ?? { waitMs: 28_000, pollMs: 1_000 };
  const deadline = Date.now() + waitMs;
  for (;;) {
    const loaded = await options.db.loadVersionedFiles(options.visitorId);
    if (Date.now() >= deadline || !answering(loaded.files, options.now())) return loaded;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

export async function openCloudSession(options: SessionOptions): Promise<CloudSession> {
  if (options.quiet !== true) await options.db.touchVisitor(options.visitorId);
  const loaded = await loadWhenAnswered(options);
  const files = loaded.files;
  const versions = loaded.versions;
  const dirty = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<boolean> | null = null;
  let storage: "saved" | "saving" | "conflict" = "saved";
  let closed = false;
  let closing = false;
  const holder = randomBytes(8).toString("hex");
  let claimedUntil = 0;
  let owe: () => number = () => 0;
  let leave: () => void = () => {};
  let markStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });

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
  const rules = parseRules(SESSION_RULES).rules;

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
    researchLimits: SESSION_RESEARCH_LIMITS,
    readFile: (path) => (normalize(path) === "data/rules.json" ? SESSION_RULES : (files.get(normalize(path)) ?? null)),
    writeFile: put,
    listFiles: () => [],
    readAsset: options.readAsset,
    store,
    undo,
    hosted: {
      recheck: options.recheck,
      quota: options.quota,
      turns: options.turns,
      outputTokens: SESSION_OUTPUT_TOKENS,
      onStart(run, stopStarting) {
        owe = run;
        leave = stopStarting;
        markStarted();
      },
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
      newsOff: options.newsOff,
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
  await Promise.race([started, running.catch(() => {})]);
  // 打开时补扫的事先做完，第一眼就能看到要你定的
  for (let count = 0; count < 100 && waiting(); count += 1) await new Promise((resolve) => setTimeout(resolve, 5));

  const working = (): boolean => /"status": "running"/.test(files.get("data/jobs.json") ?? "") || waiting();
  const busy = (): boolean => !closing && working();
  const claimText = (untilMs: number): string => JSON.stringify({ holder, expiresAt: new Date(untilMs).toISOString() });

  /** 占住今天的活。先确认手上是最新的数据，再用版本号抢，两个实例只有一个能成 */
  async function claim(): Promise<boolean> {
    const nowMs = options.now().getTime();
    if (claimedUntil > nowMs) return true;
    if (!(await flush())) return false;
    const stored = await options.db.loadVersionedFiles(options.visitorId, [CLAIM_FILE, ...CATCH_UP_FILES.map((name) => `data/${name}.json`)]);
    if ([...stored.versions].some(([path, version]) => path !== CLAIM_FILE && version > (versions.get(path) ?? 0))) return false;
    if (claimedByOther(stored.files.get(CLAIM_FILE), options.now(), holder)) return false;
    const content = claimText(nowMs + CLAIM_MS);
    const expectedVersion = stored.versions.get(CLAIM_FILE) ?? 0;
    const saved = await options.db.saveVersionedFiles(options.visitorId, new Map([[CLAIM_FILE, { content, expectedVersion }]]));
    versions.set(CLAIM_FILE, saved.get(CLAIM_FILE) ?? expectedVersion + 1);
    files.set(CLAIM_FILE, content);
    claimedUntil = nowMs + CLAIM_MS;
    return true;
  }

  async function catchUpOnce(): Promise<boolean> {
    if (closing || busy() || owedToday(readCatchUpData(store, "me"), options.now(), rules).length === 0) return true;
    if (options.paused?.() === true) return false; // 模型连不上时先不开始，下一分钟再看
    try {
      if (!(await claim())) return false;
    } catch {
      return false; // 被别人抢先，或数据库暂时不通：下一分钟再看
    }
    if (!closing) owe();
    return true;
  }

  let catching: Promise<boolean> | null = null;
  const catchUp = (): Promise<boolean> => {
    catching ??= catchUpOnce().catch(() => false).finally(() => {
      catching = null;
    });
    return catching;
  };
  // 不等它：访客先看到看板，查完的结果随后出现
  void catchUp();
  const tick = setInterval(() => {
    const nowMs = options.now().getTime();
    if (!busy()) void catchUp();
    else if (claimedUntil > nowMs && claimedUntil - nowMs < CLAIM_MS / 2) {
      claimedUntil = nowMs + CLAIM_MS;
      put(CLAIM_FILE, claimText(claimedUntil));
    }
  }, TICK_MS);
  tick.unref();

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
    busy,
    catchUp,
    tally(sinceIso) {
      const data = readCatchUpData(store, "me");
      const runs = data.runs.filter((run) => run.createdAt >= sinceIso);
      const briefs = data.jobs.filter((job) => job.kind === "material" && job.startedAt >= sinceIso && job.status === "failed");
      return {
        watches: runs.length,
        changed: runs.filter((run) => run.status === "ok" && run.outcome !== "no_change").length,
        failed: runs.filter((run) => run.status === "failed").length + briefs.length,
      };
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
      closing = true;
      clearInterval(tick);
      if (catching !== null) await catching;
      const deadline = Date.now() + (options.graceMs?.() ?? 0);
      if (Date.now() < deadline) leave();
      while (working() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      controller.abort();
      await running;
      // 和最后的改动一起存：别的实例看到放手时，也看得到做完了什么
      if (claimedUntil > options.now().getTime()) put(CLAIM_FILE, claimText(options.now().getTime()));
      if (timer !== null) clearTimeout(timer);
      timer = null;
      await flush();
      closed = true;
      if (dirty.size > 0) await flush();
    },
  };
}
