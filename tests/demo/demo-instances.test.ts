import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoHttpHandler } from "../../src/demo/http.js";
import { decodeState, STATE_CHUNK, STATE_CHUNKS } from "../../src/demo/state.js";
import { csrfFrom, DEMO_NOW, freshNonce } from "../helpers/demo-site-client.js";

// 模拟 Vercel:同一个网址后面有几个互不共享内存的实例
const GOAL = "想在下个月底前给我的 AI 助手加上记忆功能，用户最担心它记错了改不掉";
const WATCH = "Anthropic 有关于记忆的新论文就告诉我";
const SIGNUP = "12月30日前要报名 AI 开发者大会";
const HOST = "lumi-demo.example";

interface Page {
  status: number;
  body: string;
  location: string | null;
}

const servers: Server[] = [];
const closers: (() => void)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) close();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function startInstance(): Promise<number> {
  const handler = createDemoHttpHandler({ now: () => DEMO_NOW, timeZone: "Asia/Shanghai" });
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
class Visitor {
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

function main(html: string): string {
  return html.slice(html.indexOf("<main"), html.indexOf("</main>"));
}

function forge(sid: string, body: string): string {
  return createHmac("sha256", sid).update(body).digest("base64url").slice(0, 22) + body;
}

async function ports(count: number): Promise<number[]> {
  return Promise.all(Array.from({ length: count }, startInstance));
}

async function playAll(visitor: Visitor): Promise<void> {
  expect(await visitor.say(GOAL)).toContain("已记下目标");
  expect(await visitor.say(WATCH)).toContain("智能体记忆的组成");
  expect(await visitor.say(SIGNUP)).toContain("已加入待办");
  await visitor.until("已备好 · 清单");
  for (let day = 0; day < 3; day += 1) await visitor.post("/clock", { action: "plus_day", ret: "/" }, "/demo");
  expect((await visitor.get("/watches")).match(/无更新/g)?.length).toBeGreaterThanOrEqual(2);
  await visitor.post("/briefings/generate", {}, "/demo");
  const news = /href="([^"]*news=[^"]+)"/.exec(main(await visitor.get("/")))?.[1]?.replaceAll("&amp;", "&") ?? "";
  const drawer = await visitor.get(news.startsWith("?") ? `/${news}` : news);
  const ctx = /\/chat\?ctx=(news[^"&]+)/.exec(drawer)?.[1] ?? "";
  expect(ctx).not.toBe("");
  await visitor.post("/chat", { text: "这条能用到我的产品里吗？能的话记一件待办", ctx: decodeURIComponent(ctx) }, `/chat?ctx=${ctx}`);
  await visitor.confirm();
  expect(main(await visitor.get("/"))).toContain("让用户看得见、改得掉每条记忆");
  const moved = await visitor.until("data-moved");
  expect(moved).toContain("演示设定（模拟）：报名截止提前两天");
  const todo = /href="[^"]*?(t_[a-z0-9]{12})[^"]*dialog=date|\/todos\/(t_[a-z0-9]{12})/.exec(moved);
  await visitor.post(`/todos/${todo?.[1] ?? todo?.[2] ?? ""}/date`, { date: "2026-12-28", ret: "/" }, "/");
  await visitor.until('class="reminder');
  expect(await visitor.say("报名成功，大会1月20日上午 9 点开始")).toContain("已报名 AI 开发者大会");
  expect(main(await visitor.get("/"))).toContain("参加 AI 开发者大会");
}

describe("P-44 换了服务实例也接着演示", () => {
  it("AC-1: 每个请求都换实例,8 步走完,没有 403,口令和说明条不变", async () => {
    const visitor = new Visitor(await ports(3));
    const first = csrfFrom(await visitor.get("/chat"));
    const sid = visitor.jar.get("lumi_demo");
    await playAll(visitor);
    expect(visitor.jar.get("lumi_demo")).toBe(sid);
    const page = await visitor.get("/chat");
    expect(csrfFrom(page)).toBe(first);
    expect(page).toContain('data-restarted="0"');
    expect(visitor.statuses.filter((status) => status >= 400)).toEqual([]);
    // 8 步走完后两个 cookie 就放得下,离上限还远
    expect(visitor.stateText().length).toBeLessThan(STATE_CHUNK * 2);
  }, 120_000);

  it("AC-2: 实例全部回收、冷启动后接着原来的进度", async () => {
    const before = new Visitor(await ports(1));
    await before.say(GOAL);
    const after = new Visitor(await ports(1));
    for (const [key, value] of before.jar) after.jar.set(key, value);
    expect(main(await after.get("/"))).toContain("给 AI 助手加上记忆功能");
    expect(await after.say(WATCH)).toContain("智能体记忆的组成");
  }, 30_000);

  it("AC-3: 几位访客同时用几个实例,进度都在,互相看不到", async () => {
    const all = await ports(3);
    const visitors = Array.from({ length: 6 }, (_, index) => new Visitor(all, index));
    await Promise.all(
      visitors.map(async (visitor, index) => {
        await visitor.say(index % 2 === 0 ? GOAL : SIGNUP);
        await visitor.post("/clock", { action: "plus_day", ret: "/" }, "/demo");
      }),
    );
    for (const [index, visitor] of visitors.entries()) {
      const board = main(await visitor.get("/"));
      expect(board.includes("给 AI 助手加上记忆功能")).toBe(index % 2 === 0);
      expect(board.includes("报名 AI 开发者大会")).toBe(index % 2 === 1);
      expect(visitor.statuses.filter((status) => status >= 400)).toEqual([]);
    }
    expect(new Set(visitors.map((visitor) => visitor.jar.get("lumi_demo"))).size).toBe(6);
  }, 60_000);

  it("AC-4: 进度被改、被截断、换了人或内容不合法时,安全地重新开始", async () => {
    const source = new Visitor(await ports(1));
    await source.say(GOAL);
    const sid = source.jar.get("lumi_demo") ?? "";
    const good = source.stateText();
    const state = JSON.parse(brotliDecompressSync(Buffer.from(good.slice(22), "base64url")).toString("utf8")) as {
      demo: { data: Record<string, unknown> };
    };
    const packed = (value: unknown): string => forge(sid, brotliCompressSync(JSON.stringify(value)).toString("base64url"));
    const withData = (data: Record<string, unknown>): string =>
      packed({ ...state, demo: { ...state.demo, data: { ...state.demo.data, ...data } } });
    expect(decodeState(sid, packed(state))).not.toBeNull();
    const bad: Record<string, string> = {
      改一个字符: good.slice(0, 60) + (good[60] === "A" ? "B" : "A") + good.slice(61),
      截断: good.slice(0, -20),
      乱码: "%%%",
      不是压缩数据: forge(sid, "AAAA"),
      解压后太大: forge(sid, brotliCompressSync(Buffer.alloc(5_000_000, 32)).toString("base64url")),
      字段不对: withData({ goals: { version: 1, items: [{ id: "g_1" }] } }),
      时钟越界: withData({ clock: { version: 1, offsetMs: 9e15 } }),
      别人的进度: forge("b".repeat(32), good.slice(22)),
    };
    for (const [name, text] of Object.entries(bad)) {
      const visitor = new Visitor(await ports(1));
      visitor.jar.set("lumi_demo", sid);
      visitor.setState(text);
      const page = await visitor.request("GET", "/");
      expect(page.status, name).toBe(200);
      expect(page.body, name).toContain("演示已重新开始");
      expect(main(page.body), name).not.toContain("给 AI 助手加上记忆功能");
      expect(visitor.jar.get("lumi_demo"), name).not.toBe(sid);
      expect(await visitor.say(GOAL), name).toContain("已记下目标");
    }

    // 格式合法、页面却画不出来的内容也不报 500
    const messages = state.demo.data.messages as { items: { card: { data: unknown } | null }[] };
    for (const item of messages.items) if (item.card !== null) item.card.data = null;
    const odd = new Visitor(await ports(1));
    odd.jar.set("lumi_demo", sid);
    odd.setState(withData({ messages }));
    expect((await odd.request("GET", "/chat")).status).toBe(200);
  }, 60_000);

  it("AC-5: 数据已经没了再提交,回首页重新开始;别的网站发来的仍拒绝且不动 cookie", async () => {
    const visitor = new Visitor(await ports(1));
    visitor.jar.set("lumi_demo", "a".repeat(32));
    const foreign = await visitor.request("POST", "/chat", { text: "你好" }, "http://evil.example");
    expect(foreign.status).toBe(403);
    expect(visitor.jar.get("lumi_demo")).toBe("a".repeat(32));
    const lost = await visitor.request("POST", "/chat", { text: "你好", csrf: "c".repeat(32), nonce: freshNonce() });
    expect([lost.status, lost.location]).toEqual([303, "/"]);
    expect(await visitor.get("/")).toContain("演示已重新开始");
    expect(await visitor.get("/")).not.toContain("演示已重新开始");
  });

  it("AC-6: 重新开始后,每个实例都从空白接着走", async () => {
    const visitor = new Visitor(await ports(3));
    await visitor.say(GOAL);
    const old = visitor.jar.get("lumi_demo");
    const restart = await visitor.request("POST", "/demo-restart", {});
    expect([restart.status, restart.location]).toEqual([303, "/"]);
    expect(visitor.jar.get("lumi_demo")).not.toBe(old);
    for (let turn = 0; turn < 3; turn += 1) {
      const page = await visitor.get("/");
      expect(main(page)).not.toContain("给 AI 助手加上记忆功能");
      expect(page).toContain('data-restarted="0"');
    }
    expect(await visitor.say(SIGNUP)).toContain("已加入待办");
  }, 30_000);

  it("AC-7: 同站请求的口令仍要对得上", async () => {
    const visitor = new Visitor(await ports(2));
    await visitor.get("/chat");
    const bad = await visitor.request("POST", "/chat", { text: "你好", csrf: "c".repeat(32), nonce: freshNonce() });
    expect(bad.status).toBe(403);
  });

  it("AC-8: 用了很久、写了很多,进度仍放得进 cookie", async () => {
    const visitor = new Visitor(await ports(2));
    await visitor.say(GOAL);
    await visitor.say(WATCH);
    const noise = (seed: number): string =>
      Array.from({ length: 480 }, (_, index) => String.fromCodePoint(0x4e00 + ((seed * 7919 + index * index * 104729) % 20000))).join("");
    for (let index = 0; index < 14; index += 1) await visitor.post("/chat", { text: noise(index + 1) });
    for (let day = 0; day < 15; day += 1) await visitor.post("/clock", { action: "plus_day", ret: "/" }, "/demo");
    expect(main(await visitor.get("/"))).toContain("给 AI 助手加上记忆功能");
    expect(visitor.statuses.filter((status) => status >= 400)).toEqual([]);
    expect(visitor.stateText().length).toBeLessThanOrEqual(STATE_CHUNK * STATE_CHUNKS);
  }, 120_000);
});
