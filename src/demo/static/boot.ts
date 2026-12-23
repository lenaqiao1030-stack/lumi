import "./compat.js";
import { pageOf, productPath, realHref } from "./paths.js";
import { createStaticSite, type SiteResponse } from "./site.js";
import { createTabStore } from "./tab-store.js";

/**
 * 浏览器版的入口:算出这一页的 HTML 写进文档,再接管页面脚本的地址、fetch、链接和表单。
 * 产品的 HTML 和脚本里仍是产品自己的地址(/todos/…),只在真正要跳转的那一刻换成 ?p=/todos/…。
 */

/** 打包时换成 { "/assets/lumi.js": "lumi.<指纹>.js", … } */
declare const LUMI_ASSETS: Record<string, string>;
/** 打包时换成写进每页 <head> 的说明 */
declare const LUMI_HEAD: { title: string; meta: string };

type Win = Window & typeof globalThis & {
  lumiLocation?: PageLocation;
  lumiStatic?: { open(win: Win): void };
  /** 内容写好了没有;没写好时小窗不能露出来 */
  lumiReady?: boolean;
  /** 在这一页自己的环境里写文档,网址才不会变;见 index.html */
  lumiWrite(html: string, install: () => void): void;
  lumiFail(text: string): void;
};

/** 打包时页面脚本里的 location 换成它;脚本用了这里没有的成员,打包就失败 */
export interface PageLocation {
  readonly pathname: string;
  readonly search: string;
  href: string;
  reload(): void;
  replace(href: string): void;
}

const main = window as unknown as Win;
const POSTED = "&posted=1";
const params = new URLSearchParams(main.location.search);
const tab = createTabStore(main, params.has("p"));
const site = createStaticSite({ store: tab });

const here = (win: Win): string => pageOf(win.location.search);
const inside = (win: Win, href: string): string | null => productPath(href, here(win), main.location.origin);

