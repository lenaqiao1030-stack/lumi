import "./compat.js";
import { createStaticSite, type StaticSite } from "./site.js";
import { createTabStore, type TabStore } from "./tab-store.js";

/**
 * 静态演示页的入口:地址栏只留 `?p=`,页面里仍是产品自己的路径。
 * 要跳转、提交、取声音的那一刻才换成子目录里的文件或浏览器里的处理函数。
 */

declare const LUMI_FILES: Record<string, string>;

const FILES: Record<string, string> = typeof LUMI_FILES === "undefined" ? {} : LUMI_FILES;

interface Here {
  path: string;
  pathname: string;
  search: string;
}

let here: Here = split("/");
let store: TabStore;
let site: StaticSite;
let nativeFetch: typeof fetch;
let going = false;

function split(path: string): Here {
  const cut = path.indexOf("?");
  return cut === -1
    ? { path, pathname: path, search: "" }
    : { path, pathname: path.slice(0, cut), search: path.slice(cut) };
}

function pageSearch(path: string): string {
  return `?p=${encodeURIComponent(path)}`;
}

function pageHref(path: string): string {
  return `${location.pathname}${pageSearch(path)}`;
}

function readPage(): { path: string; resume: boolean } {
  const raw = new URLSearchParams(location.search).get("p");
  if (raw === null || raw === "") return { path: "/", resume: false };
  return { path: raw.startsWith("/") ? raw : `/${raw}`, resume: true };
}

function assetOf(pathname: string): string | null {
  return FILES[pathname] ?? null;
}

