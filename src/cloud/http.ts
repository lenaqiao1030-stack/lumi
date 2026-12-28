import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ICON_LINKS } from "../page/icon.js";
import type { AppRequest, AppResponse } from "../server/handler.js";
import type { CloudAccess } from "./access.js";
import { refreshBriefing } from "./briefing-refresh.js";
import { dueAt, MORNING_UTC_HOUR } from "./briefing-schedule.js";
import type { SharedReports } from "./reports.js";
import type { Budget } from "./budget.js";
import type { CloudDb, Visitor } from "./db.js";
import { CODE_ELSEWHERE, endedVisit, exitedVisit, holdsOther, removeByRecovery, seeDemo, sendInviteEnded } from "./ended.js";
import { createFacts, FACTS_MS, type Availability, type Changes } from "./facts.js";
import { brokenPage, cloudBar, deletePage, inviteFullPage, invitePage, notePage, quotaPage, recoverEndedPage, recoverPage, recoveryCodePage } from "./pages.js";
import type { Pressure } from "./pressure.js";
import { SESSION_PORT, type CloudSession } from "./session.js";
import type { Signals } from "./signals.js";
import { COOKIE, createAssets, first, hashToken, HTML, INVITE, namedCookie, placeOf, readBody, readCookie, sameTag, SEE_DEMO_PATH, send, sendIcon, TOKEN, type Handler, type Place } from "./web.js";

export { readCookie } from "./web.js";

/**
 * 真实版的 HTTP 入口。
 * - /i/邀请码：说明页，点「开始使用」才新建访客；链接预览和爬虫只会 GET，不会占名额
 * - 带访客 cookie 的请求进这位访客自己的 Lumi；没有 cookie 的请求进演示站
 * - 邀请到期或停用的人看到说明，能看演示、能删数据（ended.ts）
 * - 公网的 Host / Origin 换成产品代码认识的本机地址，同源检查和 CSRF 照旧生效
 */

const CLAIM_COOKIE = "lumi_claim";
const RECOVERY_COOKIE = "lumi_recovery_once";
const CHAT_KEY = /^chat:[a-z0-9]{12}$/;
const KEEP_DAYS = 30;
const DEFAULT_MAX_SESSIONS = 30;
const DEFAULT_MAX_QUEUE = 100;
const DEFAULT_QUEUE_WAIT_MS = 10_000;
const IDLE_MS = 20 * 60 * 1000;
const LOCAL_HOST = `127.0.0.1:${String(SESSION_PORT)}`;
const LOCAL_ORIGIN = `http://${LOCAL_HOST}`;
/** 演示时钟、手动生成早报和「看演示」：真实版能用时一律回看板 */
const DEMO_ONLY = new Set(["/demo", "/clock", "/briefings/generate", SEE_DEMO_PATH]);

export interface CloudOptions {
  /** 只在真实版早 7 点发布时，让已打开的页面到点检查一次。 */
  morningReports?: Pick<SharedReports, "latest">;
  db: CloudDb;
  budget: Pick<Budget, "open" | "status">;
  /** quiet：不是访客自己来的，不更新「最近来过」 */
  openSession: (visitorId: string, how?: { quiet: boolean }) => Promise<CloudSession>;
  /** resume：真实版开着、这个人没登录，开屏和演示里放「用恢复码继续」 */
  demo: (req: IncomingMessage, res: ServerResponse, how?: { resume: boolean }) => Promise<void>;
  /** 不传就分不出到期和停用，一律当成没有邀请 */
  access?: CloudAccess;
  readAsset: (name: string) => Uint8Array | null;
  /** 用户的话会发给哪几家的模型；邀请页写明 */
  modelNames?: readonly string[];
  now: () => Date;
  /** 传入才留着访客和额度 15 秒；不传就每次都问数据库 */
  changes?: Changes;
  /** 忙不过来时让页面隔久一点再来 */
  pressure?: Pick<Pressure, "waitSec" | "turn" | "enter">;
  /** 记每天那几个数。都在后台做，这里从不等它 */
  signals?: Signals;
  /** 隔多久和数据库对一次；测试用 */
  recheckMs?: number;
  maxSessions?: number;
  maxQueue?: number;
  queueWaitMs?: number;
  /** 打不开、没存上时记一行；内容里不会有正文、编号和口令 */
  log?: (text: string) => void;
}

const leftOf = (visitor: Visitor): number => visitor.messagesLimit - visitor.messagesUsed;

