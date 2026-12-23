import { z } from "zod";
import type { SiteStore } from "./site.js";

/** 进度存在哪:平时用 sessionStorage;浏览器不让用时放进 window.name,同一个标签页里换页还在 */

const STATE = "lumi-demo";
const POSTED = "lumi-demo-posted";
/** 地址复制到新标签页时接着用的那一份,和服务器版的 cookie 一样只留 30 分钟 */
const LAST = "lumi-demo-last";
/** 跳转前就算好的下一页,index.html 一打开就写出来,中间不闪;用一次就删 */
const NEXT = "lumi-demo-next";
const KEEP_MS = 30 * 60 * 1000;

const namedSchema = z.record(z.string(), z.string());
const lastSchema = z.object({ at: z.number(), text: z.string() });
const postedSchema = z.object({ path: z.string(), body: z.string() });
const nextSchema = z.object({ search: z.string(), html: z.string(), at: z.number() });

export interface TabStore extends SiteStore {
  /** 提交后直接返回的页面(比如填错了):跳到新的一页再显示,刷新还在 */
  keepPosted(path: string, body: string): void;
  posted(path: string): string | null;
  /** search: 下一页真实地址里问号开始的那段 */
  keepNext(search: string, html: string): void;
  takeNext(search: string): string | null;
  clear(): void;
}

type Area = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function readJson<T>(schema: z.ZodType<T>, text: string | null): T | null {
  try {
    return schema.safeParse(JSON.parse(text ?? "null")).data ?? null;
  } catch {
    return null;
  }
}

function named(win: { name: string }): Area {
  const read = (): Record<string, string> => readJson(namedSchema, win.name) ?? {};
  return {
    getItem: (key) => read()[key] ?? null,
    setItem: (key, value) => { win.name = JSON.stringify({ ...read(), [key]: value }); },
    removeItem: (key) => { win.name = JSON.stringify({ ...read(), [key]: undefined }); },
  };
}

function usable(open: () => Storage): Storage | null {
  try {
    const area = open();
    area.setItem("lumi-demo-try", "1");
    area.removeItem("lumi-demo-try");
    return area;
  } catch {
    return null;
  }
}

type Tab = Pick<Window, "sessionStorage" | "localStorage"> & { name: string };

/** resume: 地址里写明了要看哪一页。只打开网站本身时总是从头演 */
export function createTabStore(win: Tab, resume: boolean, now: () => number = Date.now): TabStore {
  const shared = usable(() => win.localStorage);
  // 上一页因为放满了改用 window.name,这一页也接着用它
  let area: Area = named(win);
  if (area.getItem(STATE) === null) area = usable(() => win.sessionStorage) ?? area;
  const put = (key: string, value: string): void => {
    try {
      area.setItem(key, value);
    } catch {
      // 放满了:改用 window.name,旧的那份不能留着
      const old = area;
      area = named(win);
      for (const name of [STATE, POSTED]) {
        const kept = old.getItem(name);
        if (kept !== null) area.setItem(name, kept);
        old.removeItem(name);
      }
      area.setItem(key, value);
    }
  };
  if (resume && area.getItem(STATE) === null) {
    const last = readJson(lastSchema, shared?.getItem(LAST) ?? null);
    if (last !== null && now() - last.at < KEEP_MS) put(STATE, last.text);
  }
  return {
    read: () => area.getItem(STATE),
    write(text) {
      put(STATE, text);
      try {
        shared?.setItem(LAST, JSON.stringify({ at: now(), text }));
      } catch {
        // 只影响复制到新标签页时接着演,这一页不受影响
      }
    },
    keepPosted: (path, body) => put(POSTED, JSON.stringify({ path, body })),
    posted(path) {
      const page = readJson(postedSchema, area.getItem(POSTED));
      return page?.path === path ? page.body : null;
    },
    keepNext(search, html) {
      try {
        win.sessionStorage.setItem(NEXT, JSON.stringify({ search, html, at: now() }));
      } catch {
        // 存不了就等打开后再算
      }
    },
    takeNext(search) {
      try {
        const raw = win.sessionStorage.getItem(NEXT);
        win.sessionStorage.removeItem(NEXT);
        const next = readJson(nextSchema, raw);
        return next !== null && next.search === search && now() - next.at < 60_000 ? next.html : null;
      } catch {
        return null;
      }
    },
    clear() {
      for (const name of [STATE, POSTED]) area.removeItem(name);
      shared?.removeItem(LAST);
    },
  };
}
