import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createBudget } from "../../src/cloud/budget.js";
import { createMemoryDb, type CloudDb } from "../../src/cloud/db.js";
import { createCloudHandler, type CloudHandler } from "../../src/cloud/http.js";
import type { SharedReports } from "../../src/cloud/reports.js";
import { openCloudSession } from "../../src/cloud/session.js";
import { createDemoModel } from "../../src/demo/model.js";
import { createDemoFetch, createDemoSearch, resolveDemoHost } from "../../src/demo/web.js";
import { localDate } from "../../src/pa/clock.js";

export const CODE = "invite-code-for-tests";
export const NOW = new Date(2026, 11, 22, 10, 0, 0);

export const NO_REPORTS: SharedReports = { latest: async () => null, today: async () => null, todayState: async () => null };

export function memoryDb(maxVisitors = 5, messagesPerVisitor = 5): CloudDb {
  return createMemoryDb([{ code: CODE, maxVisitors, messagesPerVisitor }]);
}

export const MODEL_ENV = {
  LUMI_LLM_API_KEY: "test-key",
  LUMI_LLM_MODEL: "test-model",
  LUMI_LLM_BASE_URL: "https://model.example/v1",
  LUMI_SEARCH_API_KEY: "test-key",
  LUMI_SEARCH_BASE_URL: "https://search.example/v1",
};

export interface CloudFixture {
  port: number;
  handler: CloudHandler;
  visitor(): CloudClient;
}

export class CloudClient {
  private cookie: string | null = null;

  constructor(private readonly port: number) {}

  get origin(): string {
    return `http://127.0.0.1:${String(this.port)}`;
  }

  async get(path: string): Promise<{ status: number; headers: Headers; body: string }> {
    return this.send("GET", path);
  }

  async post(path: string, fields: Record<string, string> = {}, origin = this.origin): Promise<{ status: number; headers: Headers; body: string }> {
    return this.send("POST", path, new URLSearchParams(fields).toString(), origin);
  }

  async join(code = CODE): Promise<number> {
    return (await this.post(`/i/${code}`)).status;
  }

  async say(text: string): Promise<{ status: number; headers: Headers; body: string }> {
    const page = await this.get("/chat");
    return this.post("/chat", { ...formOf(page.body, "/chat"), text });
  }

  /** 等后台的活做完：页面不再显示正在想或正在查 */
  async waitChat(done: RegExp): Promise<string> {
    for (let count = 0; count < 100; count += 1) {
      const page = await this.get("/chat");
      if (done.test(page.body)) return page.body;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    throw new Error(`对话页一直没有出现 ${String(done)}`);
  }

  private async send(method: string, path: string, body?: string, origin?: string): Promise<{ status: number; headers: Headers; body: string }> {
    const headers: Record<string, string> = {};
    if (this.cookie !== null) headers.cookie = this.cookie;
    if (origin !== undefined) headers.origin = origin;
    if (body !== undefined) headers["content-type"] = "application/x-www-form-urlencoded";
    const response = await fetch(this.origin + path, { method, headers, body, redirect: "manual" });
    for (const line of response.headers.getSetCookie()) {
      const match = /^lumi_visitor=([a-f0-9]*)/.exec(line);
      if (match !== null) this.cookie = match[1] === "" ? null : `lumi_visitor=${match[1] ?? ""}`;
    }
    return { status: response.status, headers: response.headers, body: await response.text() };
  }
}

export function formOf(html: string, action: string): Record<string, string> {
  const start = html.indexOf(`action="${action}"`);
  const form = html.slice(start, html.indexOf("</form>", start));
  const value = (name: string): string => new RegExp(`name="${name}" value="([^"]*)"`).exec(form)?.[1] ?? "";
  return { csrf: value("csrf"), nonce: value("nonce") };
}

export function pendingCard(html: string): string {
  const match = /action="(\/cards\/c_[a-z0-9]{12}\/confirm)"/.exec(html);
  if (match?.[1] === undefined) throw new Error("页面没有待确认卡片");
  return match[1];
}

export async function withCloud(
  run: (fixture: CloudFixture) => Promise<void>,
  options: { db?: CloudDb; dailyTokens?: number; reports?: SharedReports } = {},
): Promise<void> {
  const db = options.db ?? memoryDb();
  const now = (): Date => NOW;
  const today = (): string => localDate(NOW);
  const budget = createBudget({ db, dailyTokens: options.dailyTokens ?? 1_000_000, now });
  const handler = createCloudHandler({
    db,
    budget,
    now,
    readAsset: () => new Uint8Array([1]),
    demo: async (_req: IncomingMessage, res: ServerResponse) => {
      res.end("DEMO");
    },
    openSession: (visitorId: string) =>
      openCloudSession({
        visitorId,
        db,
        env: MODEL_ENV,
        model: budget.wrapModel(createDemoModel({ today })),
        search: budget.wrapSearch(createDemoSearch()),
        reports: options.reports ?? NO_REPORTS,
        fetchImpl: createDemoFetch(),
        resolveHost: resolveDemoHost,
        readAsset: () => null,
        now,
      }),
  });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run({ port, handler, visitor: () => new CloudClient(port) });
  } finally {
    await handler.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