export type CloudHandler = Handler & {
  /** 收起空闲的访客；定时调用 */
  sweep(): Promise<void>;
  /** 替访客打开一会儿，做完就收起；访客正开着就用同一份，不占访客的位置 */
  lookAfter<T>(visitorId: string, work: (session: CloudSession) => Promise<T>): Promise<T>;
  /** 存好全部数据再退出 */
  close(): Promise<void>;
};

interface Entry {
  session: Promise<CloudSession>;
  lastSeen: number;
  active: number;
  /** 每天那一轮替访客打开的，本人还没来 */
  quiet: boolean;
  /** 混进版本号里：换了实例、重新打开以后，旧的版本号都对不上，也猜不出别的 */
  salt: string;
  /** 上次和数据库对过的时刻 */
  checkedAt: number;
  /** 别的实例改过，手上的旧了 */
  stale: boolean;
}

type PageKind = "invite" | "recovery" | "chat" | "board_action" | "board";

function pageKind(method: string, pathname: string): PageKind {
  if (INVITE.test(pathname)) return "invite";
  if (pathname === "/recover" || pathname === "/recover/delete" || pathname === "/recovery-code") return "recovery";
  if (pathname === "/chat") return "chat";
  return method === "GET" ? "board" : "board_action";
}

/** 只取错误名和状态码。错误说明里可能带着返回内容，不记 */
function errorFacts(error: unknown): { error: string; status: number | null } {
  const name = error instanceof Error && /^[A-Za-z]{1,60}$/.test(error.name) ? error.name : "Unknown";
  const status = error instanceof Error && "status" in error ? error.status : null;
  return { error: name, status: typeof status === "number" && Number.isInteger(status) ? status : null };
}

/** 放在正文后面：窄屏时它就是页面的最后一行 */
function withBar(html: string, bar: string): string {
  const end = html.lastIndexOf("</main>");
  if (end === -1) return html;
  const at = end + "</main>".length;
  return html.slice(0, at) + bar + html.slice(at);
}

/** 版本号放进页面，脚本下次带着它来问 */
function withSeen(html: string, seen: string): string {
  return html.replace('<meta charset="utf-8">', `<meta charset="utf-8"><meta name="lumi-seen" content="${seen}">`);
}

/** 脚本地址带上内容的指纹：一百 KB 的脚本只下载一次，换了版本马上用新的。顺便放上图标 */
function withScript(html: string, version: string | undefined, started?: Date): string {
  let marker = "";
  if (started !== undefined) {
    const wait = dueAt(started, MORNING_UTC_HOUR).getTime() - started.getTime();
    marker = `<meta name="lumi-briefing-utc-hour" content="23"><meta name="lumi-briefing-wait-ms" content="${String(wait > 0 ? wait : wait + 86400000)}">`;
  }
  const page = html.replace("</head>", `${ICON_LINKS}${marker}</head>`);
  return version === undefined ? page : page.replace('src="/assets/lumi.js"', `src="/assets/lumi.js?v=${version}"`);
}

