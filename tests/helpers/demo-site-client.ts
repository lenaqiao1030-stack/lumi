import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createDemoHttpHandler, type DemoHttpHandler } from "../../src/demo/http.js";

export const DEMO_TIME_ZONE = "Asia/Shanghai";
export const DEMO_NOW = new Date(2026, 11, 21, 16, 0, 0, 0);

export const GOAL_DEMO_LINE =
  "在找工作，想这个月拿到 AI 产品经理的 offer。偏企业代理和模型平台，上海、杭州或远程都可以";

const COOKIE_RE = /^lumi_demo=([a-f0-9]{32})/;

export function demoNow(): () => Date {
  return () => DEMO_NOW;
}

export function csrfFrom(html: string): string {
  const token = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
  if (token === undefined || token.length === 0) throw new Error("页面没有 csrf");
  return token;
}

export function freshNonce(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let index = 0; index < 12; index += 1) {
    out += alphabet[index % alphabet.length] ?? "a";
  }
  return out;
}

export function pendingCardId(html: string): string {
  const match = /\/cards\/(c_[a-z0-9]{12})\/confirm/.exec(html);
  if (match?.[1] === undefined) throw new Error("页面没有待确认卡片");
  return match[1];
}

export function lumiPublicJsBytes(): Uint8Array {
  return readFileSync(join(process.cwd(), "public/lumi.js"));
}

type FetchResult = {
  status: number;
  headers: Headers;
  body: string;
  bytes: Uint8Array | null;
};

export class DemoSiteClient {
  readonly port: number;
  private cookie: string | null = null;

  constructor(port: number) {
    this.port = port;
  }

  origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  host(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  hostHeader(): string {
    return `127.0.0.1:${this.port}`;
  }

  cookieValue(): string | null {
    return this.cookie;
  }

  /** 测试用：直接设置 lumi_demo cookie 值（不含名称） */
  setCookieValue(value: string | null): void {
    this.cookie = value;
  }

  private absorbCookie(headers: Headers): void {
    const raw = headers.getSetCookie?.() ?? [];
    const lines = raw.length > 0 ? raw : (headers.get("set-cookie")?.split(/,(?=lumi_demo=)/) ?? []);
    for (const line of lines) {
      const match = COOKIE_RE.exec(line.trim());
      if (match?.[1] !== undefined) this.cookie = match[1];
    }
  }

  async request(
    method: string,
    path: string,
    options: {
      headers?: Record<string, string>;
      body?: string | Uint8Array;
      redirect?: RequestRedirect;
    } = {},
  ): Promise<FetchResult> {
    const headers = new Headers(options.headers);
    if (this.cookie !== null) headers.set("cookie", `lumi_demo=${this.cookie}`);
    const body =
      options.body === undefined
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : Buffer.from(options.body);
    const response = await fetch(`http://127.0.0.1:${this.port}${path}`, {
      method,
      headers,
      body,
      redirect: options.redirect ?? "manual",
    });
    this.absorbCookie(response.headers);
    const type = response.headers.get("content-type") ?? "";
    if (type.includes("text/") || type.includes("application/json") || type === "") {
      const body = await response.text();
      return { status: response.status, headers: response.headers, body, bytes: null };
    }
    const buffer = await response.arrayBuffer();
    return {
      status: response.status,
      headers: response.headers,
      body: "",
      bytes: new Uint8Array(buffer),
    };
  }

  async get(path: string, headers: Record<string, string> = {}): Promise<FetchResult> {
    return this.request("GET", path, { headers });
  }

  async postForm(path: string, fields: Record<string, string>, headers: Record<string, string> = {}): Promise<FetchResult> {
    return this.request("POST", path, {
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: this.origin(),
        ...headers,
      },
      body: new URLSearchParams(fields).toString(),
    });
  }

  async postRaw(path: string, body: string | Uint8Array, headers: Record<string, string> = {}): Promise<FetchResult> {
    return this.request("POST", path, { headers: { origin: this.origin(), ...headers }, body });
  }
}

export interface DemoSiteFixture {
  handler: DemoHttpHandler;
  server: Server;
  port: number;
  client: DemoSiteClient;
}

export async function withDemoSite(
  run: (fixture: DemoSiteFixture) => Promise<void>,
  options: { now?: () => Date; timeZone?: string } = {},
): Promise<void> {
  const handler = createDemoHttpHandler({
    now: options.now ?? demoNow(),
    timeZone: options.timeZone ?? DEMO_TIME_ZONE,
  });
  const server = createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("demo server 未绑定端口");
  const port = (address as AddressInfo).port;
  const fixture: DemoSiteFixture = {
    handler,
    server,
    port,
    client: new DemoSiteClient(port),
  };
  try {
    await run(fixture);
  } finally {
    handler.close();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error !== null ? reject(error) : resolve()));
    });
  }
}

export async function postChatLine(client: DemoSiteClient, text: string): Promise<FetchResult> {
  const page = await client.get("/chat");
  const csrf = csrfFrom(page.body);
  await client.postForm("/chat", { text, csrf, nonce: freshNonce() });
  return client.get("/chat");
}

export async function confirmPendingCard(client: DemoSiteClient): Promise<FetchResult> {
  const page = await client.get("/chat");
  const csrf = csrfFrom(page.body);
  const messageId = pendingCardId(page.body);
  await client.postForm(`/cards/${messageId}/confirm`, { csrf, nonce: freshNonce() });
  return client.get("/chat");
}

export async function postClock(client: DemoSiteClient, action: "plus_day" | "next_due"): Promise<FetchResult> {
  const demo = await client.get("/demo");
  const csrf = csrfFrom(demo.body);
  await client.postForm("/clock", { action, ret: "/", csrf, nonce: freshNonce() });
  return client.get("/");
}