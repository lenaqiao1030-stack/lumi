import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { AppResponse } from "../../server/handler.js";
import { DEMO_ICON, renderDemoBar } from "../bar.js";
import { seedDemo, untilAfterReview } from "../seed.js";
import { createDemoSession, DEMO_PORT, type DemoSession } from "../session.js";
import { dataStateSchema, type DemoData } from "../state.js";

/**
 * 不需要服务器的演示站:和 `http.ts` 同一套规矩,只是进度完整地存在访客自己的浏览器里,不走 cookie。
 * 每打开一页都从存着的进度接着来,等于服务器版「每个请求都换一个实例」。
 */

const BODY_LIMIT = 16 * 1024;
const LOCAL_HOST = `127.0.0.1:${String(DEMO_PORT)}`;

export interface SiteStore {
  read(): string | null;
  write(text: string): void;
}

export interface SiteRequest {
  method: string;
  /** 产品里的地址,例如 /todos/xxx?dialog=… */
  path: string;
  body?: string;
  /** 开在对话小窗里的页面(服务器版看 sec-fetch-dest) */
  panel?: boolean;
}

export type SiteResponse = Pick<AppResponse, "status" | "headers" | "body">;

export interface StaticSite {
  request(req: SiteRequest): Promise<SiteResponse>;
  /** 页面要关了:把已经办成、还没来得及存的存下来 */
  flush(): void;
  close(): void;
}

const savedSchema = z.strictObject({
  v: z.literal(1),
  /** 表单口令:一份进度一个,每页都不变 */
  csrf: z.string().regex(/^[a-f0-9]{32}$/),
  restarted: z.boolean(),
  demo: dataStateSchema,
});
type Saved = z.infer<typeof savedSchema>;

interface Entry {
  session: Promise<DemoSession>;
  /** 已经启动好的;flush 不能等 */
  ready: DemoSession | null;
  csrf: string;
  text: string | null;
  restarted: boolean;
  restored: boolean;
}

function parseSaved(text: string): Saved | null {
  try {
    const parsed = savedSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function injectBar(html: string, bar: string): string {
  const open = html.indexOf("<body");
  const close = open === -1 ? -1 : html.indexOf(">", open);
  if (close === -1) return html;
  return html.slice(0, close + 1).replace("</head>", `${DEMO_ICON}</head>`) + bar + html.slice(close + 1);
}

function plain(status: number, headers: Record<string, string> = {}): SiteResponse {
  return { status, headers, body: "" };
}

export function createStaticSite(options: { store: SiteStore; now?: () => Date; seeded?: boolean }): StaticSite {
  const { store } = options;
  const now = options.now ?? (() => new Date());
  let current: Entry | null = null;

  function drop(): void {
    current?.session.then((session) => session.close(), () => {});
    current = null;
  }

  function start(csrf: string, demo: DemoData | undefined, rest: Pick<Entry, "text" | "restarted" | "restored">): Entry {
    drop();
    const entry: Entry = { session: createDemoSession(now, demo), ready: null, csrf, ...rest };
    entry.session.then((session) => { entry.ready = session; }, () => {});
    current = entry;
    return entry;
  }

  function fresh(restarted: boolean): Entry {
    const demo = options.seeded === false ? undefined : seedDemo(now());
    return start(randomBytes(16).toString("hex"), demo, { text: null, restarted, restored: false });
  }

  /** 存着的和手里的不一样,说明别的页面(比如后退回来之前那页)又往前走了,用存着的 */
  function find(text: string | null): Entry | null {
    if (text === null || text === current?.text) return current;
    const saved = parseSaved(text);
    return saved === null ? current : start(saved.csrf, saved.demo, { text, restarted: saved.restarted, restored: true });
  }

  function save(entry: Entry): void {
    if (entry !== current || entry.ready === null) return;
    const text = JSON.stringify({ v: 1, csrf: entry.csrf, restarted: entry.restarted, demo: entry.ready.snapshot() } satisfies Saved);
    if (text === entry.text) return;
    store.write(text);
    entry.text = text;
  }

  async function restart(restarted: boolean): Promise<SiteResponse> {
    const entry = fresh(restarted);
    await entry.session;
    save(entry);
    return plain(303, { location: "/" });
  }

  async function request(req: SiteRequest): Promise<SiteResponse> {
    const method = req.method.toUpperCase();
    const { path, body = "" } = req;
    if (new TextEncoder().encode(body).length > BODY_LIMIT) return plain(413);
    if (path === "/favicon.ico" || path === "/demo-guide.js") return plain(404);
    if (path === "/demo-restart") return method === "POST" ? restart(false) : plain(405, { allow: "POST" });

    const text = store.read();
    let entry = find(text);
    if (entry === null) {
      // 数据已经不在了,这次提交对不上任何内容
      if (method === "POST") return restart(text !== null);
      entry = fresh(text !== null);
    }

    if (path === "/demo-later") {
      if (method !== "POST") return plain(405, { allow: "POST" });
      const session = await entry.session;
      const demo = session.snapshot();
      const skip = untilAfterReview(session.now());
      if (skip > 0 && demo.data.clock !== undefined) {
        demo.data.clock.offsetMs += skip;
        entry = start(entry.csrf, demo, { text: entry.text, restarted: entry.restarted, restored: true });
        await entry.session;
      }
      save(entry);
      return plain(303, { location: "/" });
    }

    const run = async (from: Entry): Promise<{ response: AppResponse; session: DemoSession }> => {
      const session = await from.session;
      const headers: Record<string, string> = { host: LOCAL_HOST };
      if (method === "POST") headers.origin = `http://${LOCAL_HOST}`;
      if (req.panel === true) headers["sec-fetch-dest"] = "iframe";
      const sent = body.split("&").map((pair) => (pair === `csrf=${from.csrf}` ? `csrf=${session.csrf}` : pair)).join("&");
      if (method === "GET") await session.settle(4000);
      const response = await session.handle({ method, path, headers, body: sent });
      if (method === "POST") await session.settle(20000);
      return { response, session };
    };

    let result = await run(entry).catch((error: unknown) => {
      if (entry?.restored !== true) throw error;
      return null;
    });
    if (result === null || (entry.restored && result.response.status >= 500)) {
      // 进度格式对、内容却用不了:重新开始,不把错误给访客
      if (method === "POST") return restart(true);
      entry = fresh(true);
      result = await run(entry);
    }
    const { response, session } = result;
    const isHtml = (response.headers["content-type"] ?? "").startsWith("text/html");
    const { restarted } = entry;
    if (isHtml) entry.restarted = false;
    save(entry);
    const page = isHtml ? injectBar(response.body, renderDemoBar({ start: session.start, restarted })) : response.body;
    return { status: response.status, headers: response.headers, body: page.replaceAll(session.csrf, entry.csrf) };
  }

  return {
    request,
    flush() {
      if (current !== null && store.read() === current.text) save(current);
    },
    close: drop,
  };
}