export function createCloudHandler(options: CloudOptions): CloudHandler {
  const facts = options.changes === undefined ? null : createFacts({ db: options.db, budget: options.budget, changes: options.changes, keepMs: options.recheckMs });
  const recheckMs = options.recheckMs ?? FACTS_MS;
  const assets = createAssets(options.readAsset);
  const sessions = new Map<string, Entry>();
  /** 正在收起的：等它存完再重新打开，免得读到旧数据 */
  const closing = new Map<string, Promise<void>>();
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const maxQueue = options.maxQueue ?? DEFAULT_MAX_QUEUE;
  const queueWaitMs = options.queueWaitMs ?? DEFAULT_QUEUE_WAIT_MS;
  let activeRequests = 0;
  let leaving = false;
  const waiting: Array<(granted: boolean) => void> = [];
  const nowMs = (): number => options.now().getTime();
  const note = (fields: Record<string, string | number | null>): void => options.log?.(JSON.stringify(fields));

  async function acquire(): Promise<boolean> {
    if (activeRequests < maxSessions) {
      activeRequests += 1;
      return true;
    }
    if (waiting.length >= maxQueue) return false;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (granted: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(granted);
      };
      const timer = setTimeout(() => {
        const at = waiting.indexOf(finish);
        if (at !== -1) waiting.splice(at, 1);
        finish(false);
      }, queueWaitMs);
      timer.unref();
      waiting.push(finish);
    });
  }

  function waitHeader(): Record<string, string> {
    const wait = options.pressure?.waitSec() ?? 0;
    return wait === 0 ? {} : { "x-lumi-wait": String(wait) };
  }

  function release(): void {
    const next = waiting.shift();
    if (next !== undefined) next(true);
    else activeRequests = Math.max(0, activeRequests - 1);
  }

  function drop(id: string, entry: Entry): Promise<void> {
    if (sessions.get(id) === entry) sessions.delete(id);
    const done = shut(id, entry).finally(() => {
      if (closing.get(id) === done) closing.delete(id);
    });
    closing.set(id, done);
    return done;
  }

  async function shut(id: string, entry: Entry): Promise<void> {
    let session: CloudSession;
    try {
      session = await entry.session;
    } catch {
      return; // 没打开成功的会话没有东西要存；打不开的原因已经记过
    }
    try {
      await session.close();
      const storage = session.storageStatus();
      if (storage !== "saved") note({ event: "session_not_saved", storage });
      // 替访客打开的那种由每天那一轮算；要退出时不算，下次收起或那一轮会补上
      if (!entry.quiet && !leaving) void options.signals?.tally(id);
    } catch (error) {
      note({ event: "session_not_saved", ...errorFacts(error) });
    }
  }

  async function idle(entry: Entry): Promise<boolean> {
    if (entry.active > 0) return false;
    try {
      return !(await entry.session).busy();
    } catch {
      return true;
    }
  }

  async function makeRoom(): Promise<boolean> {
    const visitors = [...sessions].filter(([, entry]) => !entry.quiet);
    if (visitors.length < maxSessions) return true;
    for (const [id, entry] of visitors.sort((left, right) => left[1].lastSeen - right[1].lastSeen)) {
      if (await idle(entry)) {
        await drop(id, entry);
        return true;
      }
    }
    return false;
  }

  function entryOf(id: string, quiet = false): Entry {
    const found = sessions.get(id);
    if (found !== undefined) {
      if (found.quiet && !quiet) {
        found.quiet = false;
        found.session.then(() => options.db.touchVisitor(id)).catch(() => {}); // 没记上来访，下次打开会再记
      }
      return found;
    }
    const session = (closing.get(id) ?? Promise.resolve()).then(() => options.openSession(id, { quiet }));
    const entry: Entry = { session, lastSeen: nowMs(), active: 0, quiet, salt: randomBytes(16).toString("hex"), checkedAt: performance.now(), stale: false };
    entry.session.catch(() => {
      if (sessions.get(id) === entry) sessions.delete(id);
    });
    sessions.set(id, entry);
    return entry;
  }

  async function invite(code: string, method: string, sameOrigin: boolean, secure: boolean, res: ServerResponse): Promise<void> {
    if (method !== "GET" && method !== "POST") return send(res, 405, { allow: "GET, POST" }, "");
    if (!(await options.db.inviteOpen(code))) {
      const state = (await options.access?.invite(code)) ?? null;
      if (state === "expired" || state === "disabled") return sendInviteEnded(res, state);
      return send(res, 404, HTML, notePage("邀请链接不对", "请检查链接有没有复制完整，或者找发给你链接的人再要一份。", "看演示"));
    }
    if (method === "GET") {
      const claim = randomBytes(32).toString("hex");
      return send(res, 200, { ...HTML, "set-cookie": namedCookie(CLAIM_COOKIE, claim, secure, 20 * 60) }, invitePage(options.modelNames));
    }
    if (!sameOrigin) return send(res, 403, HTML, notePage("没有打开", "请从邀请链接的页面里点「开始使用」。"));
    const claim = readCookie(first(res.req.headers.cookie), CLAIM_COOKIE);
    if (claim === null || !TOKEN.test(claim)) return send(res, 403, HTML, notePage("没有打开", "请重新打开邀请链接，再点「开始使用」。"));
    const token = randomBytes(32).toString("hex");
    const recovery = randomBytes(32).toString("hex");
    const id = await options.db.joinInvite({ code, tokenHash: hashToken(token), recoveryHash: hashToken(recovery), claimHash: hashToken(claim) });
    if (id === null) return send(res, 403, HTML, inviteFullPage());
    send(res, 303, {
      location: "/recovery-code",
      "set-cookie": [cookie(token, secure), namedCookie(CLAIM_COOKIE, "", secure, 0), namedCookie(RECOVERY_COOKIE, recovery, secure, 20 * 60)],
    }, "");
  }

  function cookie(token: string, secure: boolean): string {
    const age = token.length === 0 ? 0 : KEEP_DAYS * 86_400;
    return namedCookie(COOKIE, token, secure, age);
  }

  async function remove(id: string): Promise<void> {
    const entry = sessions.get(id);
    if (entry !== undefined) await drop(id, entry);
    await options.db.deleteVisitor(id);
  }

  /** 恢复码对，但那份邀请到期或停用了 */
  async function endedRecovery(recovery: string, place: Place): Promise<{ why: "expired" | "disabled"; other: boolean } | null> {
    const found = (await options.access?.byRecovery(hashToken(recovery))) ?? null;
    if (options.access === undefined || found === null || found.state === "open") return null;
    return { why: found.state, other: await holdsOther(options.access, place, found.id) };
  }

  /** 隔 15 秒和数据库对一次：别的实例改过就返回 false */
  async function current(entry: Entry, session: CloudSession): Promise<boolean> {
    if (entry.stale) return false;
    if (session.current === undefined || performance.now() - entry.checkedAt < recheckMs) return true;
    entry.checkedAt = performance.now();
    try {
      if (!(await session.current())) entry.stale = true;
    } catch {
      // 数据库一时不通：先用手上的，下次再对
    }
    return !entry.stale;
  }

  /** 按状态条的原文算：以后它多写了什么，也不会漏掉变化 */
  function seenOf(entry: Entry, path: string, mark: string, bar: string): string {
    return createHash("sha256").update(JSON.stringify([entry.salt, path, mark, bar])).digest("base64url").slice(0, 22);
  }

  /** 这一页和访客手上的一样：不用画，也不用查数据库（每 15 秒对一次的除外） */
  async function unchanged(visitor: Visitor, path: string, seen: string): Promise<boolean> {
    const entry = sessions.get(visitor.id);
    if (facts === null || entry === undefined || entry.quiet) return false;
    entry.active += 1;
    entry.lastSeen = nowMs();
    try {
      const session = await entry.session;
      if (session.mark === undefined || session.storageStatus() === "conflict" || !(await current(entry, session))) return false;
      await session.prepare?.(true);
      const availability = await facts.usage(visitor.id);
      const storage = session.storageStatus();
      // 刚改完、还在等着存的不算：很快就存好了
      const shown = storage === "saving" && session.saveLate?.() !== true ? "saved" : storage;
      return seenOf(entry, path, session.mark(), cloudBar(Math.max(0, leftOf(visitor)), availability, shown)) === seen;
    } finally {
      entry.active -= 1;
    }
  }

  async function visit(visitor: Visitor, token: string, secure: boolean, publicOrigin: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = options.morningReports ? options.now() : undefined;
    const method = (req.method ?? "GET").toUpperCase();
    const path = req.url ?? "/";
    const pathname = path.split("?")[0] ?? "/";
    const origin = first(req.headers.origin);
    const body = await readBody(req);
    if (body === null) return send(res, 413, HTML, notePage("内容太长", "请把这句话写短一点再发。"));

    if (pathname === "/recovery-code") {
      if (method === "POST") {
        // 从「关于 Lumi」再拿一份；旧的那份同时失效
        if (origin !== publicOrigin) return send(res, 403, HTML, notePage("没有换新的恢复码", "请从「关于 Lumi」里点「拿新的恢复码」。"));
        const fresh = randomBytes(32).toString("hex");
        if (!(await options.db.rotateRecovery(visitor.id, hashToken(fresh)))) throw new Error("没有这位访客");
        return send(res, 303, { location: "/recovery-code", "set-cookie": namedCookie(RECOVERY_COOKIE, fresh, secure, 20 * 60) }, "");
      }
      if (method !== "GET") return send(res, 405, { allow: "GET, POST" }, "");
      const recovery = readCookie(first(req.headers.cookie), RECOVERY_COOKIE);
      if (recovery === null || !TOKEN.test(recovery)) {
        return send(res, 404, HTML, notePage("恢复码已经隐藏", "它只显示一次。没存下来的话，去「关于 Lumi」里拿一份新的。"));
      }
      return send(res, 200, { ...HTML, "set-cookie": namedCookie(RECOVERY_COOKIE, "", secure, 0) }, recoveryCodePage(recovery, publicOrigin));
    }

    if (pathname === "/my-data/delete") {
      if (method === "GET") return send(res, 200, HTML, deletePage());
      if (method !== "POST" || origin !== publicOrigin) return send(res, 403, HTML, notePage("没有删除", "请从删除页面里点「全部删除」。"));
      if (new URLSearchParams(body).has("code")) return send(res, 400, HTML, notePage("没有删除", CODE_ELSEWHERE));
      await remove(visitor.id);
      return send(res, 303, { location: "/", "set-cookie": cookie("", secure) }, "");
    }
    if (DEMO_ONLY.has(pathname)) return send(res, 303, { location: "/" }, "");

    if (pathname === "/took") {
      // 页面量好的「从发出到看见回答」，只有一个毫秒数
      if (method !== "POST" || origin !== publicOrigin) return send(res, 403, { "cache-control": "no-store" }, "");
      options.signals?.took(visitor.id, Number(new URLSearchParams(body).get("ms")));
      return send(res, 204, { "cache-control": "no-store" }, "");
    }

    // 只有说一句话才问模型；看板上的动作都不走这里的额度和句数检查
    const fields = new URLSearchParams(body);
    const chatKey = method === "POST" && pathname === "/chat" && (fields.get("text") ?? "").trim().length > 0 ? `chat:${fields.get("nonce") ?? ""}` : null;
    if (chatKey !== null) {
      if (origin !== publicOrigin) return send(res, 403, HTML, notePage("没有发出去", "请从 Lumi 的页面里发送。"));
      const availability = await options.budget.status(visitor.id, "interactive");
      if (availability.state !== "available") return send(res, 429, HTML, quotaPage(availability));
      if (!CHAT_KEY.test(chatKey)) return send(res, 400, HTML, notePage("没有发出去", "请刷新后再试。"));
    }

    const seen = method === "GET" ? first(req.headers["x-lumi-seen"]) : undefined;
    if (seen !== undefined) {
      const wait = waitHeader();
      if (await unchanged(visitor, path, seen)) return send(res, 204, { ...wait, "cache-control": "no-store" }, "");
    }

    // 页面自己来问有没有变化的不算打开
    if (seen === undefined) options.signals?.opened(visitor.id);

    if (!(await acquire())) return send(res, 503, { ...HTML, "retry-after": "10" }, notePage("现在人有点多", "请过十秒再打开。"));
    let leave: (() => void) | undefined;
    let entry: Entry | null = null;
    /** 打开这位访客的会话；stale 是已经落后的那一份，先收起再从数据库重新打开 */
    const open = async (stale?: CloudSession): Promise<CloudSession | null> => {
      if (stale !== undefined && entry !== null) {
        entry.active -= 1;
        await drop(visitor.id, entry);
        entry = null;
      }
      if (sessions.get(visitor.id)?.quiet !== false && !(await makeRoom())) return null;
      const next = entryOf(visitor.id);
      next.active += 1;
      next.lastSeen = nowMs();
      entry = next;
      return next.session;
    };
    try {
      leave = await options.pressure?.enter(chatKey !== null ? 0 : 1);
      let session = await open();
      const mine = entry as Entry | null;
      if (session !== null && mine !== null && (session.storageStatus() === "conflict" || (method === "GET" && !(await current(mine, session))) || (chatKey !== null && !(await latest(session))))) session = await open(session);
      if (session === null) return send(res, 503, { ...HTML, "retry-after": "10" }, notePage("现在人有点多", "请过十秒再打开。"));

      const headers: Record<string, string | undefined> = {};
      for (const [key, value] of Object.entries(req.headers)) headers[key.toLowerCase()] = first(value);
      headers.host = LOCAL_HOST;
      delete headers.cookie;
      if (headers.origin !== undefined) headers.origin = headers.origin === publicOrigin ? LOCAL_ORIGIN : "null";
      const appReq: AppRequest = { method, path, headers, body };
      let left = leftOf(visitor);
      if (chatKey !== null) {
        left = await options.db.reserveMessage(visitor.id, chatKey, new Date(nowMs() + 10 * 60 * 1000).toISOString());
        if (left < 0) return send(res, 429, HTML, notePage("体验的句数用完了", "你的待办、追踪和资料都还在，可以照常查看和修改。"));
      }
      // 画之前记下版本：画的时候又变了，下次来问就对不上，会再画一次
      let mark: string | undefined;
      let availability: Availability | undefined;
      if (method === "GET" && facts !== null) {
        await session.prepare?.();
        availability = await facts.usage(visitor.id);
        await options.pressure?.turn();
        mark = session.mark?.();
      }
      let response: AppResponse;
      try {
        response = await session.handle(appReq);
      } finally {
        // 这句没有交给模型（内容不对、上一句还没答完）就还回去；已经用掉的不受影响
        if (chatKey !== null && session.chatTaken?.(chatKey) === false) await options.db.releaseMessage(visitor.id, chatKey);
      }
      if (method === "POST" && chatKey === null) {
        // 先存好再回答。别处刚改过时，拿最新的数据把这一步重做一次
        await session.flush();
        if (session.storageStatus() === "conflict") {
          session = await open(session);
          response = session === null ? response : await session.handle(appReq);
          await session?.flush();
          if (session === null || session.storageStatus() === "conflict") {
            return send(res, 409, HTML, notePage("这一步没有存上", "另一个窗口刚刚也在改。回到看板看看最新的样子，再改一次。"));
          }
        }
      }
      const out: Record<string, string | string[]> = { ...response.headers, "x-robots-tag": "noindex", "set-cookie": cookie(token, secure) };
      if (response.bytes !== undefined) return send(res, response.status, out, response.bytes);
      out["cache-control"] = "no-store";
      const contentType = out["content-type"];
      if (typeof contentType !== "string" || !contentType.startsWith("text/html")) return send(res, response.status, out, response.body);
      if (session.storageStatus() === "saving") await session.flush();
      availability ??= await options.budget.status(visitor.id, "interactive");
      const bar = cloudBar(Math.max(0, left), availability, session.storageStatus());
      const shown = withBar(withScript(response.body, assets("lumi.js")?.version, started), bar);
      const last = entry as Entry | null;
      send(res, response.status, { ...out, ...waitHeader() }, mark === undefined || last === null || response.status !== 200 ? shown : withSeen(shown, seenOf(last, path, mark, bar)));
    } finally {
      const last = entry as Entry | null;
      if (last !== null) last.active -= 1;
      leave?.();
      release();
    }
  }

  /** 说话要花钱：先确认手上是最新的数据，免得问完了存不上 */
  async function latest(session: CloudSession): Promise<boolean> {
    if (session.fresh === undefined || session.busy()) return true;
    await session.flush();
    return session.fresh();
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const place: Place = placeOf(req);
    const { method, pathname, secure, publicOrigin, token } = place;
    if (pathname === "/healthz") return send(res, 200, { "content-type": "text/plain; charset=utf-8" }, "ok");
    if (sendIcon(pathname, res)) return;
    if (pathname.startsWith("/assets/")) {
      // 脚本和音效谁来要都一样，不用打开任何人的数据
      const name = pathname.slice("/assets/".length);
      const asset = method === "GET" && /^(?:lumi\.js|sfx\/[a-z]+\.mp3)$/.test(name) ? assets(name) : null;
      if (asset === null) return send(res, 404, { "content-type": "text/plain; charset=utf-8" }, "");
      const type = name.endsWith(".js") ? "text/javascript; charset=utf-8" : "audio/mpeg";
      // 页面里写明了是哪一版（withScript），这一版的内容不会再变，不用每次来问
      const asked = new URLSearchParams((req.url ?? "").split("?")[1] ?? "").get("v");
      const headers = { "cache-control": asked === asset.version ? "public, max-age=31536000, immutable" : "no-cache", etag: asset.etag };
      if (sameTag(first(req.headers["if-none-match"]), asset.etag)) return send(res, 304, headers, "");
      return send(res, 200, { ...headers, "content-type": type, "x-content-type-options": "nosniff" }, asset.bytes);
    }

    try {
      // 凭恢复码删：在认出这个浏览器是谁之前处理，免得删成现在这份
      if (pathname === "/recover/delete" && options.access !== undefined) {
        if (method !== "POST") return send(res, 303, { location: "/recover" }, "");
        if (!place.sameOrigin) return send(res, 403, HTML, notePage("没有删除", "请重新输入恢复码再试。"));
        return await removeByRecovery(options.access, (await readBody(req)) ?? "", remove, place, res);
      }
      if (pathname === "/recover") {
        const replacing = token !== null && (await options.db.findVisitor(hashToken(token))) !== null;
        if (method === "GET") return send(res, 200, HTML, recoverPage(replacing));
        if (method !== "POST") return send(res, 405, { allow: "GET, POST" }, "");
        if (!place.sameOrigin) return send(res, 403, HTML, recoverPage(replacing, "请从这个页面提交。"));
        const body = await readBody(req);
        if (body === null) return send(res, 413, HTML, recoverPage(replacing, "恢复码太长。"));
        const recovery = (new URLSearchParams(body).get("code") ?? "").trim().toLowerCase();
        if (!TOKEN.test(recovery)) return send(res, 400, HTML, recoverPage(replacing, "恢复码不完整，请重新复制一遍。"));
        const next = randomBytes(32).toString("hex");
        const id = await options.db.recoverVisitor(hashToken(recovery), hashToken(next));
        if (id === null) {
          const found = await endedRecovery(recovery, place);
          return found === null
            ? send(res, 403, HTML, recoverPage(replacing, "恢复码不对，或者已经换过新的。"))
            : send(res, found.why === "expired" ? 410 : 403, HTML, recoverEndedPage(found.why, recovery, found.other));
        }
        return send(res, 303, { location: "/", "set-cookie": cookie(next, secure) }, "");
      }
      const code = INVITE.exec(pathname)?.[1];
      // 只是看的，15 秒内问过就不再问；要改东西、说话的每次都问
      const find = facts !== null && method === "GET" ? facts.visitor : options.db.findVisitor;
      const visitor = token !== null ? await find(hashToken(token)) : null;
      if (method === "GET" && (pathname === "/" || pathname === "/news") && first(req.headers["x-lumi-briefing"]) === "1") {
        if (!visitor || !options.morningReports || !(await acquire())) return send(res, 204, HTML, "");
        let leave: (() => void) | undefined;
        try {
          leave = await options.pressure?.enter(1);
          const html = await refreshBriefing(pathname, options.now(), visitor.id, options.db, options.morningReports);
          return send(res, html === null ? 204 : 200, HTML, html ?? "");
        } finally {
          leave?.();
          release();
        }
      }
      const known = visitor === null && token !== null ? ((await options.access?.byToken(hashToken(token))) ?? null) : null;
      const ended = known === null || known.state === "open" ? null : { id: known.id, why: known.state };
      if (code !== undefined) {
        if (visitor !== null) return send(res, 303, { location: "/" }, "");
        // 手上那份到期了，但这是一份还能用的新邀请：照常领取
        const leave = await options.pressure?.enter(2);
        try {
          if (ended === null || (await options.db.inviteOpen(code))) return await invite(code, method, place.sameOrigin, secure, res);
        } finally {
          leave?.();
        }
      }
      if (visitor !== null && token !== null) return await visit(visitor, token, secure, publicOrigin, req, res);
      if (ended !== null) return await endedVisit({ why: ended.why, place, req, res, demo: options.demo, remove: () => remove(ended.id) });
      // 删完以后 cookie 也清了，旧标签页里再点一次删除同样说清楚
      const deletedTwice = token === null && method === "POST" && pathname === "/my-data/delete";
      if ((token !== null || deletedTwice) && known === null && options.access !== undefined) return await exitedVisit(place, req, res, (demoReq, demoRes) => options.demo(demoReq, demoRes, { resume: true }));
      if (pathname === SEE_DEMO_PATH) return seeDemo(place, res);
    } catch (error) {
      note({ event: "page_unavailable", page: pageKind(method, pathname), ...errorFacts(error) });
      return send(res, 503, { ...HTML, "retry-after": "10" }, brokenPage(place));
    }
    await options.demo(req, res, { resume: true });
  }

  return Object.assign(handle, {
    async sweep() {
      facts?.sweep();
      const cutoff = nowMs() - IDLE_MS;
      for (const [id, entry] of [...sessions]) {
        if (entry.lastSeen < cutoff && (await idle(entry))) await drop(id, entry);
      }
    },
    async lookAfter<T>(visitorId: string, work: (session: CloudSession) => Promise<T>): Promise<T> {
      const entry = entryOf(visitorId, true);
      entry.active += 1;
      try {
        return await work(await entry.session);
      } finally {
        entry.active -= 1;
        if (sessions.get(visitorId) === entry && entry.quiet && entry.active === 0) await drop(visitorId, entry);
      }
    },
    async close() {
      leaving = true;
      await Promise.all([...sessions].map(([id, entry]) => drop(id, entry)));
      await Promise.all(closing.values());
    },
  });
}
