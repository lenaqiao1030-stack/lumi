import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect } from "vitest";
import { createDemoHttpHandler } from "../../src/demo/http.js";
import { STATE_CHUNK, STATE_CHUNKS } from "../../src/demo/state.js";
import { csrfFrom, DEMO_NOW, freshNonce } from "./demo-site-client.js";

/** 模拟 Vercel:同一个网址后面有几个互不共享内存的实例 */
const HOST = "lumi-demo.example";

interface Page {
  status: number;
  body: string;
  location: string | null;
}

const servers: Server[] = [];
const closers: (() => void)[] = [];

export async function closeInstances(): Promise<void> {
  for (const close of closers.splice(0)) close();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
}

async function startInstance(seeded: boolean): Promise<number> {
  const handler = createDemoHttpHandler({ now: () => DEMO_NOW, timeZone: "Asia/Shanghai", seeded });
  const server = createServer((req, res) => {
    // fetch 不能自己设 Host,用转发头带进来
    req.headers.host = HOST;
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  closers.push(() => handler.close());
  return (server.address() as AddressInfo).port;
}

/** 每个请求换一个实例;像浏览器一样收 cookie */
export class Visitor {
  readonly jar = new Map<string, string>();
  readonly statuses: number[] = [];
  private turn: number;
  constructor(readonly ports: number[], offset = 0) {
    this.turn = offset;
  }

  async request(method: "GET" | "POST", path: string, fields?: Record<string, string>, origin = `http://${HOST}`): Promise<Page> {
    const port = this.ports[this.turn % this.ports.length] ?? 0;
    this.turn += 1;
    const headers: Record<string, string> = {};
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([key, value]) => `${key}=${value}`).join("; ");
    if (method === "POST") Object.assign(headers, { origin, "content-type": "application/x-www-form-urlencoded" });
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, {
      method,
      headers,
      redirect: "manual",
      ...(fields === undefined ? {} : { body: new URLSearchParams(fields).toString() }),
    });
    for (const line of response.headers.getSetCookie()) {
      expect(line.split(";")[0]?.length ?? 0).toBeLessThanOrEqual(4096);
      const match = /^([^=]+)=([^;]*);.*Max-Age=(\d+)/.exec(line);
      if (match === null) continue;
      if (match[3] === "0") this.jar.delete(match[1] ?? "");
      else this.jar.set(match[1] ?? "", match[2] ?? "");
    }
    this.statuses.push(response.status);
    return { status: response.status, body: await response.text(), location: response.headers.get("location") };
  }

  async get(path: string): Promise<string> {
    return (await this.request("GET", path)).body;
  }

  /** 先打开页面拿口令,再提交:两步落在不同实例 */
  async post(path: string, fields: Record<string, string> = {}, from = "/chat"): Promise<Page> {
    const csrf = csrfFrom(await this.get(from));
    return this.request("POST", path, { ...fields, csrf, nonce: freshNonce() });
  }

  async confirm(): Promise<string> {
    const id = [...(await this.get("/chat")).matchAll(/\/cards\/(c_[a-z0-9]{12})\/confirm/g)].at(-1)?.[1];
    expect(id).toBeDefined();
    expect((await this.post(`/cards/${id ?? ""}/confirm`)).status).toBe(303);
    return main(await this.get("/chat"));
  }

  async say(text: string): Promise<string> {
    expect((await this.post("/chat", { text })).status).toBe(303);
    return this.confirm();
  }

  async until(mark: string): Promise<string> {
    for (let step = 0; step < 30; step += 1) {
      const board = main(await this.get("/"));
      if (board.includes(mark)) return board;
      await this.post("/clock", { action: "next_due", ret: "/" }, "/demo");
    }
    throw new Error(`快进后没有等到 ${mark}`);
  }

  stateText(): string {
    return Array.from({ length: STATE_CHUNKS }, (_, index) => this.jar.get(`lumi_demo_${String(index)}`) ?? "").join("");
  }

  setState(text: string): void {
    for (let index = 0; index < STATE_CHUNKS; index += 1) {
      const chunk = text.slice(index * STATE_CHUNK, (index + 1) * STATE_CHUNK);
      if (chunk === "") this.jar.delete(`lumi_demo_${String(index)}`);
      else this.jar.set(`lumi_demo_${String(index)}`, chunk);
    }
  }
}

export function main(html: string): string {
  return html.slice(html.indexOf("<main"), html.indexOf("</main>"));
}

/** seeded: 开场就有内容的新剧情;旧剧情的测试从空白开始 */
export async function ports(count: number, seeded = false): Promise<number[]> {
  return Promise.all(Array.from({ length: count }, () => startInstance(seeded)));
}
