import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppRequest, AppResponse } from "../server/handler.js";
import { DEMO_ICON, renderDemoBar } from "./bar.js";
import { seedDemo, untilAfterReview } from "./seed.js";
import { createDemoSession, DEMO_PORT, readDemoAsset, type DemoSession } from "./session.js";
import { decodeState, encodeState, STATE_CHUNK, STATE_CHUNKS, type DemoData, type DemoState } from "./state.js";

/**
 * 演示站的 HTTP 入口(Vercel 函数和本机 `pnpm demo` 共用)。
 * - 每个访客用 cookie 区分,各自一份内存数据;进度同时存在访客的 cookie 里,服务实例换了也能接着来
 * - cookie 里的进度缺失或校验不过时,从空白重新开始
 * - 把公网的 Host / Origin 换成产品代码认识的本机地址,同源检查和 CSRF 照旧生效
 * - 在每个页面顶部加一条演示说明
 */

const COOKIE = "lumi_demo";
/** 真实版域名上，没登录的人看到的入口：开屏时在最下面，进了看板就在页面末尾。静态演示不经过这里 */
const RESUME = '<style>.lumi-resume{position:fixed;z-index:13;left:50%;bottom:calc(14px + env(safe-area-inset-bottom));transform:translateX(-50%);padding:10px 6px;font-size:13px;color:var(--color-muted);white-space:nowrap}html.embed .lumi-resume{display:none}body:not(.lumi-pre) .lumi-resume{position:static;transform:none;display:block;width:max-content;margin:-104px auto 60px}</style><a class="lumi-resume" href="/recover">已经在用？用恢复码继续</a>';
const BODY_LIMIT = 16 * 1024;
const MAX_SESSIONS = 40;
const IDLE_MS = 30 * 60 * 1000;
const LOCAL_HOST = `127.0.0.1:${String(DEMO_PORT)}`;
const LOCAL_ORIGIN = `http://${LOCAL_HOST}`;
const SID = /^[a-f0-9]{32}$/;
/** 数据没变时,进度 cookie 隔这么久才续期一次:慢的旧响应不会总去覆盖新进度 */
const RENEW_MS = 5 * 60 * 1000;

interface Entry {
  session: Promise<DemoSession>;
  lastSeen: number;
  seq: number;
  /** 最近一次写进 cookie 的进度原文 */
  text: string | null;
  /** 最近一次写进 cookie 的数据,用来判断有没有变 */
  data: string;
  savedAt: number;
  restarted: boolean;
  restored: boolean;
}

type Headers = Record<string, string | string[]>;

