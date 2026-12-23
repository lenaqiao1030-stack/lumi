import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { El, parseHtml } from "./panel-page.js";

/** 打开一个页面,跑真正的 public/lumi.js(没有 WebGL,所以表单走浏览器自己的提交) */
export function openPicker(html: string, path: string, submit: (action: string, fields: Record<string, string>) => Promise<unknown>) {
  const doc = parseHtml(html);
  const body = doc.querySelector("body") ?? doc;
  let active = body;
  doc.onFocus = (el) => { active = el; };
  const document = Object.assign(doc, {
    documentElement: doc.querySelector("html") ?? doc,
    body,
    readyState: "complete",
    getElementById: (id: string) => doc.querySelectorAll("[id]").find((el) => el.getAttribute("id") === id) ?? null,
    createElement: (tag: string) => Object.assign(new El(tag, new Map()), { getContext: () => null }),
  });
  const window = {};
  Object.assign(window, { top: window });
  vm.runInNewContext(readFileSync(join(process.cwd(), "public/lumi.js"), "utf8"), {
    document, window, URL, URLSearchParams, Element: El, HTMLElement: El, HTMLFormElement: El,
    innerWidth: 1440, innerHeight: 900, crypto, setTimeout, clearTimeout,
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    location: { pathname: path, search: "" },
  });
  const box = (): El | null => doc.querySelector(".lumi-pick");
  const get = (selector: string): El => {
    const el = box()?.querySelector(selector);
    if (el == null) throw new Error(`日期选择里没有 ${selector}`);
    return el;
  };
  const button = (text: string): El => {
    const el = box()?.querySelectorAll("button").find((one) => one.textContent === text && one.dataset.day === undefined);
    if (el === undefined) throw new Error(`日期选择里没有「${text}」`);
    return el;
  };
  let sent: Promise<unknown> = Promise.resolve();
  const send = (form: El): void => {
    if (form.fire("submit")) sent = submit(form.getAttribute("action") ?? "", Object.fromEntries(Object.entries(form.elements).map(([name, el]) => [name, el.value])));
  };
  return {
    box, get, button,
    open(link: El): void {
      link.fire("click");
      get("form").onSubmit = send;
    },
    links: () => doc.querySelectorAll("a[data-pick]"),
    day: (date: string) => get(`[data-day="${date}"]`),
    picked: () => box()?.querySelectorAll('[aria-selected="true"]').map((el) => el.dataset.day),
    active: () => active,
    key: (key: string) => active.fire("keydown", key),
    type(text: string): void {
      const time = get('[name="time"]');
      time.value = text;
      time.fire("input");
    },
    async ok(): Promise<void> {
      send(get("form"));
      await sent;
    },
    async done(): Promise<void> { await sent; },
  };
}
