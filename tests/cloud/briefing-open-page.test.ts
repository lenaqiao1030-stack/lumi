import { readFileSync } from "node:fs";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { El, parseHtml } from "../helpers/panel-page.js";

// 用真正的脚本和模拟浏览器。即使没有 WebGL，也应能刷新早报。
function openPage(pathname: string, hour = "23", demo = false, empty = false, waitMs?: number) {
  const marker = hour === "" ? "" : `<meta name="lumi-briefing-utc-hour" content="${hour}">`;
  const wait = waitMs === undefined ? "" : `<meta name="lumi-briefing-wait-ms" content="${waitMs}">`;
  const page = (title: string) => {
    const news = pathname === "/" ? `<section class="news"><div class="news-body">${title}</div></section>` : `<ul><li>${title}</li></ul>`;
    const doc = parseHtml(`<html><head>${marker}${wait}<meta name="lumi-seen" content="seen"></head><body data-page="board">
      ${demo ? '<div class="lumi-demo-bar"></div>' : ""}<main><h1>早报</h1>${title ? news : ""}</main><textarea></textarea></body></html>`);
    return Object.assign(doc, { body: doc.querySelector("body") ?? doc });
  };
  const document = Object.assign(page(empty ? "" : "昨天"), {
    createElement: (tag: string) => Object.assign(new El(tag, new Map()), { getContext: () => null }),
    importNode: (el: El) => el.copy(),
  });
  const get = vi.fn<(url: string, options: RequestInit) => Promise<Response>>(async () => new Response(page("今天").querySelector("html")?.outerHTML));
  const window = {};
  const onShow: (() => void)[] = [];
  Object.assign(window, { top: window });
  vm.runInNewContext(readFileSync("public/lumi.js", "utf8"), {
    document, window, Element: El, Date, AbortSignal, setTimeout, clearTimeout, fetch: get,
    location: { pathname, search: "", href: pathname },
    matchMedia: () => ({ matches: false }),
    addEventListener: (name: string, run: () => void) => { if (name === "pageshow") onShow.push(run); },
    DOMParser: class {
      parseFromString(html: string) {
        const doc = parseHtml(html);
        return Object.assign(doc, { body: doc.querySelector("body") ?? doc });
      }
    },
  });
  return { document, get, show: () => onShow.forEach((run) => run()) };
}

describe("真实版早报提前准备", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T22:59:59.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["/", "/news"])("AC-5: %s 北京早 7 点只读一次，保留正在输入的内容，次日再检查", async (path) => {
    const { document, get } = openPage(path);
    const draft = document.querySelector("textarea");
    if (!draft) throw new Error("缺少输入框");
    draft.value = "还没写完";
    await vi.advanceTimersByTimeAsync(999);
    expect(get).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]?.[0]).toBe(path);
    expect(get.mock.calls[0]?.[1].method ?? "GET").toBe("GET");
    expect(get.mock.calls[0]?.[1].headers).toMatchObject({ "x-lumi-seen": "seen", "x-lumi-briefing": "1" });
    expect(document.querySelector("main")?.textContent).toContain("今天");
    expect(document.querySelector("textarea")).toBe(draft);
    expect(draft.value).toBe("还没写完");
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it.each(["22:59:59", "23:00:03", "22:59:50"])("AC-5: 设备显示 UTC %s 时按服务器剩余时间检查，次日也不受钟差影响", async (clock) => {
    vi.setSystemTime(new Date(`2026-12-31T${clock}Z`));
    const { get } = openPage("/", "23", false, false, 6000);
    for (const day of [0, 1]) {
      await vi.advanceTimersByTimeAsync((day ? 86_400_000 : 6000) - 1);
      expect(get).toHaveBeenCalledTimes(day);
      await vi.advanceTimersByTimeAsync(1);
      expect(get).toHaveBeenCalledTimes(day + 1);
    }
  });

  it.each(["/", "/news"])("AC-5: %s 在后台跨过发布时间，回来只补一次，原先空白也能显示", async (path) => {
    const { document, get } = openPage(path, "23", false, true, 6000);
    document.hidden = true;
    document.fire("visibilitychange");
    await vi.advanceTimersByTimeAsync(61_000);
    expect(get).not.toHaveBeenCalled();
    document.hidden = false;
    document.fire("visibilitychange");
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(1);
    expect(document.querySelector("main")?.textContent).toContain("今天");
  });

  it.each([204, 503])("AC-5: HTTP %i 保留原内容，不循环重试", async (status) => {
    const { document, get } = openPage("/");
    get.mockResolvedValueOnce(new Response(null, { status }));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(get).toHaveBeenCalledTimes(1);
    expect(document.querySelector("main")?.textContent).toContain("昨天");
  });

  it("AC-5: 浏览器从历史缓存恢复时已过发布时间，立即补查且和可见事件去重", async () => {
    const { document, get, show } = openPage("/news", "23", false, false, 6000);
    vi.setSystemTime(new Date("2026-12-31T23:01:00Z"));
    show();
    expect(get).toHaveBeenCalledTimes(1);
    document.fire("visibilitychange");
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(1);
    expect(document.querySelector("main")?.textContent).toContain("今天");
  });

  it("AC-5: 切回页面时已跨过几个发布日，只检查最新一期", async () => {
    const { document, get } = openPage("/news");
    document.hidden = true;
    document.fire("visibilitychange");
    vi.setSystemTime(new Date("2027-01-03T00:00:00Z"));
    document.hidden = false;
    document.fire("visibilitychange");
    document.fire("visibilitychange");
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(1);
    expect(document.querySelector("main")?.textContent).toContain("今天");
  });

  it("AC-5: 演示、关闭、其他时段、历史详情不新增检查", async () => {
    const pages = [openPage("/", "23", true), openPage("/news", ""), openPage("/", "off"), openPage("/", "22"), openPage("/news/old")];
    await vi.advanceTimersByTimeAsync(86_400_000);
    for (const { get } of pages) expect(get).not.toHaveBeenCalled();
  });
});
