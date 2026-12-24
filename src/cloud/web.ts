import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { iconFile } from "../page/icon.js";

/** 真实版收发网页的几样小工具：开着和关着时共用 */

export const COOKIE = "lumi_visitor";
/** 用不了真实版的人点了「看演示」；一小时后回到说明页 */
export const SEE_DEMO_COOKIE = "lumi_see_demo";
export const SEE_DEMO_PATH = "/see-demo";
export const SEE_DEMO_SECONDS = 60 * 60;
export const TOKEN = /^[a-f0-9]{64}$/;
export const INVITE = /^\/i\/([A-Za-z0-9_-]{16,64})$/;
export const HTML = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" };
const BODY_LIMIT = 16 * 1024;

export type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

export function namedCookie(name: string, value: string, secure: boolean, age: number): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(age)}${secure ? "; Secure" : ""}`;
}

export function readBody(req: IncomingMessage): Promise<string | null> {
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

export function send(res: ServerResponse, status: number, headers: Record<string, string | string[]>, body: string | Uint8Array): void {
  if (res.headersSent) return;
  res.writeHead(status, headers);
  res.end(body);
}

interface Asset {
  bytes: Uint8Array;
  etag: string;
  /** 写在脚本地址里的那一版 */
  version: string;
}

/** 脚本和音效：内容一样就不重发。标签按内容算，部署了新的自然就变 */
export function createAssets(read: (name: string) => Uint8Array | null): (name: string) => Asset | null {
  const kept = new Map<string, Asset>();
  return (name) => {
    const found = kept.get(name);
    if (found !== undefined) return found;
    const bytes = read(name);
    if (bytes === null) return null;
    const version = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const made = { bytes, etag: `"${version}"`, version };
    kept.set(name, made);
    return made;
  };
}

/** 中间的代理压缩以后会加上 W/ */
export function sameTag(asked: string | undefined, etag: string): boolean {
  return asked !== undefined && asked.split(",").some((one) => one.trim().replace(/^W\//, "") === etag);
}

/** 图标谁来要都给；不是图标就返回 false */
export function sendIcon(pathname: string, res: ServerResponse): boolean {
  const icon = iconFile(pathname);
  if (icon === null) return false;
  send(res, 200, { "content-type": icon.type, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" }, icon.bytes);
  return true;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface Place {
  method: string;
  pathname: string;
  secure: boolean;
  publicOrigin: string;
  /** 从自己的页面里提交的 */
  sameOrigin: boolean;
  /** 访客口令；没有或格式不对就是 null */
  token: string | null;
}

export function placeOf(req: IncomingMessage): Place {
  const secure = first(req.headers["x-forwarded-proto"])?.split(",")[0]?.trim() === "https";
  const publicOrigin = `${secure ? "https" : "http"}://${first(req.headers.host) ?? ""}`;
  const token = readCookie(first(req.headers.cookie), COOKIE);
  return {
    method: (req.method ?? "GET").toUpperCase(),
    pathname: (req.url ?? "/").split("?")[0] ?? "/",
    secure,
    publicOrigin,
    sameOrigin: first(req.headers.origin) === publicOrigin,
    token: token !== null && TOKEN.test(token) ? token : null,
  };
}
