import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import type { AppRequest, AppResponse } from "../../src/server/handler.js";
import { hostHeader, originHeader } from "../server/helpers/harness.js";

/** 一个够 public/lumi.js 面板部分用的小 DOM:CI 的测试环境没有浏览器 */
type Child = El | string;
const dataName = (name: string): string => "data-" + name.replace(/[A-Z]/g, (one) => "-" + one.toLowerCase());
/** 事件从点的地方一层层往上冒 */
export interface PageEvent {
  type: string; target: El; key: string; defaultPrevented: boolean; stopped: boolean;
  metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; submitter: null;
  preventDefault(): void; stopPropagation(): void;
}
const VOID = new Set(["meta", "input", "link", "br", "img", "hr", "source"]);
const decode = (text: string): string =>
  text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
const encode = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

export class El {
  parent: El | null = null;
  nodes: Child[] = [];
  value: string;
  hidden = false;
  open = false;
  style: Record<string, string> = {};
  offsetWidth = 320;
  offsetHeight = 500;
  private readonly heard: { kind: string; run: (event: PageEvent) => void }[] = [];
  /** data-xxx 属性的读写,和浏览器一样 */
  readonly dataset = new Proxy<Record<string, string>>({}, {
    get: (_, name) => this.attrs.get(dataName(String(name))),
    set: (_, name, value) => {
      this.attrs.set(dataName(String(name)), String(value));
      return true;
    },
  });
  onFocus: (el: El) => void = () => {};
  onSubmit: (form: El) => void = () => {};
  constructor(readonly tag: string, readonly attrs: Map<string, string>) {
    this.value = attrs.get("value") ?? "";
  }
  get tagName(): string { return this.tag.toUpperCase(); }
  get children(): El[] { return this.nodes.filter((node): node is El => node instanceof El); }
  get firstElementChild(): El | null { return this.children[0] ?? null; }
  get nextElementSibling(): El | null {
    const all = this.parent?.children ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  get isConnected(): boolean { return this.tag === "#document" || (this.parent?.isConnected ?? false); }
  set textContent(text: string) { this.nodes = [text]; }
  set innerHTML(html: string) {
    this.nodes = [];
    for (const child of parseHtml(html).children) this.append(child);
  }
  set className(name: string) { this.attrs.set("class", name); }
  set tabIndex(index: number) { this.attrs.set("tabindex", String(index)); }
  get parentElement(): El | null { return this.parent; }
  get classList() {
    const names = (): string[] => (this.attrs.get("class") ?? "").split(" ").filter(Boolean);
    return {
      add: (name: string): void => { this.className = [...new Set([...names(), name])].join(" "); },
      remove: (name: string): void => { this.className = names().filter((one) => one !== name).join(" "); },
    };
  }
  get elements(): Record<string, El> {
    return Object.fromEntries(this.querySelectorAll("input,textarea").map((el) => [el.getAttribute("name") ?? "", el]));
  }
  get textContent(): string { return this.nodes.map((node) => (typeof node === "string" ? node : node.textContent)).join(""); }
  get outerHTML(): string {
    const attrs = [...this.attrs].map(([name, value]) => ` ${name}="${encode(value)}"`).join("");
    const inner = this.nodes.map((node) => (typeof node === "string" ? encode(node) : node.outerHTML)).join("");
    return VOID.has(this.tag) ? `<${this.tag}${attrs}>` : `<${this.tag}${attrs}>${inner}</${this.tag}>`;
  }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  get disabled(): boolean { return this.attrs.has("disabled"); }
  set disabled(on: boolean) { if (on) this.attrs.set("disabled", ""); else this.attrs.delete("disabled"); }
  contains(node: El | null): boolean {
    for (let at = node; at !== null; at = at.parent) if (at === this) return true;
    return false;
  }
  remove(): void {
    if (this.parent === null) return;
    this.parent.nodes = this.parent.nodes.filter((node) => node !== this);
    this.parent = null;
  }
  insertBefore(node: El, before: El | null): void {
    node.remove();
    node.parent = this;
    this.nodes.splice(before === null ? this.nodes.length : this.nodes.indexOf(before), 0, node);
  }
  append(...added: El[]): void { for (const node of added) this.insertBefore(node, null); }
  replaceChildren(...added: El[]): void {
    this.nodes = [];
    this.append(...added);
  }
  closest(selector: string): El | null { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  getBoundingClientRect() { return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }; }
  addEventListener(kind: string, run: (event: PageEvent) => void): void { this.heard.push({ kind, run }); }
  /** 返回没被拦下就是 true */
  fire(type: string, key = ""): boolean {
    const event: PageEvent = {
      type, target: this, key, defaultPrevented: false, stopped: false, metaKey: false, ctrlKey: false, shiftKey: false, submitter: null,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
    };
    for (const at of this.line) for (const { kind, run } of event.stopped ? [] : at.heard) if (kind === type) run(event);
    return !event.defaultPrevented;
  }
  prepend(node: El): void { this.insertBefore(node, this.firstElementChild); }
  replaceWith(node: El): void {
    this.parent?.insertBefore(node, this);
    this.remove();
  }
  copy(): El {
    const made = new El(this.tag, new Map(this.attrs));
    made.onFocus = this.onFocus;
    made.onSubmit = this.onSubmit;
    for (const node of this.nodes) {
      if (typeof node === "string") made.nodes.push(node);
      else made.append(node.copy());
    }
    return made;
  }
  private simple(part: string): boolean {
    const tag = /^[a-z0-9]+/.exec(part)?.[0];
    if (tag !== undefined && tag !== this.tag) return false;
    for (const [, id] of part.matchAll(/#([\w-]+)/g)) if (this.attrs.get("id") !== id) return false;
    for (const [, name] of part.matchAll(/\.([\w-]+)/g)) if (!(this.attrs.get("class") ?? "").split(" ").includes(name ?? "")) return false;
    for (const [, name, test, value] of part.matchAll(/\[([\w-]+)(\^?="?([^"\]]*)"?)?\]/g)) {
      const own = this.attrs.get(name ?? "");
      if (own === undefined || (value !== undefined && (test?.startsWith("^") === true ? !own.startsWith(value) : own !== value))) return false;
    }
    return true;
  }
  matches(selector: string): boolean {
    return selector.split(",").some((one) => {
      const parts = one.trim().split(/\s*>\s*/);
      const last = parts.pop() ?? "";
      const near = last.split(/\s+/);
      const own = near.pop() ?? "";
      if (!this.simple(own)) return false;
      if (near.length > 0) return this.parent?.closest([...parts, near.join(" ")].join(" > ")) != null;
      return parts.length === 0 || (this.parent?.matches(parts.join(" > ")) ?? false);
    });
  }
  querySelectorAll(selector: string): El[] {
    return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector: string): El | null { return this.querySelectorAll(selector)[0] ?? null; }
  /** 自己和一层层的上级 */
  private get line(): El[] { return [this, ...(this.parent?.line ?? [])]; }
  focus(): void { for (const at of this.line) at.onFocus(this); }
  requestSubmit(): void { this.onSubmit(this); }
}

export function parseHtml(html: string): El {
  const top = new El("#document", new Map());
  let at = top;
  const rest = html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<!DOCTYPE[^>]*>/i, "");
  for (const [, close, open, raw = "", text] of rest.matchAll(/<\/([a-z0-9]+)>|<([a-z0-9]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)) {
    if (close !== undefined) {
      while (at.tag !== close && at.parent !== null) at = at.parent;
      at = at.parent ?? top;
    } else if (open !== undefined) {
      const attrs = new Map([...raw.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(([, name = "", value = ""]) => [name, decode(value)] as const));
      const made = new El(open, attrs);
      at.append(made);
      if (!VOID.has(open)) at = made;
    } else if (text !== undefined) at.nodes.push(decode(text));
  }
  return top;
}

export interface Sent { method: string; path: string; body: string }
type Handler = (req: AppRequest) => Promise<AppResponse>;

/** 在面板里打开 /chat,跑真正的 public/lumi.js;请求交给真正的服务端处理 */
export async function openPanel(handler: Handler, port: number, saved = new Map<string, string>(), keyboard = false) {
  const sent: Sent[] = [];
  const native: Sent[] = [];
  const went: string[] = [];
  const timers = new Map<number, { run: () => void; ms: number }>();
  let ids = 0;
  let busy = 0;
  let broken: (req: Sent) => "before" | "after" | null = () => null;
  const heard = new Map<string, ((event: Record<string, unknown>) => void)[]>();
  const told: string[] = [];
  /** 页面量好的毫秒数，单独收着 */
  const beacons: string[] = [];
  const moved: number[] = [];
  let hit: ((event: { target: El; submitter: El | null; preventDefault(): void }) => void) | null = null;

  const ask = (req: Sent, dest: string, extra: Record<string, string> = {}): Promise<AppResponse> => handler({
    method: req.method,
    path: req.path,
    headers: {
      host: hostHeader(port),
      "sec-fetch-dest": dest,
      ...extra,
      ...(req.method === "POST" ? { origin: originHeader(port), "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: req.body,
  });
  const first = await ask({ method: "GET", path: "/chat", body: "" }, "iframe");
  const doc = parseHtml(first.body);
  const body = doc.querySelector("body") ?? doc;
  let active = body;
  const wire = (el: El): void => {
    el.onFocus = (node) => { active = node; };
    el.onSubmit = (form) => { void press(form); };
    el.children.forEach(wire);
  };
  wire(doc);

  const fields = (form: El): URLSearchParams =>
    new URLSearchParams(form.querySelectorAll("input,textarea").map((el) => [el.getAttribute("name") ?? "", el.value]));
  /** 点表单里的按钮:脚本没拦下,就是浏览器自己整页提交 */
  async function press(form: El | null): Promise<void> {
    if (form === null) throw new Error("没有这个表单");
    let stopped = false;
    hit?.({ target: form, submitter: form.querySelector("button"), preventDefault: () => { stopped = true; } });
    if (!stopped) native.push({ method: "POST", path: form.getAttribute("action") ?? "", body: fields(form).toString() });
  }
  const fetchPage = async (path: string, init?: { method?: string; body?: URLSearchParams; redirect?: string; headers?: Record<string, string> }) => {
    const req = { method: init?.method ?? "GET", path, body: init?.body?.toString() ?? "" };
    sent.push(req);
    const cut = broken(req);
    if (cut === "before") throw new TypeError("Failed to fetch");
    let res = await ask(req, "empty", init?.headers);
    if (cut === "after") throw new TypeError("Failed to fetch");
    let url = path;
    if (res.status === 303) {
      if (init?.redirect === "manual") return { type: "opaqueredirect", ok: false, status: 0, url: originHeader(port) + path, text: async () => "" };
      url = res.headers.location ?? "";
      res = await ask({ method: "GET", path: url, body: "" }, "empty");
    }
    return { type: "basic", ok: res.status === 200 || res.status === 204, status: res.status, headers: { get: (name: string) => res.headers[name] ?? null }, url: originHeader(port) + url, text: async () => res.body };
  };
  const document = {
    documentElement: { classList: { add: () => {} } },
    readyState: "complete",
    hidden: false,
    body: Object.assign(body, { scrollHeight: 1000 }),
    get activeElement() { return active.isConnected ? active : body; },
    hasFocus: () => true,
    querySelector: (selector: string) => doc.querySelector(selector),
    createElement: (tag: string) => new El(tag, new Map()),
    importNode: (node: El) => {
      const made = node.copy();
      wire(made);
      return made;
    },
    addEventListener: (kind: string, run: never) => {
      if (kind === "submit") hit = run;
      else heard.set(kind, [...(heard.get(kind) ?? []), run]);
    },
  };
  const window = { top: { postMessage: (data: { lumi: string }) => told.push(data.lumi) }, scrollTo: () => {}, scrollBy: (_x: number, y: number) => moved.push(y) };
  vm.runInNewContext(readFileSync(join(process.cwd(), "public/lumi.js"), "utf8"), {
    document, window, URL, URLSearchParams, AbortSignal, performance,
    addEventListener: () => {},
    innerHeight: 500, scrollY: 500,
    Element: El, HTMLFormElement: El,
    FormData: class { constructor(form: El) { return fields(form); } },
    DOMParser: class { parseFromString(html: string) { return parseHtml(html); } },
    matchMedia: (query: string) => ({ matches: keyboard && query.includes("pointer: fine") }),
    location: { pathname: "/chat", search: "", reload: () => went.push("reload"), replace: (to: string) => went.push(to) },
    history: { replaceState: () => {} },
    sessionStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) },
    setTimeout: (run: () => void, ms: number) => { timers.set(++ids, { run, ms }); return ids; },
    clearTimeout: (id: number) => timers.delete(id),
    fetch: async (path: string, init?: Parameters<typeof fetchPage>[1]) => {
      if (path === "/took") return void beacons.push(`${path}?${init?.body?.toString() ?? ""}`);
      busy += 1;
      try {
        return await fetchPage(path, init);
      } finally {
        busy -= 1;
      }
    },
  });
  const find = (selector: string): El | null => doc.querySelector(selector);
  const settle = async (): Promise<void> => { 
    for (let quiet = 0; quiet < 5; quiet = busy === 0 ? quiet + 1 : 0) await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    html: first.body, saved, sent, told, native, went, beacons, moved, find, press, settle,
    all: (selector: string) => doc.querySelectorAll(selector),
    box: () => {
      const box = find("textarea");
      if (box === null) throw new Error("没有输入框");
      return box;
    },
    /** 在输入框里按一个键；返回浏览器自己会不会照常处理（换行） */
    key: (event: Record<string, unknown>): boolean => {
      let kept = true;
      for (const run of heard.get("keydown") ?? []) run({ key: "Enter", keyCode: 13, timeStamp: 5000, target: find("textarea"), ...event, preventDefault: () => { kept = false; } });
      return kept;
    },
    picked: (timeStamp: number) => heard.get("compositionend")?.forEach((run) => run({ timeStamp })),
    /** 在输入框里打了字 */
    type: () => heard.get("input")?.forEach((run) => run({ target: find("textarea") })),
    send: () => press(find('form[action="/chat"]')),
    active: () => document.activeElement,
    delays: () => [...timers.values()].map((timer) => timer.ms),
    tick: async () => {
      const due = [...timers.values()];
      timers.clear();
      for (const timer of due) timer.run();
      await settle();
    },
    /** 页面藏到后台，或回到前台 */
    hide: async (hidden: boolean) => {
      document.hidden = hidden;
      for (const run of heard.get("visibilitychange") ?? []) run({});
      await settle();
    },
    breakWhen: (rule: typeof broken) => { broken = rule; },
  };
}
