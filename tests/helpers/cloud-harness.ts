import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createBudget } from "../../src/cloud/budget.js";
import type { Turns } from "../../src/assistant/turns.js";
import type { RecheckOptions } from "../../src/assistant/recheck/index.js";
import type { ResearchStats } from "../../src/assistant/harness/meter.js";
import type { EvidenceStore } from "../../src/assistant/harness/evidence.js";
import type { ToolContextCompactionPolicy } from "../../src/assistant/harness/tool-context.js";
import type { CloudAccess } from "../../src/cloud/access.js";
import { createMemoryDb, type CloudDb, type UsageStatus } from "../../src/cloud/db.js";
import { createChanges, watchDb } from "../../src/cloud/facts.js";
import type { Pressure } from "../../src/cloud/pressure.js";
import { createQuotaGate } from "../../src/cloud/quota.js";
import { createDailyRound, type DailyRound } from "../../src/cloud/round.js";
import { createCloudHandler, type CloudHandler } from "../../src/cloud/http.js";
import type { SharedReports } from "../../src/cloud/reports.js";
import { openCloudSession } from "../../src/cloud/session.js";
import { createSignals } from "../../src/cloud/signals.js";
import { createDemoModel } from "../../src/demo/model.js";
import { createDemoFetch, createDemoSearch, resolveDemoHost } from "../../src/demo/web.js";
import { localDate } from "../../src/pa/clock.js";
import type { ModelClient } from "../../src/agent/index.js";
import type { SearchProvider } from "../../src/tools/index.js";
import type { ModelTask } from "../../src/model/index.js";

export const CODE = "invite-code-for-tests";
export const NOW = new Date(2026, 11, 22, 10, 0, 0);

export const NO_REPORTS: SharedReports = { latest: async () => null, today: async () => null, todayState: async () => null };

export function memoryDb(maxVisitors = 5, messagesPerVisitor = 5, now?: () => Date): CloudDb {
  return createMemoryDb([{ code: CODE, maxVisitors, messagesPerVisitor }], now);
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
  round: DailyRound;
  visitor(): CloudClient;
}

export class CloudClient {
  private readonly cookies = new Map<string, string>();

  constructor(private readonly port: number) {}

  get origin(): string {
    return `http://127.0.0.1:${String(this.port)}`;
  }

  /** 同一位访客换到另一个端口：服务重启，或者开了两个服务 */
  at(port: number): CloudClient {
    const next = new CloudClient(port);
    for (const [name, value] of this.cookies) next.cookies.set(name, value);
    return next;
  }

  async get(path: string, extra: Record<string, string> = {}): Promise<{ status: number; headers: Headers; body: string }> {
    return this.send("GET", path, undefined, undefined, extra);
  }

  async post(path: string, fields: Record<string, string> = {}, origin = this.origin): Promise<{ status: number; headers: Headers; body: string }> {
    return this.send("POST", path, new URLSearchParams(fields).toString(), origin);
  }

