import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppRequest } from "../server/handler.js";
import type { Budget } from "./budget.js";
import type { CloudDb, Visitor } from "./db.js";
import { cloudBar, deletePage, invitePage, notePage } from "./pages.js";
import { SESSION_PORT, type CloudSession } from "./session.js";

/**
 * 真实版的 HTTP 入口。
 * - /i/邀请码：说明页，点「开始使用」才新建访客；链接预览和爬虫只会 GET，不会占名额
 * - 带访客 cookie 的请求进这位访客自己的 Lumi；没有 cookie 的请求进演示站
 * - 公网的 Host / Origin 换成产品代码认识的本机地址，同源检查和 CSRF 照旧生效
 */

const COOKIE = "lumi_visitor";
const TOKEN = /^[a-f0-9]{64}$/;
const INVITE = /^\/i\/([A-Za-z0-9_-]{16,64})$/;
const KEEP_DAYS = 30;
const BODY_LIMIT = 16 * 1024;
const MAX_SESSIONS = 30;
const IDLE_MS = 20 * 60 * 1000;
const LOCAL_HOST = `127.0.0.1:${String(SESSION_PORT)}`;
const LOCAL_ORIGIN = `http://${LOCAL_HOST}`;
/** 演示时钟和手动生成早报只给演示站用 */
const DEMO_ONLY = new Set(["/demo", "/clock", "/briefings/generate"]);
const HTML = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" };

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export interface CloudOptions {
  db: CloudDb;
  budget: Pick<Budget, "open">;
  openSession: (visitorId: string) => Promise<CloudSession>;
  demo: Handler;
  readAsset: (name: string) => Uint8Array | null;
  now: () => Date;
}

export type CloudHandler = Handler & {
  /** 收起空闲的访客；定时调用 */
  sweep(): Promise<void>;
  /** 存好全部数据再退出 */
  close(): Promise<void>;
};

