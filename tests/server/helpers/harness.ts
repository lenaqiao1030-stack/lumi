import { createClock, localDate } from "../../../src/pa/index.js";
import { type Report, briefingsFileSchema, clockFileSchema, eventsFileSchema, type Briefing } from "../../../src/schemas/index.js";
import { createMemoryStore, type Store } from "../../../src/store/index.js";
import { createHandler, type AppRequest, type UndoState } from "../../../src/server/handler.js";
import { DEFAULT_RULES, type Rules } from "../../../src/server/rules.js";
import { createWorker, type WorkerContext } from "../../../src/pa/worker.js";

export const DEFAULT_PORT = 4173;
export const FIXED_CSRF = "0123456789abcdef0123456789abcdef";
export const DEFAULT_USER = "me";

const BASE_NOW = new Date(2026, 11, 3, 8, 0, 0, 0);

export function hostHeader(port: number = DEFAULT_PORT): string {
  return `127.0.0.1:${port}`;
}

export function originHeader(port: number = DEFAULT_PORT): string {
  return `http://127.0.0.1:${port}`;
}

export function emptyBriefings() {
  return briefingsFileSchema.parse({ version: 1, items: [] });
}

export function emptyEvents() {
  return eventsFileSchema.parse({ version: 1, items: [] });
}

export interface HarnessOptions {
  port?: number;
  csrfToken?: string;
  userId?: string;
  offsetMs?: number;
  realNow?: () => Date;
  reports?: ReadonlyMap<string, Report>;
  briefingJob?: {
    running: boolean;
    startedAt: string | null;
  };
  worker?: ReturnType<typeof createWorker>;
  rules?: Rules;
  undoState?: UndoState;
}

export interface TestHarness {
  store: Store;
  clock: ReturnType<typeof createClock>;
  port: number;
  csrfToken: string;
  userId: string;
  handler: (req: AppRequest) => Promise<{ status: number; headers: Record<string, string>; body: string }>;
  worker: ReturnType<typeof createWorker>;
  date: string;
}

function defaultReport(date: string): Report {
  return {
    id: `${date}-ai`,
    version: 2,
    date,
    domain: "ai",
    status: "complete",
    summary: "晨会新闻摘要。",
    cards: [
      {
        id: "c1",
        tier: "lead",
        title: "标题无脚本",
        body: "正文。",
        attribution: "confirmed",
        confidence: "multi_source",
      },
    ],
    sources: [{ id: "s1", url: "https://example.com/a", title: "来源标题" }],
    meta: {
      userId: DEFAULT_USER,
      personalized: false,
      degradations: [],
      stats: {
        searches: 1,
        fetches: 1,
        candidates: 1,
        inputTokens: 1,
        outputTokens: 1,
        durationMs: 1,
      },
    },
  };
}

export function briefingRecord(input: {
  id: string;
  createdAt: string;
  date: string;
  reportId: string | null;
}): Briefing {
  return {
    id: input.id,
    userId: DEFAULT_USER,
    date: input.date,
    reportId: input.reportId,
    digestNoticeIds: [],
    askNoticeIds: [],
    createdAt: input.createdAt,
  };
}

export function createHarness(options: HarnessOptions = {}): TestHarness {
  const port = options.port ?? DEFAULT_PORT;
  const csrfToken = options.csrfToken ?? FIXED_CSRF;
  const userId = options.userId ?? DEFAULT_USER;
  const offsetMs = options.offsetMs ?? 0;
  const realNow = options.realNow ?? (() => BASE_NOW);
  const store = createMemoryStore();
  if (offsetMs !== 0) {
    store.write("clock", clockFileSchema, { version: 1, offsetMs });
  }
  const clock = createClock(realNow, offsetMs);
  const date = localDate(clock.now());
  const reports = options.reports ?? new Map([[`${date}-ai`, defaultReport(date)]]);

  const worker =
    options.worker ??
    createWorker({
      store,
      clock,
      userId,
      random: () => 0,
      runBriefingJob: async () => ({ reportId: null }),
    } satisfies WorkerContext);

  const handler = createHandler({
    store,
    clock,
    userId,
    port,
    csrfToken,
    worker,
    rules: options.rules ?? DEFAULT_RULES,
    undoState: options.undoState,
    readReport: (reportId: string) => {
      if (!/^\d{4}-\d{2}-\d{2}-ai$/.test(reportId)) return null;
      return reports.get(reportId) ?? null;
    },
    briefingJobState: () => options.briefingJob ?? worker.briefingJobState(),
  });

  return { store, clock, port, csrfToken, userId, handler, worker, date };
}

export function appRequest(input: {
  method: string;
  path: string;
  headers?: Record<string, string | undefined>;
  body?: string;
}): AppRequest {
  return {
    method: input.method,
    path: input.path,
    headers: input.headers ?? {},
    body: input.body ?? "",
  };
}

export function getRequest(
  path: string,
  headers: Record<string, string | undefined>,
  port: number = DEFAULT_PORT,
): AppRequest {
  return appRequest({
    method: "GET",
    path,
    headers: { host: hostHeader(port), ...headers },
  });
}

export function postForm(
  path: string,
  fields: Record<string, string>,
  headers: Record<string, string | undefined>,
  port: number = DEFAULT_PORT,
): AppRequest {
  return appRequest({
    method: "POST",
    path,
    headers: {
      host: hostHeader(port),
      origin: originHeader(port),
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: new URLSearchParams(fields).toString(),
  });
}

export function tagEventAttributes(html: string): string[] {
  const tags = html.match(/<[^>]*>/g) ?? [];
  return tags.filter((tag) => /\son[a-z0-9:-]*\s*=/i.test(tag));
}