function toProduct(url: string): string | null {
  try {
    const parsed = new URL(url, `${location.origin}${here.path}`);
    if (parsed.origin !== location.origin) return null;
    if (parsed.pathname === location.pathname || parsed.pathname.endsWith("/index.html")) {
      const inner = parsed.searchParams.get("p");
      return inner === null || inner === "" ? "/" : inner;
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

function localUrl(file: string): string {
  return new URL(file, location.href).href;
}

function onSubmitEvent(event: Event): void {
  void onSubmit(event);
}

function onHide(): void {
  site.flush();
}

/** document.write 会换掉文档,窗口上的接管要在写完后再装一次 */
function arm(): void {
  installLocation();
  installHistory();
  installFrame();
  if (window.fetch !== handleFetch) window.fetch = handleFetch as typeof fetch;
  window.removeEventListener("click", onClick);
  window.removeEventListener("submit", onSubmitEvent);
  window.removeEventListener("pagehide", onHide);
  window.addEventListener("click", onClick);
  window.addEventListener("submit", onSubmitEvent);
  window.addEventListener("pagehide", onHide);
}

function paint(html: string): void {
  let page = html;
  for (const [from, to] of Object.entries(FILES)) {
    page = page.replaceAll(`src="${from}"`, `src="${to}"`).replaceAll(`src='${from}'`, `src='${to}'`);
  }
  document.open();
  document.write(page);
  document.close();
  arm();
}

function reply(status: number, headers: Record<string, string>, body: string, url: string): Response {
  const res = new Response(body, { status, headers });
  Object.defineProperty(res, "url", { value: url });
  return res;
}

function opaque(): Response {
  const res = new Response(null, { status: 302 });
  Object.defineProperty(res, "type", { value: "opaqueredirect" });
  Object.defineProperty(res, "status", { value: 0 });
  return res;
}

async function ask(method: string, path: string, body: string): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  return site.request({ method, path, body, panel: window.top !== window });
}

async function follow(method: string, path: string, body: string, redirect: RequestRedirect): Promise<Response> {
  const first = await ask(method, path, body);
  const next = first.headers.location;
  if (first.status >= 300 && first.status < 400 && next !== undefined) {
    if (redirect === "manual") return opaque();
    if (redirect === "error") return reply(first.status, first.headers, first.body, `${location.origin}${path}`);
    return follow("GET", next, "", "follow");
  }
  return reply(first.status, first.headers, first.body, `${location.origin}${path}`);
}

async function handleFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const product = toProduct(req.url);
  if (product === null) return new Response("", { status: 404 });
  const pathname = split(product).pathname;
  const file = assetOf(pathname);
  if (file !== null) return nativeFetch(localUrl(file));
  const method = (init?.method ?? req.method).toUpperCase();
  const body = method === "GET" || method === "HEAD" ? "" : await req.text();
  return follow(method, product, body, init?.redirect ?? req.redirect);
}

async function render(path: string): Promise<string> {
  const posted = store.posted(path);
  if (posted !== null) return posted;
  const page = await ask("GET", path, "");
  if (page.status >= 300 && page.status < 400 && page.headers.location !== undefined) return render(page.headers.location);
  return page.body;
}

async function go(path: string, replace: boolean): Promise<void> {
  if (going) return;
  going = true;
  try {
    const html = await render(path);
    store.keepNext(pageSearch(path), html);
    if (replace) location.replace(pageHref(path));
    else location.assign(pageHref(path));
  } finally {
    going = false;
  }
}

function installLocation(): void {
  const api = {
    get pathname() { return here.pathname; },
    get search() { return here.search; },
    get href() { return `${location.origin}${here.path}`; },
    set href(value: string) {
      const path = toProduct(value);
      if (path !== null) void go(path, false);
    },
    reload() { location.reload(); },
    replace(value: string) {
      const path = toProduct(value);
      if (path !== null) void go(path, true);
    },
  };
  Object.defineProperty(globalThis, "lumiLocation", { value: api, configurable: true });
}

function installHistory(): void {
  if ((history.replaceState as { lumi?: boolean }).lumi === true) return;
  const replace = history.replaceState.bind(history);
  history.replaceState = (data: unknown, unused: string, url?: string | URL | null): void => {
    if (url === undefined || url === null) {
      replace(data, unused);
      return;
    }
    const path = toProduct(String(url));
    if (path === null) {
      replace(data, unused, url);
      return;
    }
    here = split(path);
    replace(data, unused, pageHref(path));
  };
  (history.replaceState as { lumi?: boolean }).lumi = true;
}

function installFrame(): void {
  const proto = HTMLIFrameElement.prototype;
  if ((proto.setAttribute as { lumi?: boolean }).lumi === true) return;
  const attr = proto.setAttribute;
  proto.setAttribute = function (name: string, value: string): void {
    if (name === "src") {
      const path = toProduct(value);
      attr.call(this, name, path === null ? value : pageHref(path));
      return;
    }
    attr.call(this, name, value);
  };
  const desc = Object.getOwnPropertyDescriptor(proto, "src");
  if (desc?.set !== undefined && desc.get !== undefined) {
    Object.defineProperty(proto, "src", {
      configurable: true,
      get: desc.get,
      set(value: string) {
        const path = toProduct(String(value));
        desc.set?.call(this, path === null ? value : pageHref(path));
      },
    });
  }
  (proto.setAttribute as { lumi?: boolean }).lumi = true;
}

function onClick(event: Event): void {
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (link === null || event.defaultPrevented) return;
  const href = link.getAttribute("href") ?? "";
  if (href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("javascript:")) return;
  const path = toProduct(href);
  if (path === null) return;
  event.preventDefault();
  const mouse = event as MouseEvent;
  if (mouse.metaKey || mouse.ctrlKey || mouse.shiftKey || link.getAttribute("target") === "_blank") {
    window.open(pageHref(path), "_blank");
    return;
  }
  if (link.getAttribute("target") === "_top" && window.top !== null && window.top !== window) {
    window.top.location.assign(pageHref(path));
    return;
  }
  void go(path, false);
}

async function onSubmit(event: Event): Promise<void> {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
  const action = form.getAttribute("action") || here.path;
  const path = toProduct(action);
  if (path === null) return;
  event.preventDefault();
  const method = (form.getAttribute("method") || "GET").toUpperCase();
  const fields = new URLSearchParams();
  for (const [name, value] of new FormData(form)) fields.append(name, String(value));
  if (method === "GET") {
    const join = path.includes("?") ? "&" : "?";
    await go(`${path}${fields.toString() === "" ? "" : `${join}${fields.toString()}`}`, false);
    return;
  }
  const page = await ask("POST", path, fields.toString());
  if (page.status >= 300 && page.status < 400 && page.headers.location !== undefined) {
    await go(page.headers.location, false);
    return;
  }
  store.keepPosted(path, page.body);
  await go(path, false);
}

function showFail(): void {
  const node = document.getElementById("boot-fail");
  if (node !== null) node.hidden = false;
}

export async function startDemo(): Promise<void> {
  nativeFetch = window.fetch.bind(window);
  const { path, resume } = readPage();
  here = split(path);
  store = createTabStore(window, resume);
  if (!resume) {
    store.clear();
    try { sessionStorage.removeItem("lumi-guide"); } catch { /* 存不了就只靠进度存储 */ }
  }
  site = createStaticSite({ store });
  arm();
  if (!resume) history.replaceState(null, "", pageHref("/"));
  const cached = store.takeNext(location.search);
  if (cached !== null) paint(cached);
  else paint(await render(path));
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  void startDemo().catch(() => showFail());
}