interface Entry {
  session: Promise<CloudSession>;
  lastSeen: number;
  active: number;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= BODY_LIMIT) chunks.push(chunk);
    });
    req.on("end", () => resolve(size > BODY_LIMIT ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string | Uint8Array): void {
  if (res.headersSent) return;
  res.writeHead(status, headers);
  res.end(body);
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function withBar(html: string, bar: string): string {
  const open = html.indexOf("<body");
  const close = open === -1 ? -1 : html.indexOf(">", open);
  return close === -1 ? html : html.slice(0, close + 1) + bar + html.slice(close + 1);
}

export function createCloudHandler(options: CloudOptions): CloudHandler {
  const sessions = new Map<string, Entry>();
  const nowMs = (): number => options.now().getTime();

  async function drop(id: string, entry: Entry): Promise<void> {
    if (sessions.get(id) === entry) sessions.delete(id);
    try {
      await (await entry.session).close();
    } catch {
      /* 没打开成功的会话没有东西要存 */
    }
  }

  async function idle(entry: Entry): Promise<boolean> {
    if (entry.active > 0) return false;
    try {
      return !(await entry.session).busy();
    } catch {
      return true;
    }
  }

  async function makeRoom(): Promise<boolean> {
    if (sessions.size < MAX_SESSIONS) return true;
    for (const [id, entry] of [...sessions].sort((left, right) => left[1].lastSeen - right[1].lastSeen)) {
      if (await idle(entry)) {
        await drop(id, entry);
        return true;
      }
    }
    return false;
  }

  function entryOf(id: string): Entry {
    const found = sessions.get(id);
    if (found !== undefined) return found;
    const entry: Entry = { session: options.openSession(id), lastSeen: nowMs(), active: 0 };
    entry.session.catch(() => {
      if (sessions.get(id) === entry) sessions.delete(id);
    });
    sessions.set(id, entry);
    return entry;
  }

  async function invite(code: string, method: string, sameOrigin: boolean, secure: boolean, res: ServerResponse): Promise<void> {
    if (method !== "GET" && method !== "POST") return send(res, 405, { allow: "GET, POST" }, "");
    if (!(await options.db.inviteOpen(code))) {
      return send(res, 404, HTML, notePage("邀请链接不能用了", "它可能已经过期。请找发给你链接的人再要一个。"));
    }
    if (method === "GET") return send(res, 200, HTML, invitePage("这是体验版，能说的话有限，左下角会告诉你还剩几句。"));
    if (!sameOrigin) return send(res, 403, HTML, notePage("没有打开", "请从邀请链接的页面里点「开始使用」。"));
    const token = randomBytes(32).toString("hex");
    const id = await options.db.joinInvite(code, hashToken(token));
    if (id === null) return send(res, 403, HTML, notePage("名额用完了", "这个邀请链接已经满员。请找发给你链接的人再要一个。"));
    send(res, 303, { location: "/", "set-cookie": cookie(token, secure) }, "");
  }

  function cookie(token: string, secure: boolean): string {
    const age = token.length === 0 ? 0 : KEEP_DAYS * 86_400;
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(age)}${secure ? "; Secure" : ""}`;
  }

  async function visit(visitor: Visitor, token: string, secure: boolean, publicOrigin: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const path = req.url ?? "/";
    const pathname = path.split("?")[0] ?? "/";
    const origin = first(req.headers.origin);
    const body = await readBody(req);
    if (body === null) return send(res, 413, HTML, notePage("内容太长", "请把这句话写短一点再发。"));

    if (pathname === "/my-data/delete") {
      if (method === "GET") return send(res, 200, HTML, deletePage());
      if (method !== "POST" || origin !== publicOrigin) return send(res, 403, HTML, notePage("没有删除", "请从删除页面里点「全部删除」。"));
      const entry = sessions.get(visitor.id);
      if (entry !== undefined) await drop(visitor.id, entry);
      await options.db.deleteVisitor(visitor.id);
      return send(res, 303, { location: "/", "set-cookie": cookie("", secure) }, "");
    }
    if (DEMO_ONLY.has(pathname)) return send(res, 303, { location: "/" }, "");

    let left = visitor.messagesLimit - visitor.messagesUsed;
    if (method === "POST" && pathname === "/chat" && (new URLSearchParams(body).get("text") ?? "").trim().length > 0) {
      if (origin !== publicOrigin) return send(res, 403, HTML, notePage("没有发出去", "请从 Lumi 的页面里发送。"));
      if (!(await options.budget.open())) {
        return send(res, 429, HTML, notePage("今天的体验额度用完了", "明天会自动恢复。你的数据都在，已有的内容可以照常看。"));
      }
      left = await options.db.useMessage(visitor.id);
      if (left < 0) return send(res, 429, HTML, notePage("体验的句数用完了", "你的待办、追踪和资料都还在，可以照常查看和修改。"));
    }

    if (!sessions.has(visitor.id) && !(await makeRoom())) {
      return send(res, 503, { ...HTML, "retry-after": "60" }, notePage("现在人有点多", "请过一分钟再打开。"));
    }
    const entry = entryOf(visitor.id);
    entry.active += 1;
    entry.lastSeen = nowMs();
    try {
      const session = await entry.session;
      const headers: Record<string, string | undefined> = {};
      for (const [key, value] of Object.entries(req.headers)) headers[key.toLowerCase()] = first(value);
      headers.host = LOCAL_HOST;
      delete headers.cookie;
      if (headers.origin !== undefined) headers.origin = headers.origin === publicOrigin ? LOCAL_ORIGIN : "null";
      const appReq: AppRequest = { method, path, headers, body };
      const response = await session.handle(appReq);
      const out: Record<string, string> = { ...response.headers, "x-robots-tag": "noindex", "set-cookie": cookie(token, secure) };
      if (response.bytes !== undefined) return send(res, response.status, out, response.bytes);
      out["cache-control"] = "no-store";
      const isPage = (out["content-type"] ?? "").startsWith("text/html");
      send(res, response.status, out, isPage ? withBar(response.body, cloudBar(Math.max(0, left))) : response.body);
    } finally {
      entry.active -= 1;
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const pathname = (req.url ?? "/").split("?")[0] ?? "/";
    if (pathname === "/healthz") return send(res, 200, { "content-type": "text/plain; charset=utf-8" }, "ok");
    if (pathname === "/favicon.ico") return send(res, 404, { "cache-control": "public, max-age=86400" }, "");
    if (pathname.startsWith("/assets/")) {
      // 脚本和音效谁来要都一样，不用打开任何人的数据
      const name = pathname.slice("/assets/".length);
      const bytes = method === "GET" && /^(?:lumi\.js|sfx\/[a-z]+\.mp3)$/.test(name) ? options.readAsset(name) : null;
      if (bytes === null) return send(res, 404, { "content-type": "text/plain; charset=utf-8" }, "");
      const type = name.endsWith(".js") ? "text/javascript; charset=utf-8" : "audio/mpeg";
      return send(res, 200, { "content-type": type, "cache-control": "no-cache", "x-content-type-options": "nosniff" }, bytes);
    }

    const secure = first(req.headers["x-forwarded-proto"])?.split(",")[0]?.trim() === "https";
    const publicOrigin = `${secure ? "https" : "http"}://${first(req.headers.host) ?? ""}`;
    try {
      const code = INVITE.exec(pathname)?.[1];
      const token = readCookie(first(req.headers.cookie), COOKIE);
      const visitor = token !== null && TOKEN.test(token) ? await options.db.findVisitor(hashToken(token)) : null;
      if (code !== undefined) {
        if (visitor !== null) return send(res, 303, { location: "/" }, "");
        return await invite(code, method, first(req.headers.origin) === publicOrigin, secure, res);
      }
      if (visitor !== null && token !== null) return await visit(visitor, token, secure, publicOrigin, req, res);
    } catch {
      return send(res, 503, { ...HTML, "retry-after": "10" }, notePage("暂时打不开", "Lumi 这边出了点问题，你的数据没有丢。请过一会儿再试。"));
    }
    await options.demo(req, res);
  }

  return Object.assign(handle, {
    async sweep() {
      const cutoff = nowMs() - IDLE_MS;
      for (const [id, entry] of [...sessions]) {
        if (entry.lastSeen < cutoff && (await idle(entry))) await drop(id, entry);
      }
    },
    async close() {
      await Promise.all([...sessions].map(([id, entry]) => drop(id, entry)));
    },
  });
}
