import { enqueue } from "../pa/index.js";
import {
  briefingsFileSchema,
  eventsFileSchema,
  type Briefing,
  type Report,
} from "../schemas/index.js";
import type { Store } from "../store/index.js";
import {
  renderAboutPage,
  renderBriefingDetail,
  renderBriefingList,
  renderHomePage,
  renderStatusPage,
} from "./pages.js";

export interface AppRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body: string;
}

export interface AppResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface HandlerContext {
  store: Store;
  clock: { now(): Date };
  userId: string;
  port: number;
  csrfToken: string;
  worker: { kick(): void };
  readReport: (reportId: string) => Report | null;
  briefingJobState: () => { running: boolean; startedAt: string | null };
}

const BRIEFING_ID = /^b_\d{4}-\d{2}-\d{2}_[a-z0-9]{4}$/;
const REPORT_ID = /^\d{4}-\d{2}-\d{2}-ai$/;

function header(headers: Record<string, string | undefined>, name: string): string | undefined {
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function html(status: number, body: string, extra: Record<string, string> = {}): AppResponse {
  return {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...extra },
    body,
  };
}

function allowedHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function allowedOrigin(origin: string | undefined, port: number): boolean {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

type Route =
  | { kind: "home" }
  | { kind: "list" }
  | { kind: "about" }
  | { kind: "generate" }
  | { kind: "detail"; id: string }
  | { kind: "unknown" };

function routeOf(path: string): Route {
  if (path === "/") return { kind: "home" };
  if (path === "/briefings") return { kind: "list" };
  if (path === "/about") return { kind: "about" };
  if (path === "/briefings/generate") return { kind: "generate" };
  if (path.startsWith("/briefings/")) {
    const id = path.slice("/briefings/".length);
    if (id.length > 0 && !id.includes("/")) return { kind: "detail", id };
  }
  return { kind: "unknown" };
}

function ownBriefings(items: readonly Briefing[], userId: string): Briefing[] {
  return items.filter((item) => item.userId === userId);
}

function byNewest(items: readonly Briefing[]): Briefing[] {
  return [...items].sort((left, right) => {
    if (left.createdAt < right.createdAt) return 1;
    if (left.createdAt > right.createdAt) return -1;
    return 0;
  });
}

export function createHandler(ctx: HandlerContext): (req: AppRequest) => Promise<AppResponse> {
  function readBriefings(): Briefing[] {
    const file = ctx.store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    return byNewest(ownBriefings(file.items, ctx.userId));
  }

  function loadReport(reportId: string | null): Report | null {
    if (reportId === null || !REPORT_ID.test(reportId)) return null;
    return ctx.readReport(reportId);
  }

  function forbidden(): AppResponse {
    return html(403, renderStatusPage("请求被拒绝", "请求被拒绝"));
  }

  function notFound(): AppResponse {
    return html(404, renderStatusPage("没有这个页面", "没有这个页面"));
  }

  function methodNotAllowed(allow: string): AppResponse {
    return html(405, renderStatusPage("方法不被允许", "方法不被允许"), { allow });
  }

  function home(): AppResponse {
    const job = ctx.briefingJobState();
    const latest = readBriefings()[0];
    if (latest === undefined) {
      return html(
        200,
        renderHomePage({
          csrfToken: ctx.csrfToken,
          running: job.running,
          startedAt: job.startedAt,
          date: null,
          report: null,
          failed: false,
          empty: true,
        }),
      );
    }
    const report = loadReport(latest.reportId);
    return html(
      200,
      renderHomePage({
        csrfToken: ctx.csrfToken,
        running: job.running,
        startedAt: job.startedAt,
        date: latest.date,
        report,
        failed: report === null,
        empty: false,
      }),
    );
  }

  function detail(id: string): AppResponse {
    if (!BRIEFING_ID.test(id)) return notFound();
    const found = readBriefings().find((item) => item.id === id);
    if (found === undefined) return notFound();
    const report = loadReport(found.reportId);
    return html(
      200,
      renderBriefingDetail({
        date: found.date,
        report,
        failed: report === null,
      }),
    );
  }

  function enqueueGenerate(): AppResponse {
    const file = ctx.store.read("events", eventsFileSchema, { version: 1, items: [] });
    const next = enqueue(
      file,
      { userId: ctx.userId, type: "generate_briefing", payload: {} },
      ctx.clock.now(),
    );
    if (next.created) ctx.store.write("events", eventsFileSchema, next.file);
    ctx.worker.kick();
    return { status: 303, headers: { location: "/" }, body: "" };
  }

  return async (req) => {
    const method = req.method.toUpperCase();
    const host = header(req.headers, "host");
    if (!allowedHost(host, ctx.port)) return forbidden();

    const route = routeOf(req.path);
    if (method === "POST") {
      const origin = header(req.headers, "origin");
      if (!allowedOrigin(origin, ctx.port)) return forbidden();
      const csrf = new URLSearchParams(req.body).get("csrf");
      if (csrf === null || csrf !== ctx.csrfToken) return forbidden();
      if (route.kind === "generate") return enqueueGenerate();
      if (route.kind === "unknown") return notFound();
      return methodNotAllowed(route.kind === "home" || route.kind === "list" || route.kind === "about" || route.kind === "detail" ? "GET" : "POST");
    }

    if (route.kind === "unknown") return notFound();
    if (method !== "GET") {
      const allow = route.kind === "generate" ? "POST" : "GET";
      return methodNotAllowed(allow);
    }
    if (route.kind === "home") return home();
    if (route.kind === "list") {
      const items = readBriefings().map((item) => ({
        id: item.id,
        date: item.date,
        createdAt: item.createdAt,
      }));
      return html(200, renderBriefingList(items));
    }
    if (route.kind === "about") return html(200, renderAboutPage());
    if (route.kind === "detail") return detail(route.id);
    return methodNotAllowed("POST");
  };
}
