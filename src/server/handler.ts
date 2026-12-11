import { randomBytes } from "node:crypto";
import { enqueue, newId, type EnqueueInput } from "../pa/index.js";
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
  renderDocument,
  renderHomePage,
  renderStatusPage,
} from "./pages.js";
import {
  loadTodoPage,
  readDateChange,
  readOnceEdit,
  renderTodoDetail,
  renderTodoSection,
  valuesFromRow,
  type EditValues,
  type FieldErrors,
  type TodoDialog,
  type TodoPageData,
  type TodoRow,
} from "./todo-page.js";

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
  worker: { kick(): void; waitFor?(eventId: string, timeoutMs: number): Promise<void> };
  undo?: { isActive(id: string, nowMs: number): { text: string } | null };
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

  function homeHtml(todosHtml: string): string {
    const job = ctx.briefingJobState();
    const latest = readBriefings()[0];
    if (latest === undefined) {
      return renderHomePage({
        csrfToken: ctx.csrfToken,
        running: job.running,
        startedAt: job.startedAt,
        date: null,
        report: null,
        failed: false,
        empty: true,
        todosHtml,
      });
    }
    const report = loadReport(latest.reportId);
    return renderHomePage({
      csrfToken: ctx.csrfToken,
      running: job.running,
      startedAt: job.startedAt,
      date: latest.date,
      report,
      failed: report === null,
      empty: false,
      todosHtml,
    });
  }

  function freshNonce(): string {
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    const bytes = randomBytes(12);
    let out = "";
    for (let index = 0; index < bytes.length; index += 1) {
      out += alphabet[(bytes[index] ?? 0) % alphabet.length] ?? "a";
    }
    return out;
  }

  function safeRet(raw: string | null): string {
    if (raw === null || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /[\r\n]/.test(raw)) return "/";
    return raw;
  }

  function redirect(ret: string, undoId: string | null): AppResponse {
    const path = safeRet(ret);
    const location = undoId === null ? path : `${path}${path.includes("?") ? "&" : "?"}undo=${undoId}`;
    return { status: 303, headers: { location }, body: "" };
  }

  function toastOf(query: URLSearchParams): { text: string; undoId: string } | null {
    const undoId = query.get("undo");
    if (undoId === null || ctx.undo === undefined) return null;
    const active = ctx.undo.isActive(undoId, ctx.clock.now().getTime());
    return active === null ? null : { text: active.text, undoId };
  }

  function dialogFrom(data: TodoPageData, query: URLSearchParams): TodoDialog | null {
    const raw = query.get("dialog");
    if (raw === null) return null;
    const match = /^(edit|delete|date):(t_[a-z0-9]{12})$/.exec(raw);
    const kind = match?.[1];
    const id = match?.[2];
    if ((kind !== "edit" && kind !== "delete" && kind !== "date") || id === undefined) return null;
    const row = data.rows.get(id);
    if (row === undefined) return null;
    const values = valuesFromRow(row);
    if (kind === "date") {
      const date = query.get("d");
      const time = query.get("t");
      if (date !== null) values.date = date;
      if (time !== null) values.time = time;
    }
    return { kind, row, values, errors: {} };
  }

  function boardResponse(status: number, query: URLSearchParams, dialog: TodoDialog | null): AppResponse {
    const data = loadTodoPage(ctx.store, ctx.userId, ctx.clock.now());
    const chosen = dialog ?? dialogFrom(data, query);
    const undo = query.get("undo");
    const todosHtml = renderTodoSection(data, {
      csrf: ctx.csrfToken,
      nonce: freshNonce,
      ret: "/",
      closeHref: undo === null ? "/" : `/?undo=${encodeURIComponent(undo)}`,
      goals: data.goals,
      dialog: chosen,
      toast: toastOf(query),
    });
    return html(status, homeHtml(todosHtml));
  }

  function detailResponse(status: number, id: string, query: URLSearchParams, dialog: TodoDialog | null): AppResponse {
    const data = loadTodoPage(ctx.store, ctx.userId, ctx.clock.now());
    const row = data.rows.get(id);
    if (row === undefined) return notFound();
    const path = `/todos/${id}`;
    const undo = query.get("undo");
    const body = renderTodoDetail(row, {
      csrf: ctx.csrfToken,
      nonce: freshNonce,
      ret: path,
      closeHref: undo === null ? path : `${path}?undo=${encodeURIComponent(undo)}`,
      goals: data.goals,
      dialog: dialog ?? dialogFrom(data, query),
      toast: toastOf(query),
    });
    return html(status, renderDocument(`${row.title} · 详情`, body));
  }

  function invalidDialog(
    kind: "edit" | "date",
    row: TodoRow,
    ret: string,
    query: URLSearchParams,
    values: EditValues,
    errors: FieldErrors,
  ): AppResponse {
    const dialog: TodoDialog = { kind, row, values, errors };
    if (ret.startsWith(`/todos/${row.id}`)) return detailResponse(400, row.id, query, dialog);
    return boardResponse(400, query, dialog);
  }

  async function submit(input: Omit<EnqueueInput, "userId">, ret: string, withUndo: boolean): Promise<AppResponse> {
    const now = ctx.clock.now();
    let file = ctx.store.read("events", eventsFileSchema, { version: 1, items: [] });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const random = () => {
        const raw = Math.random() + attempt / 36;
        return raw - Math.floor(raw);
      };
      const next = enqueue(file, { ...input, userId: ctx.userId }, now, random);
      const clash = next.created && file.items.some((item) => item.id === next.event.id);
      if (!clash) {
        if (next.created) ctx.store.write("events", eventsFileSchema, next.file);
        ctx.worker.kick();
        if (ctx.worker.waitFor !== undefined) await ctx.worker.waitFor(next.event.id, 1000);
        const undoId = withUndo && (next.event.type === "todo_done" || next.event.type === "todo_delete")
          ? next.event.payload.undoId
          : null;
        return redirect(ret, undoId);
      }
      file = ctx.store.read("events", eventsFileSchema, { version: 1, items: [] });
    }
    return html(500, renderStatusPage("没有这个页面", "没有这个页面"));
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

  function dedupeKey(body: URLSearchParams): string | null {
    const value = body.get("nonce");
    return value !== null && /^[a-z0-9]{12}$/.test(value) ? `form:${value}` : null;
  }

  async function postTodo(id: string, action: string, body: URLSearchParams, query: URLSearchParams): Promise<AppResponse> {
    const data = loadTodoPage(ctx.store, ctx.userId, ctx.clock.now());
    const row = data.rows.get(id);
    if (row === undefined) return notFound();
    const ret = safeRet(body.get("ret"));
    const key = dedupeKey(body);
    if (action === "done") {
      return submit({ type: "todo_done", payload: { todoId: id, undoId: newId("u") }, dedupeKey: key }, ret, true);
    }
    if (action === "undo-done") {
      return submit({ type: "todo_undo", payload: { todoId: id }, dedupeKey: key }, ret, false);
    }
    if (action === "delete") {
      return submit({ type: "todo_delete", payload: { todoId: id, undoId: newId("u") }, dedupeKey: key }, ret, true);
    }
    if (action === "reorder") {
      const dir = body.get("dir");
      const index = data.open.findIndex((item) => item.id === id);
      if (index < 0 || (dir !== "up" && dir !== "down")) return redirect(ret, null);
      const toIndex = dir === "up" ? index - 1 : index + 1;
      if (toIndex < 0 || toIndex >= data.open.length) return redirect(ret, null);
      return submit({ type: "todo_reorder", payload: { todoId: id, toIndex }, dedupeKey: key }, ret, false);
    }
    if (action === "edit") {
      if (row.kind === "repeat") return notFound();
      const parsed = readOnceEdit(body, valuesFromRow(row));
      if (parsed.fields === null) return invalidDialog("edit", row, ret, query, parsed.values, parsed.errors);
      return submit({ type: "todo_edit", payload: { todoId: id, fields: parsed.fields }, dedupeKey: key }, ret, false);
    }
    const parsed = readDateChange(body, valuesFromRow(row));
    if (parsed.fields === null) return invalidDialog("date", row, ret, query, parsed.values, parsed.errors);
    return submit({
      type: "date_change",
      payload: { target: { kind: "todo", id }, date: parsed.fields.date, time: parsed.fields.time },
      dedupeKey: key,
    }, ret, false);
  }

  return async (req) => {
    const method = req.method.toUpperCase();
    const host = header(req.headers, "host");
    if (!allowedHost(host, ctx.port)) return forbidden();

    const splitAt = req.path.indexOf("?");
    const pathname = splitAt < 0 ? req.path : req.path.slice(0, splitAt);
    const query = new URLSearchParams(splitAt < 0 ? "" : req.path.slice(splitAt + 1));
    const route = routeOf(pathname);
    const todoPost = /^\/todos\/(t_[a-z0-9]{12})\/(done|undo-done|edit|reorder|delete|date)$/.exec(pathname);
    const todoGet = /^\/todos\/(t_[a-z0-9]{12})$/.exec(pathname);
    const undoPost = /^\/undo\/(u_[a-z0-9]{12})$/.exec(pathname);

    if (method === "POST") {
      const origin = header(req.headers, "origin");
      if (!allowedOrigin(origin, ctx.port)) return forbidden();
      const body = new URLSearchParams(req.body);
      const csrf = body.get("csrf");
      if (csrf === null || csrf !== ctx.csrfToken) return forbidden();
      if (todoPost !== null) {
        const id = todoPost[1];
        const action = todoPost[2];
        if (id === undefined || action === undefined) return notFound();
        return postTodo(id, action, body, query);
      }
      if (undoPost !== null) {
        const id = undoPost[1];
        if (id === undefined) return notFound();
        return submit({ type: "undo", payload: { undoId: id }, dedupeKey: dedupeKey(body) }, safeRet(body.get("ret")), false);
      }
      if (route.kind === "generate") return enqueueGenerate();
      if (route.kind === "unknown") return notFound();
      return methodNotAllowed(route.kind === "home" || route.kind === "list" || route.kind === "about" || route.kind === "detail" ? "GET" : "POST");
    }

    if (todoPost !== null || undoPost !== null) {
      if (method === "GET") return methodNotAllowed("POST");
      return methodNotAllowed("POST");
    }
    if (todoGet !== null) {
      if (method !== "GET") return methodNotAllowed("GET");
      const id = todoGet[1];
      if (id === undefined) return notFound();
      return detailResponse(200, id, query, null);
    }
    if (route.kind === "unknown") return notFound();
    if (method !== "GET") {
      const allow = route.kind === "generate" ? "POST" : "GET";
      return methodNotAllowed(allow);
    }
    if (route.kind === "home") return boardResponse(200, query, null);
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
