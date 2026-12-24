import type { IncomingMessage, ServerResponse } from "node:http";
import type { CloudAccess, InviteState } from "./access.js";
import { brokenPage, deletePage, endedPage, exitedPage, inviteEndedPage, notePage, recoverDeletePage } from "./pages.js";
import {
  COOKIE, first, HTML, INVITE, namedCookie, placeOf, readBody, readCookie, SEE_DEMO_COOKIE, SEE_DEMO_PATH, SEE_DEMO_SECONDS, send, sendIcon, TOKEN, hashToken,
  type Handler, type Place,
} from "./web.js";

/** 用不了真实版时看到的：到期、停用，或者真实版暂时关着。内容都还在，可以看演示，也可以删掉。 */

export type Ended = Exclude<InviteState, "open"> | "closed";

/** 带着恢复码来删的，要删的不是现在这份 */
export const CODE_ELSEWHERE = "凭恢复码删除，请从「用恢复码继续」那一页开始。";

const STATUS: Record<Ended, number> = { expired: 410, disabled: 403, closed: 503 };

export function sendInviteEnded(res: ServerResponse, why: Ended): void {
  send(res, STATUS[why], HTML, inviteEndedPage(why));
}

/** 点了「看演示」：记一小时，再回到首页 */
export function seeDemo(place: Place, res: ServerResponse): void {
  send(res, 303, { location: "/", "set-cookie": namedCookie(SEE_DEMO_COOKIE, "1", place.secure, SEE_DEMO_SECONDS) }, "");
}

/** 用过的人打开任何一页。remove 要先收起还开着的那一份，再删 */
export async function endedVisit(input: {
  why: Ended;
  place: Place;
  req: IncomingMessage;
  res: ServerResponse;
  demo: Handler;
  remove: () => Promise<void>;
}): Promise<void> {
  const { why, place, req, res } = input;
  if (place.pathname === SEE_DEMO_PATH) return seeDemo(place, res);
  if (place.pathname === "/my-data/delete") {
    if (place.method === "GET") return send(res, 200, HTML, deletePage());
    if (place.method !== "POST" || !place.sameOrigin) return send(res, 403, HTML, notePage("没有删除", "请从删除页面里点「全部删除」。"));
    if (new URLSearchParams((await readBody(req)) ?? "").has("code")) return send(res, 400, HTML, notePage("没有删除", CODE_ELSEWHERE));
    await input.remove();
    return sendRemoved(res, place);
  }
  // 重新打开邀请链接的人想回到自己的 Lumi，不是想接着看演示
  const again = INVITE.test(place.pathname);
  if (!again && readCookie(first(req.headers.cookie), SEE_DEMO_COOKIE) !== null) return input.demo(req, res);
  send(res, STATUS[why], again ? { ...HTML, "set-cookie": namedCookie(SEE_DEMO_COOKIE, "", place.secure, 0) } : HTML, endedPage(why));
}

export function sendRemoved(res: ServerResponse, place: Place): void {
  send(res, 200, { ...HTML, "set-cookie": [namedCookie(COOKIE, "", place.secure, 0), namedCookie(SEE_DEMO_COOKIE, "", place.secure, 0)] },
    notePage("已经全部删除", "你的对话、目标、待办、追踪和资料都删掉了。", "看演示"));
}

/** 真实版关着：带着身份的人、邀请链接和恢复页说清楚；其他人照旧看演示 */
export function createClosedHandler(options: { access: CloudAccess; demo: Handler; log?: (text: string) => void }): Handler {
  const { access, demo } = options;
  return async (req, res) => {
    const place = placeOf(req);
    // 说明页不用脚本；演示要的脚本和音效照旧给
    if (sendIcon(place.pathname, res)) return;
    if (place.pathname.startsWith("/assets/")) return demo(req, res);
    const code = INVITE.exec(place.pathname)?.[1];
    try {
      const visitor = place.token === null ? null : await access.byToken(hashToken(place.token));
      if (visitor !== null) {
        const why = visitor.state === "open" ? "closed" : visitor.state;
        return await endedVisit({ why, place, req, res, demo, remove: () => access.remove(visitor.id) });
      }
      if (code !== undefined) {
        const state = await access.invite(code);
        if (state === null) return send(res, 404, HTML, notePage("邀请链接不对", "请检查链接有没有复制完整，或者找发给你链接的人再要一份。", "看演示"));
        return sendInviteEnded(res, state === "open" ? "closed" : state);
      }
    } catch {
      options.log?.(JSON.stringify({ event: "page_unavailable", page: "closed" }));
      return send(res, 503, { ...HTML, "retry-after": "10" }, brokenPage(place));
    }
    if (place.pathname === "/recover" || place.pathname === "/recover/delete") return send(res, STATUS.closed, HTML, endedPage("closed", { recovery: true }));
    if (place.pathname === SEE_DEMO_PATH) return seeDemo(place, res);
    return demo(req, res);
  };
}

/** POST /recover/delete：只删恢复码对应的那一份，先确认。不看这个浏览器里现在是谁，只决定要不要留着它的 cookie */
export async function removeByRecovery(access: CloudAccess, body: string, remove: (id: string) => Promise<void>, place: Place, res: ServerResponse): Promise<void> {
  const fields = new URLSearchParams(body);
  const code = fields.get("code") ?? "";
  const found = TOKEN.test(code) ? await access.byRecovery(hashToken(code)) : null;
  if (found === null && TOKEN.test(code)) return send(res, 404, HTML, notePage("没有找到", "可能已经删掉了。"));
  if (found === null || found.state === "open") return send(res, 403, HTML, notePage("没有删除", "请重新输入恢复码再试。"));
  const other = await holdsOther(access, place, found.id);
  if (fields.get("sure") !== "1") return send(res, 200, HTML, recoverDeletePage(code, other));
  await remove(found.id);
  if (!other) return sendRemoved(res, place);
  send(res, 200, HTML, notePage("已经全部删除", "这个恢复码对应的内容都删掉了。这个浏览器里现在的那份没有动。", "回到看板"));
}

/** 这个浏览器里现在的是不是另一份 */
export async function holdsOther(access: CloudAccess, place: Place, id: string): Promise<boolean> {
  const current = place.token === null ? null : await access.byToken(hashToken(place.token));
  return current !== null && current.id !== id;
}

/** 口令认不出来：说明已经退出，不直接掉进演示。cookie 留着，下次打开还是这一页 */
export async function exitedVisit(place: Place, req: IncomingMessage, res: ServerResponse, demo: Handler): Promise<void> {
  if (place.pathname === SEE_DEMO_PATH) return seeDemo(place, res);
  // 旧标签页里又点了一次删除
  if (place.pathname === "/my-data/delete" && place.method === "POST") return send(res, 404, HTML, notePage("没有找到你的内容", "可能已经删掉了。"));
  if (readCookie(first(req.headers.cookie), SEE_DEMO_COOKIE) !== null) return demo(req, res);
  send(res, 403, HTML, exitedPage());
}