let leaving = 0;
/** 换到产品里的另一页。整页跳转先在这一页把下一页算好再走,新页面一打开就有内容 */
function go(win: Win, href: string, replace = false): void {
  const path = inside(win, href);
  const target = path === null ? href : realHref(path);
  // 跳到自己这一页等于重新打开,不多一条历史
  const leave = (): void => (replace || path === here(win) ? win.location.replace(target) : win.location.assign(target));
  if (path === null || win !== main) {
    leave();
    return;
  }
  const my = ++leaving;
  site.request({ method: "GET", path: path.replace(/#.*$/s, "") }).then((page) => {
    if (my !== leaving) return;
    if (page.body !== "") tab.keepNext(target.replace(/#.*$/s, ""), finishPage(page.body, path === "/"));
    leave();
  }, leave);
}

function pageLocation(win: Win): PageLocation {
  const url = (): URL => new URL(here(win), win.location.origin);
  return {
    get pathname() { return url().pathname; },
    get search() { return url().search; },
    get href() { return url().href; },
    set href(href) { go(win, href); },
    reload: () => win.location.reload(),
    replace: (href) => go(win, href, true),
  };
}

const redirectOf = (page: SiteResponse): string | null => (page.status >= 300 && page.status < 400 ? page.headers.location ?? null : null);

/** 页面脚本的 fetch:产品地址由这一页里的演示代码回答,脚本和声音去取真的文件,别的一律不发 */
function takeFetch(win: Win): typeof fetch {
  const real = win.fetch.bind(win);
  return async (input, init = {}) => {
    let path = inside(win, input instanceof Request ? input.url : String(input));
    if (path === null) throw new TypeError("演示版不连外网");
    const file = LUMI_ASSETS[path];
    if (file !== undefined) return real(file);
    let page = await site.request({ method: init.method ?? "GET", path, body: init.body == null ? "" : String(init.body as string | URLSearchParams) });
    const manual = init.redirect === "manual" && redirectOf(page) !== null;
    for (let hops = 0; !manual && hops < 5; hops += 1) {
      const next = redirectOf(page);
      if (next === null) break;
      path = inside(win, next) ?? "/";
      page = await site.request({ method: "GET", path });
    }
    const response = new Response(manual ? null : page.body, { status: manual ? 200 : page.status, headers: manual ? {} : page.headers });
    const facts = manual ? { type: "opaqueredirect", status: 0, ok: false, url: "" } : { url: win.location.origin + path };
    for (const [name, value] of Object.entries(facts)) Object.defineProperty(response, name, { value });
    return response;
  };
}

/** 普通点击走 go;新标签页、复制链接交给浏览器,点下去的那一刻把地址换成真的,随后换回来,页面脚本看到的不变 */
function takeLinks(win: Win): void {
  let undo: (() => void) | null = null;
  const restore = (): void => {
    undo?.();
    undo = null;
  };
  const swap = (event: Event): void => {
    restore();
    const link = event.target instanceof win.Element ? event.target.closest("a[href]") : null;
    const href = link?.getAttribute("href") ?? "#";
    const path = href.startsWith("#") ? null : inside(win, href);
    if (link === null || path === null) return;
    link.setAttribute("href", realHref(path));
    undo = () => link.setAttribute("href", href);
  };
  const once = (event: Event): void => {
    if (event.defaultPrevented) return;
    const link = event.target instanceof win.Element ? event.target.closest("a[href]") : null;
    const href = link?.getAttribute("href") ?? "#";
    const target = link?.getAttribute("target") ?? "";
    const plain = event instanceof win.MouseEvent && event.type === "click" && event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
    if (plain && ["", "_top"].includes(target) && !href.startsWith("#") && inside(win, href) !== null) {
      event.preventDefault();
      go(target === "_top" ? main : win, inside(win, href) ?? "/");
      return;
    }
    swap(event);
    win.setTimeout(restore, 0);
  };
  win.addEventListener("pointerdown", swap);
  for (const name of ["pointerup", "pointercancel"]) win.addEventListener(name, restore, true);
  for (const name of ["click", "auxclick", "contextmenu"]) win.addEventListener(name, once);
}

/** 页面脚本没接管的表单:和浏览器一样提交,再跳到返回的地址 */
function takeForms(win: Win): void {
  win.addEventListener("submit", (event) => {
    const form = event.target;
    if (event.defaultPrevented || !(form instanceof win.HTMLFormElement)) return;
    event.preventDefault();
    const { submitter } = event;
    const fields = new URLSearchParams();
    for (const [name, value] of new win.FormData(form)) fields.append(name, String(value));
    const own = (name: string): string | null => submitter?.getAttribute(`form${name}`) ?? form.getAttribute(name);
    const name = submitter?.getAttribute("name") ?? "";
    if (name !== "") fields.append(name, submitter?.getAttribute("value") ?? "");
    const target = own("target") === "_top" ? main : win;
    const path = inside(win, own("action") ?? "") ?? "/";
    if ((own("method") ?? "get").toLowerCase() !== "post") {
      go(target, `${path.replace(/[?#].*$/s, "")}?${fields.toString()}`);
      return;
    }
    site.request({ method: "POST", path, body: fields.toString() }).then((page) => {
      const next = redirectOf(page);
      if (next !== null) {
        const to = inside(win, next) ?? "/";
        // 提交后回到同一页,浏览器也会多记一条历史,后退才回得到提交前
        if (to === here(target)) target.history.pushState(null, "", target.location.href);
        go(target, to);
        return;
      }
      tab.keepPosted(path, page.body);
      if (target === main) tab.keepNext(realHref(path) + POSTED, finishPage(page.body, false));
      target.location.assign(realHref(path) + POSTED);
    }, () => win.location.reload()); // 没办成:重新打开,从存着的进度接着来
  });
}

const BROKEN = "演示出了点问题，重新打开就好。";

function install(win: Win): void {
  win.lumiReady = true;
  win.lumiLocation = pageLocation(win);
  win.fetch = takeFetch(win);
  const { history } = win;
  const replaceState = history.replaceState.bind(history);
  history.replaceState = (state: unknown, title: string, href) => {
    const path = href == null ? null : inside(win, String(href));
    replaceState(state, title, path === null ? href : realHref(path));
  };
  takeLinks(win);
  takeForms(win);
  // 动画和自动播放的脚本没下载成:页面本身照样能用,说一声
  win.document.addEventListener("error", (event) => {
    if (!(event.target instanceof win.HTMLScriptElement) || win !== main) return;
    const note = win.document.createElement("p");
    note.setAttribute("role", "status");
    note.style.cssText = "margin:0;padding:10px 16px;text-align:center;background:#fff;color:#141a2e";
    note.textContent = "网络不太稳，动画没加载出来。刷新一下再看。";
    win.document.body.prepend(note);
  }, true);
  if (win !== main) return;

  // 对话小窗:src 换成真的地址;里面还没写好内容时的 load 不算数,不露出白页
  const { setAttribute } = win.Element.prototype;
  win.HTMLIFrameElement.prototype.setAttribute = function (name, value) {
    const path = name === "src" ? inside(win, value) : null;
    setAttribute.call(this, name, path === null ? value : realHref(path));
  };
  win.document.addEventListener("load", (event) => {
    if (!(event.target instanceof win.HTMLIFrameElement)) return;
    const inner = event.target.contentWindow as Win | null;
    if (inner !== null && inner.location.href !== "about:blank" && inner.lumiReady !== true) event.stopImmediatePropagation();
  }, true);
  win.addEventListener("pagehide", () => site.flush());
}

/** 写进文档之前:脚本换成带指纹的文件,网页说明补上。首页的标题就是转发时看到的标题 */
export function finishPage(html: string, board: boolean): string {
  const page = html
    .replace(/(<script src=")([^"]+)"/g, (all, open: string, src: string) => (LUMI_ASSETS[src] === undefined ? all : `${open}${LUMI_ASSETS[src]}"`))
    .replace("</title>", `</title>${LUMI_HEAD.meta}`);
  return board ? page.replace(/<title>[^<]*/, `<title>${LUMI_HEAD.title}`) : page;
}

async function open(win: Win): Promise<void> {
  const path = here(win);
  const posted = new URLSearchParams(win.location.search).has("posted") ? tab.posted(path) : null;
  const page = posted === null ? await site.request({ method: "GET", path, panel: win !== main }) : { status: 200, headers: {}, body: posted };
  const next = redirectOf(page);
  if (next !== null) {
    go(win, next, true);
    return;
  }
  if (page.body === "") {
    win.lumiFail(BROKEN);
    return;
  }
  win.lumiWrite(finishPage(page.body, path === "/"), () => install(win));
}

main.lumiStatic = {
  open(win) {
    open(win).catch(() => {
      // 走到这里说明存着的内容让演示起不来:清掉,重新打开就从头开始
      tab.clear();
      win.lumiFail(BROKEN);
    });
  },
};
// index.html 已经把上一页算好的内容写出来了,只差接管
if (main.lumiReady === true) install(main);
else main.lumiStatic.open(main);
