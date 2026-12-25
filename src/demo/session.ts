import { readFileSync } from "node:fs";
import { runServe } from "../cli/serve.js";
import type { CliDeps } from "../cli/run.js";
import { localDate } from "../pa/clock.js";
import { createStoreUndoRegistry } from "../pa/undo-store.js";
import type { AppRequest, AppResponse } from "../server/handler.js";
import { createFileStore, type FsLike } from "../store/index.js";
import { createDemoModel } from "./model.js";
import { SEED_RULES } from "./seed.js";
import { collectDemoData, restoreFiles, type DemoData } from "./state.js";
import { withStory } from "./story.js";
import { addDays, createDemoFetch, createDemoSearch, resolveDemoHost, URLS } from "./web.js";

/** 演示版里每个访客一份独立的数据,放在内存里;服务实例换了或回收后,用访客 cookie 里的进度接着来。 */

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
  /** 本实例的表单口令;每次启动都不同,不直接给访客 */
  csrf: string;
  /** 演示时钟的现在 */
  now(): Date;
  /** 换实例时要带走的数据 */
  snapshot(): DemoData;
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

/** 模拟的报名页写明新截止日是哪天：比记着的那天早两天，和演示的模型说的是同一天。日子每次不一样，所以不写在 web.ts 里 */
function withSignupDay(fetchImpl: typeof fetch, files: Map<string, string>): typeof fetch {
  const read = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const response = await fetchImpl(input, init);
    if (String(input) !== URLS.signup) return response;
    const { items = [] } = JSON.parse(files.get("data/todos.json") ?? "{}") as { items?: { title: string; date: string | null; status: string }[] };
    const date = items.find((item) => item.status === "open" && item.title.includes("报名"))?.date ?? null;
    if (date === null) return response;
    const html = (await response.text()).replace("</body>", `<p>新的报名截止日是 ${addDays(date, -2)}。</p></body>`);
    return new Response(html, { status: response.status, headers: response.headers });
  };
  return read as typeof fetch;
}

const ASSETS = new URL("../../public/", import.meta.url);

export function readDemoAsset(name: string): Uint8Array | null {
  try {
    return readFileSync(new URL(name, ASSETS));
  } catch {
    return null;
  }
}

export async function createDemoSession(now: () => Date = () => new Date(), saved?: DemoData): Promise<DemoSession> {
  const { fs, files } = createMemoryFs();
  const store = createFileStore("data", fs);
  const start = saved?.start ?? localDate(now());
  if (saved !== undefined) restoreFiles(saved, files);
  const story = saved?.story === undefined ? undefined : structuredClone(saved.story);
  if (story !== undefined) files.set("data/rules.json", SEED_RULES);
  // 模型用的「今天」要跟随演示时钟(快进后会变),从时钟文件里算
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
  const model = createDemoModel({ today: () => localDate(clockNow()), memory: saved });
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
    fetchImpl: withSignupDay(createDemoFetch(), files),
    resolveHost: resolveDemoHost,
    signal: controller.signal,
    now,
    model,
    searchProvider: createDemoSearch(),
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
    undo: createStoreUndoRegistry(store, () => clockNow().getTime()),
  };

  const running = runServe(deps);
  const handler = await Promise.race([
    ready,
    running.then((code) => {
      throw new Error(`演示服务没有启动(退出码 ${String(code)})`);
    }),
  ]);

  const probe = await handler({ method: "GET", path: "/demo", headers: { host: `127.0.0.1:${String(DEMO_PORT)}` }, body: "" });
  const csrf = /name="csrf" value="([^"]+)"/.exec(probe.body)?.[1];
  if (csrf === undefined) {
    controller.abort();
    throw new Error("演示页面没有表单口令");
  }

  const session: DemoSession = {
    lastSeen: Date.now(),
    start,
    csrf,
    snapshot: () => collectDemoData(files, { start, ...model.memory(), ...(story === undefined ? {} : { story: structuredClone(story) }) }),
    now: clockNow,
    handle: story === undefined ? handler : withStory(handler, { store, story, now: clockNow, csrf }, `http://127.0.0.1:${String(DEMO_PORT)}`),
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