export interface DemoHttpOptions {
  now?: () => Date;
  timeZone?: string;
  /** 开场就有内容(默认);测试可以从空白开始 */
  seeded?: boolean;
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

function send(res: ServerResponse, status: number, headers: Headers, body: string | Uint8Array): void {
  res.statusCode = status;
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end(body);
}

/** 表单口令由访客编号算出,所有实例一致;进产品代码前换成本实例自己的口令 */
function publicCsrf(sid: string): string {
  return createHash("sha256").update(`lumi-demo-csrf:${sid}`).digest("hex").slice(0, 32);
}

function swapCsrf(body: string, from: string, to: string): string {
  return body
    .split("&")
    .map((pair) => (pair === `csrf=${from}` ? `csrf=${to}` : pair))
    .join("&");
}

function readStateText(header: string | undefined): string | null {
  let text = "";
  for (let index = 0; index < STATE_CHUNKS; index += 1) {
    const chunk = readCookie(header, `${COOKIE}_${String(index)}`);
    if (chunk === null) break;
    text += chunk;
  }
  return text === "" ? null : text;
}

function injectBar(html: string, bar: string): string {
  const open = html.indexOf("<body");
  if (open === -1) return html;
  const close = html.indexOf(">", open);
  if (close === -1) return html;
  return html.slice(0, close + 1).replace("</head>", `${DEMO_ICON}</head>`) + bar + html.slice(close + 1);
}

export type DemoHttpHandler = ((req: IncomingMessage, res: ServerResponse, how?: { resume: boolean }) => Promise<void>) & {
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
        drop(sid);
      }
    }
    while (sessions.size >= MAX_SESSIONS) {
      let oldest: [string, Entry] | null = null;
      for (const item of sessions) if (oldest === null || item[1].lastSeen < oldest[1].lastSeen) oldest = item;
      if (oldest === null) break;
      drop(oldest[0]);
    }
  }

  function drop(sid: string): void {
    const entry = sessions.get(sid);
    if (entry === undefined) return;
    sessions.delete(sid);
    entry.session.then((session) => session.close(), () => {});
  }

  function add(sid: string, saved: DemoState | null, text: string | null, fresh?: DemoData): Entry {
    drop(sid);
    sweep();
    const entry: Entry = {
      session: createDemoSession(now, saved?.demo ?? fresh),
      lastSeen: Date.now(),
      seq: saved?.seq ?? 0,
      text,
      data: saved === null ? "" : JSON.stringify([saved.restarted, saved.demo]),
      savedAt: saved?.savedAt ?? 0,
      restarted: saved?.restarted ?? false,
      restored: saved !== null,
    };
    sessions.set(sid, entry);
    return entry;
  }

  function open(): { sid: string; entry: Entry } {
    const sid = randomBytes(16).toString("hex");
    return { sid, entry: add(sid, null, null, options.seeded === false ? undefined : seedDemo(now())) };
  }

  /** 找到这位访客的数据:内存和 cookie 里哪份新用哪份,都没有就返回 null */
  function find(sid: string, cookies: string | undefined): Entry | null {
    const entry = sessions.get(sid);
    const text = readStateText(cookies);
    if (text === null || text === entry?.text) return entry ?? null;
    const saved = decodeState(sid, text);
    if (saved === null || (entry !== undefined && entry.seq > saved.seq)) return entry ?? null;
    return add(sid, saved, text);
  }

  function cookieHeader(name: string, value: string, maxAge: number, secure: boolean): string {
    return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(maxAge)}${secure ? "; Secure" : ""}`;
  }

  /** 访客编号每次都续期;进度只在变了、浏览器里的不是最新、或快到期时重写 */
  async function saveCookies(sid: string, entry: Entry, cookies: string | undefined, secure: boolean): Promise<string[]> {
    const out = [cookieHeader(COOKIE, sid, IDLE_MS / 1000, secure)];
    const demo = (await entry.session).snapshot();
    const data = JSON.stringify([entry.restarted, demo]);
    if (data !== entry.data || Date.now() - entry.savedAt > RENEW_MS) {
      const savedAt = Date.now();
      const text = encodeState(sid, { v: 1, seq: entry.seq + 1, savedAt, restarted: entry.restarted, demo });
      // 放不下时保留上一份,本实例内存里的数据仍是全的
      if (text !== null) Object.assign(entry, { text, savedAt });
      entry.seq += 1;
      entry.data = data;
    }
    if (entry.text === null || entry.text === readStateText(cookies)) return out;
    for (let index = 0; index < STATE_CHUNKS; index += 1) {
      const name = `${COOKIE}_${String(index)}`;
      const chunk = entry.text.slice(index * STATE_CHUNK, (index + 1) * STATE_CHUNK);
      if (chunk !== "") out.push(cookieHeader(name, chunk, (IDLE_MS + RENEW_MS) / 1000, secure));
      else if (readCookie(cookies, name) !== null) out.push(cookieHeader(name, "", 0, secure));
    }
    return out;
  }

  const handle = async (req: IncomingMessage, res: ServerResponse, how: { resume: boolean } = { resume: false }): Promise<void> => {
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

    const cookies = first(req.headers.cookie);
    const sameOrigin = first(req.headers.origin) === publicOrigin;
    /** 开一份新数据并回到首页 */
    const sendFresh = async (restarted: boolean): Promise<void> => {
      const { sid, entry } = open();
      entry.restarted = restarted;
      try {
        send(res, 303, { location: "/", "set-cookie": await saveCookies(sid, entry, cookies, secure) }, "");
      } catch {
        drop(sid);
        send(res, 500, { "content-type": "text/plain; charset=utf-8" }, "");
      }
    };

    if (path === "/demo-restart") {
      if (method !== "POST") {
        send(res, 405, { allow: "POST" }, "");
        return;
      }
      if (!sameOrigin) {
        send(res, 403, { "content-type": "text/plain; charset=utf-8" }, "");
        return;
      }
      const old = readCookie(cookies, COOKIE);
      if (old !== null) drop(old);
      await sendFresh(false);
      return;
    }

    const cookie = readCookie(cookies, COOKIE);
    const known = cookie !== null && SID.test(cookie) ? cookie : null;
    let sid = known ?? "";
    let entry = known === null ? null : find(known, cookies);
    if (entry === null) {
      if (method === "POST") {
        // 数据已经不在了,这次提交对不上任何内容:本站页面发来的就重新开始,别处发来的拒绝,也不动访客的 cookie
        if (sameOrigin) await sendFresh(known !== null);
        else send(res, 403, { "content-type": "text/plain; charset=utf-8" }, "");
        return;
      }
      ({ sid, entry } = open());
      entry.restarted = known !== null;
    }

    // 剧情要到评审之后才能打勾:把演示时钟拨过去,中间没有要查的事
    if (path === "/demo-later") {
      if (method !== "POST" || !sameOrigin) {
        send(res, method === "POST" ? 403 : 405, method === "POST" ? {} : { allow: "POST" }, "");
        return;
      }
      const session = await entry.session;
      const demo = session.snapshot();
      const skip = untilAfterReview(session.now());
      if (skip > 0 && demo.data.clock !== undefined) {
        demo.data.clock.offsetMs += skip;
        const { seq, restarted } = entry;
        entry = add(sid, { v: 1, seq, savedAt: Date.now(), restarted, demo }, null);
        entry.data = "";
      }
      send(res, 303, { location: "/", "set-cookie": await saveCookies(sid, entry, cookies, secure) }, "");
      return;
    }

    const headers: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(req.headers)) headers[key.toLowerCase()] = first(value);
    headers.host = LOCAL_HOST;
    if (headers.origin !== undefined) headers.origin = sameOrigin ? LOCAL_ORIGIN : "null";

    const run = async (visitor: string, current: Entry): Promise<{ response: AppResponse; session: DemoSession }> => {
      current.lastSeen = Date.now();
      const session = await current.session;
      const appReq: AppRequest = { method, path, headers, body: swapCsrf(body, publicCsrf(visitor), session.csrf) };
      if (method === "GET") await session.settle(4000);
      const response = await session.handle(appReq);
      if (method === "POST") await session.settle(20000);
      return { response, session };
    };

    try {
      let result = await run(sid, entry).catch((error: unknown) => {
        if (entry?.restored !== true) throw error;
        return null;
      });
      if (result === null || (entry.restored && result.response.status >= 500)) {
        // cookie 里的进度格式对、内容却用不了:重新开始,不把错误给访客
        drop(sid);
        if (method === "POST") {
          await sendFresh(true);
          return;
        }
        ({ sid, entry } = open());
        entry.restarted = true;
        result = await run(sid, entry);
      }
      const { response, session } = result;
      const out: Headers = { ...response.headers, "x-robots-tag": "noindex" };
      const isHtml = (response.headers["content-type"] ?? "").startsWith("text/html") && response.bytes === undefined;
      const restarted = entry.restarted;
      if (isHtml) entry.restarted = false;
      // 每次都续期:演示中途一直在点的人,数据不会在 30 分钟时被清掉
      out["set-cookie"] = await saveCookies(sid, entry, cookies, secure);
      if (response.bytes !== undefined) {
        send(res, response.status, out, response.bytes);
        return;
      }
      const page = isHtml ? injectBar(how.resume ? response.body.replace("</body>", `${RESUME}</body>`) : response.body, renderDemoBar({ start: session.start, restarted })) : response.body;
      send(res, response.status, out, page.replaceAll(session.csrf, publicCsrf(sid)));
    } catch {
      drop(sid);
      send(res, 500, { "content-type": "text/plain; charset=utf-8" }, "");
    }
  };

  return Object.assign(handle, {
    close(): void {
      for (const sid of [...sessions.keys()]) drop(sid);
    },
  });
}