  async join(code = CODE): Promise<number> {
    await this.get(`/i/${code}`);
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

  private async send(method: string, path: string, body?: string, origin?: string, extra: Record<string, string> = {}): Promise<{ status: number; headers: Headers; body: string }> {
    const headers: Record<string, string> = { ...extra };
    if (this.cookies.size > 0) headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    if (origin !== undefined) headers.origin = origin;
    if (body !== undefined) headers["content-type"] = "application/x-www-form-urlencoded";
    const response = await fetch(this.origin + path, { method, headers, body, redirect: "manual" });
    for (const line of response.headers.getSetCookie()) {
      const match = /^([a-z_]+)=([a-f0-9]*)/.exec(line);
      if (match?.[1] !== undefined) {
        if ((match[2] ?? "") === "") this.cookies.delete(match[1]);
        else this.cookies.set(match[1], match[2] ?? "");
      }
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
  options: {
    db?: CloudDb;
    /** 传入才分得出到期和停用 */
    access?: CloudAccess;
    search?: SearchProvider;
    dailyTokens?: number;
    reports?: SharedReports;
    morningBriefing?: boolean;
    evidenceStore?: EvidenceStore;
    onModelTask?: (task: ModelTask) => void;
    env?: Record<string, string | undefined>;
    researchContextCompaction?: ToolContextCompactionPolicy;
    /** 代码先查、模型一次写出结论 */
    leanResearch?: boolean;
    /** 盯数字的隔几天查一次 */
    numberEveryDays?: number;
    onResearchDone?: (stats: ResearchStats) => void;
    now?: () => Date;
    maxSessions?: number;
    /** 换掉假模型，用来模拟没发出去或问得很慢 */
    model?: ModelClient;
    log?: (text: string) => void;
    /** 换掉假网页，用来模拟网页改了 */
    fetchImpl?: typeof fetch;
    recheck?: RecheckOptions;
    /** 传入才先看额度；可以改成任何剩余额度 */
    quota?: (found: UsageStatus) => UsageStatus;
    /** 主模型停着 */
    paused?: () => boolean;
    /** 收起时再等多久 */
    graceMs?: () => number;
    handover?: { waitMs: number; pollMs: number };
    /** 人多时排队 */
    turns?: Turns;
    /** 隔多久和数据库对一次；默认和线上一样 */
    recheckMs?: number;
    pressure?: Pressure;
    readAsset?: (name: string) => Uint8Array | null;
    crowded?: () => boolean;
  } = {},
): Promise<void> {
  const changes = createChanges();
  const given = options.db ?? memoryDb();
  // 测试中途换掉某个方法也要管用，所以每次调用时才去取
  const db = watchDb(new Proxy(given, {
    get: (_target, name) => {
      const found: unknown = Reflect.get(given, name);
      return typeof found === "function" ? (...args: unknown[]): unknown => Reflect.apply(Reflect.get(given, name) as (...all: unknown[]) => unknown, given, args) : found;
    },
  }), changes);
  const now = options.now ?? ((): Date => NOW);
  const today = (): string => localDate(now());
  const budget = createBudget({ db, dailyTokens: options.dailyTokens ?? 1_000_000, now, onSpend: (spend) => round.spent(spend) });
  const signals = createSignals({ db, now, log: options.log ?? (() => {}) });
  const handler = createCloudHandler({
    morningReports: options.morningBriefing ? options.reports ?? NO_REPORTS : undefined,
    db,
    signals,
    budget,
    now,
    access: options.access,
    maxSessions: options.maxSessions,
    log: options.log,
    changes,
    recheckMs: options.recheckMs,
    pressure: options.pressure,
    readAsset: options.readAsset ?? (() => new Uint8Array([1])),
    demo: async (_req: IncomingMessage, res: ServerResponse) => {
      res.end("DEMO");
    },
    openSession: (visitorId, how) => {
      const model = budget.wrapModel(visitorId, "interactive", options.model ?? createDemoModel({ today }));
      return openCloudSession({
        visitorId,
        quiet: how?.quiet,
        paused: options.paused,
        graceMs: options.graceMs,
        handover: options.handover,
        turns: options.turns,
        db,
        csrfToken: `csrf-${visitorId}`,
        env: { ...MODEL_ENV, ...options.env },
        model,
        ...(options.onModelTask === undefined
          ? {}
          : {
              modelForTask: (task: ModelTask) => {
                return {
                  async complete(request) {
                    options.onModelTask?.(task);
                    return model.complete(request);
                  },
                };
              },
            }),
        search: budget.wrapSearch(visitorId, "interactive", options.search ?? createDemoSearch()),
        evidenceStore: options.evidenceStore,
        researchContextCompaction: options.researchContextCompaction,
        leanResearch: options.leanResearch,
        numberEveryDays: options.numberEveryDays,
        onResearchDone: options.onResearchDone,
        reports: options.reports ?? NO_REPORTS,
        fetchImpl: options.fetchImpl ?? createDemoFetch(),
        recheck: options.recheck,
        ...(options.quota === undefined
          ? {}
          : { quota: createQuotaGate({ status: async () => (options.quota ?? ((found) => found))(await budget.status(visitorId, "interactive")), paused: options.paused, pollMs: 5 }) }),
        resolveHost: resolveDemoHost,
        readAsset: () => null,
        now,
      });
    },
  });
  const round = createDailyRound({ db, lookAfter: (id, work) => handler.lookAfter(id, work), count: (id) => signals.tally(id), now, log: options.log ?? (() => {}), pollMs: 5, paused: options.paused, crowded: options.crowded, numberEveryDays: options.numberEveryDays });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run({ port, handler, round, visitor: () => new CloudClient(port) });
  } finally {
    round.stop();
    await handler.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
