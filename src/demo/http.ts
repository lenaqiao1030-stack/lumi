import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppRequest, AppResponse } from "../server/handler.js";
import { renderDemoBar } from "./bar.js";
import { createDemoSession, DEMO_PORT, readDemoAsset, type DemoSession } from "./session.js";

/**
 * 演示站的 HTTP 入口(Vercel 函数和本机 `pnpm demo` 共用)。
 * - 每个访客用 cookie 区分,各自一份内存数据;新访客、或服务实例换了,都从空白开始
 * - 把公网的 Host / Origin 换成产品代码认识的本机地址,同源检查和 CSRF 照旧生效
 * - 在每个页面顶部加一条演示说明
 */

const COOKIE = "lumi_demo";
const BODY_LIMIT = 16 * 1024;
const MAX_SESSIONS = 40;
const IDLE_MS = 30 * 60 * 1000;
const LOCAL_HOST = `127.0.0.1:${String(DEMO_PORT)}`;
const LOCAL_ORIGIN = `http://${LOCAL_HOST}`;
const SID = /^[a-f0-9]{32}$/;

interface Entry {
  session: Promise<DemoSession>;
  lastSeen: number;
}

export interface DemoHttpOptions {
  now?: () => Date;
  timeZone?: string;
}

function readCookie(header: string | undefined, name: string): string | null {
  if (header === undefined) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (chunk: Buffer) => {
      if (tooBig) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        tooBig = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(tooBig ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string | Uint8Array): void {
  res.statusCode = status;
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end(body);
}

function injectBar(html: string, bar: string): string {
  const open = html.indexOf("<body");
  if (open === -1) return html;
  const close = html.indexOf(">", open);
  if (close === -1) return html;
  return html.slice(0, close + 1) + bar + html.slice(close + 1);
}

export type DemoHttpHandler = ((req: IncomingMessage, res: ServerResponse) => Promise<void>) & {
  /** 关掉所有访客的演示服务(测试和本机预览退出时用) */
  close(): void;
};

export function createDemoHttpHandler(options: DemoHttpOptions = {}): DemoHttpHandler {
  // 演示故事发生在上海(目标城市是上海、杭州),Vercel 默认 UTC,统一按上海时间
  process.env.TZ = options.timeZone ?? "Asia/Shanghai";
  const sessions = new Map<string, Entry>();
  const now = options.now ?? (() => new Date());

  function sweep(): void {
    const cutoff = Date.now() - IDLE_MS;
    for (const [sid, entry] of sessions) {
      if (entry.lastSeen < cutoff) {
        sessions.delete(sid);
        void entry.session.then((session) => session.close());
      }
    }
    while (sessions.size >= MAX_SESSIONS) {
      let oldest: [string, Entry] | null = null;
      for (const item of sessions) if (oldest === null || item[1].lastSeen < oldest[1].lastSeen) oldest = item;
      if (oldest === null) break;
      sessions.delete(oldest[0]);
      void oldest[1].session.then((session) => session.close());
    }
  }

  function open(): { sid: string; entry: Entry } {
    sweep();
    const sid = randomBytes(16).toString("hex");
    const entry: Entry = { session: createDemoSession(now), lastSeen: Date.now() };
    sessions.set(sid, entry);
    return { sid, entry };
  }

  function cookieHeader(sid: string, secure: boolean): string {
    return `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(IDLE_MS / 1000)}${secure ? "; Secure" : ""}`;
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const host = first(req.headers.host) ?? "";
    const proto = first(req.headers["x-forwarded-proto"])?.split(",")[0]?.trim() === "https" ? "https" : "http";
    const publicOrigin = `${proto}://${host}`;
    const secure = proto === "https";
    const path = req.url ?? "/";

    let body: string | null;
    try {
      body = await readBody(req);
    } catch {
      send(res, 400, { "content-type": "text/plain; charset=utf-8" }, "");
      return;
    }
    if (body === null) {
      send(res, 413, { "content-type": "text/plain; charset=utf-8" }, "");
      return;
    }

    // 浏览器会和页面同时来要图标；不能为它新开一份数据，否则会换掉访客的 cookie
    if (path === "/favicon.ico") {
      send(res, 404, { "cache-control": "public, max-age=86400" }, "");
      return;
    }

    // 自动演示的脚本：只有演示站有这个地址，产品页面不引用它
    if (path === "/demo-guide.js") {
      const script = method === "GET" ? readDemoAsset("demo-guide.js") : null;
      if (script === null) send(res, 404, { "content-type": "text/plain; charset=utf-8" }, "");
      else send(res, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff" }, script);
      return;
    }

    if (path === "/demo-restart") {
      if (method !== "POST") {
        send(res, 405, { allow: "POST" }, "");
        return;
      }
      if (first(req.headers.origin) !== publicOrigin) {
        send(res, 403, { "content-type": "text/plain; charset=utf-8" }, "");
        return;
      }
      const old = readCookie(first(req.headers.cookie), COOKIE);
      if (old !== null && sessions.has(old)) {
        const entry = sessions.get(old);
        sessions.delete(old);
        void entry?.session.then((session) => session.close());
      }
      const { sid } = open();
      send(res, 303, { location: "/", "set-cookie": cookieHeader(sid, secure) }, "");
      return;
    }

    const cookie = readCookie(first(req.headers.cookie), COOKIE);
    const known = cookie !== null && SID.test(cookie) ? cookie : null;
    let sid: string;
    let entry = known === null ? undefined : sessions.get(known);
    let restarted = false;
    if (entry === undefined || known === null) {
      restarted = known !== null;
      const opened = open();
      sid = opened.sid;
      entry = opened.entry;
    } else {
      sid = known;
    }
    entry.lastSeen = Date.now();

    let session: DemoSession;
    try {
      session = await entry.session;
    } catch {
      sessions.delete(sid);
      send(res, 500, { "content-type": "text/plain; charset=utf-8" }, "");
      return;
    }

    const headers: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(req.headers)) headers[key.toLowerCase()] = first(value);
    headers.host = LOCAL_HOST;
    if (headers.origin !== undefined) headers.origin = headers.origin === publicOrigin ? LOCAL_ORIGIN : "null";
    const appReq: AppRequest = { method, path, headers, body };

    let response: AppResponse;
    try {
      if (method === "GET") await session.settle(4000);
      response = await session.handle(appReq);
      if (method === "POST") await session.settle(20000);
    } catch {
      send(res, 500, { "content-type": "text/plain; charset=utf-8" }, "");
      return;
    }

    const out: Record<string, string> = { ...response.headers, "x-robots-tag": "noindex" };
    // 每次都续期:演示中途一直在点的人,数据不会在 30 分钟时被清掉
    out["set-cookie"] = cookieHeader(sid, secure);
    const type = out["content-type"] ?? "";
    if (response.bytes !== undefined) {
      send(res, response.status, out, response.bytes);
      return;
    }
    const html = type.startsWith("text/html") ? injectBar(response.body, renderDemoBar({ start: session.start, restarted })) : response.body;
    send(res, response.status, out, html);
  };

  return Object.assign(handle, {
    close(): void {
      for (const entry of sessions.values()) void entry.session.then((session) => session.close());
      sessions.clear();
    },
  });
}
