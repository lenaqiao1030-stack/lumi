import { randomBytes } from "node:crypto";
import { ICON_LINKS } from "../page/icon.js";
import { escapeHtml } from "../page/render.js";
import { sentToModels } from "../server/copy.js";
import { themeCss } from "../server/theme.js";
import type { UsageStatus } from "./db.js";
import { qrSvg } from "./qr.js";

/** 真实版自己的几页：邀请、恢复码、不能说话时的说明、删除数据，以及每页左下角的说明条。不改产品页面。 */

function page(title: string, body: string, script = ""): string {
  const nonce = randomBytes(16).toString("base64");
  const allow = script === "" ? "" : ` script-src 'nonce-${nonce}';`;
  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'unsafe-inline';${allow} form-action 'self'">`,
    '<meta name="robots" content="noindex"><meta name="referrer" content="same-origin">',
    `<title>${escapeHtml(title)}</title>${ICON_LINKS}<style>${themeCss()}main section>form,main section>h2,section>p:has(.btn-primary,.btn-secondary){margin-block:20px 12px}main .acts{display:flex;flex-wrap:wrap;gap:12px;margin-block:20px 12px}main .acts form{margin:0}main .acts form:has(label){display:block;flex:1 1 100%}main .acts :is(a,button),main label input{min-height:44px;box-sizing:border-box}main label input{display:block;width:100%;max-width:34rem;margin-block:6px 14px}@media (max-width:30rem){main .acts{flex-direction:column;align-items:stretch}main .acts :is(a,button){width:100%}}</style></head>`,
    '<body data-page="hidden"><div class="sky" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>',
    // 说明页可能开在对话小窗里：链接都回到整页
    `<header><a class="brand" href="/" target="_top">Lumi</a></header><main><section>${body}</section></main>`,
    script === "" ? "" : `<script nonce="${nonce}">${script}</script>`,
    "</body></html>",
  ].join("");
}

const RECOVER_LINK = '<a class="btn-secondary" href="/recover" target="_top">用恢复码继续</a>';
const DEMO_LINK = '<a class="btn-secondary" href="/see-demo" target="_top">看演示</a>';

const BOARD_LINK = '<a class="btn-secondary" href="/" target="_top">回到看板</a>';

/** modelNames：说的话会发给哪几家的模型 */
export function invitePage(modelNames: readonly string[] = []): string {
  return page("Lumi 邀请", [
    "<h1>你收到了 Lumi 的邀请</h1>",
    "<p>说出你想做成的事。Lumi 替你查资料、盯变化，要你决定时才来找你。</p>",
    "<p>它会真的去查网页：答一句话大约十秒，第一次查资料不到一分钟。</p>",
    `<div class="acts"><form method="post"><button class="btn-primary" type="submit">开始使用</button></form>${RECOVER_LINK}</div>`,
    '<p class="muted">已经用过、换了手机或浏览器？用恢复码继续，内容都在。</p>',
    '<p><a href="/">先看演示</a>（约 95 秒）</p>',
    "<h2>会存下什么</h2>",
    "<ul><li>你说的话、待办和查到的资料会存下来，别人看不到，开发者维护时可能看到。</li>",
    `<li>${escapeHtml(sentToModels(modelNames))}，要查的事会发给搜索服务。别写身份证号和密码。</li>`,
    "<li>30 天没有打开就自动删除，你也可以随时自己删。</li></ul>",
  ].join(""));
}

/** 邀请已经有人领了：多半是本人换了浏览器 */
export function inviteFullPage(): string {
  return page("邀请已经用过了", [
    "<h1>这份邀请已经在别的浏览器里用过了</h1>",
    "<p>如果是你自己用的，用恢复码就能在这里接着用。原来的浏览器还开着的话，也可以去那边的「关于 Lumi」里拿恢复码。</p>",
    `<div class="acts">${RECOVER_LINK.replace("btn-secondary", "btn-primary")}</div>`,
    "<p>没有恢复码？请找发给你链接的人再要一份邀请。</p>",
  ].join(""));
}

export function notePage(title: string, text: string, back = "← 看板"): string {
  return page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p><p><a href="/" target="_top">${escapeHtml(back)}</a></p>`);
}

type Ended = "expired" | "disabled" | "closed";

/** 用过的人：为什么打不开、内容还在、两个出口。recovery：正要用恢复码，还没认出是谁 */
export function endedPage(why: Ended, how: { recovery?: boolean } = {}): string {
  const title = { expired: "你的试用到期了", disabled: "你的试用已经停用", closed: "Lumi 暂时关着" }[why];
  const text = {
    expired: "你的内容还在，没有删。想接着用，请找发给你链接的人。",
    disabled: "你的内容还在，没有删。想接着用，请找发给你链接的人。",
    closed: "你的内容还在，没有删。等重新打开，就能接着用。",
  }[why];
  if (how.recovery === true) return page(title, `<h1>${title}</h1><p>现在还不能用恢复码继续。请把恢复码留好，等重新打开再来。</p><div class="acts">${DEMO_LINK}</div>`);
  return page(title, `<h1>${title}</h1><p>${text}</p><p>距最后一次使用满 30 天会自动删除。</p><div class="acts">${DEMO_LINK}<a class="btn-danger" href="/my-data/delete" target="_top">删除我的数据</a></div>`);
}

/** 口令认不出来了：多半是用恢复码换到了别处 */
export function exitedPage(): string {
  return page("这个浏览器已经退出", [
    "<h1>这个浏览器已经退出</h1>",
    "<p>你的 Lumi 可能已经换到别的手机或浏览器，请去那边继续。想回到这里用，就用恢复码继续。</p>",
    `<div class="acts">${RECOVER_LINK.replace("btn-secondary", "btn-primary")}${DEMO_LINK}</div>`,
  ].join(""));
}

/** 恢复码对得上，但那份试用到期或停用了；还能凭恢复码删。other：这个浏览器里现在是另一份 */
export function recoverEndedPage(why: "expired" | "disabled", code: string, other: boolean): string {
  const title = why === "expired" ? "这份试用到期了" : "这份试用已经停用";
  return page(title, [
    `<h1>${title}</h1><p>这个恢复码对应的内容还在，没有删。想接着用，请找发给你链接的人。</p>`,
    `<div class="acts">${other ? BOARD_LINK : DEMO_LINK}<form method="post" action="/recover/delete"><input type="hidden" name="code" value="${escapeHtml(code)}"><button class="btn-danger" type="submit">删除这份内容</button></form></div>`,
  ].join(""));
}

/** 没用过的人打开这样的邀请 */
export function inviteEndedPage(why: Ended): string {
  const title = { expired: "这份邀请到期了", disabled: "这份邀请已经停用", closed: "Lumi 暂时关着" }[why];
  const text = why === "closed" ? "你的邀请还留着，等重新打开，再点这个链接就行。" : "请找发给你链接的人再要一份。";
  return page(title, `<h1>${title}</h1><p>${text}</p><div class="acts">${DEMO_LINK}</div>`);
}

type Availability = Pick<UsageStatus, "state" | "tomorrow" | "guard" | "tooManyFailures">;

/** 我们这边出错了。删到一半出错，删没删成说不准 */
export function brokenPage(place: { method: string; pathname: string }): string {
  return place.method === "POST" && place.pathname.endsWith("/delete")
    ? notePage("不确定删掉没有", "Lumi 这边出了点问题，请重新打开看看。内容还在的话，再删一次。")
    : notePage("暂时打不开", "Lumi 这边出了点问题，你的数据没有丢。请过一会儿再试。");
}

/** 现在不能说话时的说明；看板照常能用 */
export function quotaPage(status: Availability): string {
  const rest = "这句没有算进句数。看板上的待办和资料照常能看、能改。";
  if (status.guard !== undefined) return notePage("Lumi 暂时停用了", "Lumi 暂时停用了，我们在处理。看板上的待办和资料照常能看、能改。");
  if (status.state === "unknown") return notePage("现在说不了话", `过一会儿再试。${rest}`);
  if (status.tooManyFailures === true) return notePage("今天连不上的次数太多", `明天再来。${rest}`);
  if (status.tomorrow === true) return notePage(status.state === "visitor" ? "今天先聊到这里" : "今天来的人有点多", `明天可以接着说。${rest}`);
  return notePage("这次试用聊到这里了", rest);
}

export function deletePage(): string {
  return page("删除我的数据", [
    "<h1>删除我的数据</h1>",
    "<p>你的对话、目标、待办、追踪和资料会全部删除，不能恢复。</p>",
    '<div class="acts"><form method="post"><button class="btn-danger" type="submit">全部删除</button></form><a class="btn-secondary" href="/">不删，返回</a></div>',
  ].join(""));
}

/** 凭恢复码删之前的确认。other：这个浏览器里现在是另一份，不会动它 */
export function recoverDeletePage(code: string, other: boolean): string {
  return page("删除这个恢复码对应的内容", [
    "<h1>删除这个恢复码对应的内容</h1>",
    `<p>那一份的对话、目标、待办、追踪和资料会全部删除，不能恢复。${other ? "这个浏览器里现在的那份不受影响。" : ""}</p>`,
    `<div class="acts"><form method="post" action="/recover/delete"><input type="hidden" name="code" value="${escapeHtml(code)}"><input type="hidden" name="sure" value="1"><button class="btn-danger" type="submit">全部删除</button></form><a class="btn-secondary" href="/">不删，返回</a></div>`,
  ].join(""));
}

const COPY_SCRIPT = [
  'const said=document.querySelector("#said");',
  'const copy=(button,from,done,failed)=>document.querySelector(button).addEventListener("click",async()=>{const el=document.querySelector(from);',
  "try{await navigator.clipboard.writeText(el.textContent);said.textContent=done}",
  "catch{el.hidden=false;getSelection().selectAllChildren(el);said.textContent=failed}});",
  'copy("#copy","#code","恢复码已复制","没复制成功，恢复码已选中，请自己复制");',
  'copy("#copy-link","#link","链接已复制","没复制成功，链接已选中，请自己复制");',
].join("");

const QR_STYLE = "<style>.qr{display:block;width:min(13.5rem,100%);height:auto;border-radius:12px;margin-block:12px}#code,#link{user-select:all;overflow-wrap:anywhere}</style>";

/** 恢复码放在 # 后面：浏览器不会把这一段发给服务器，日志里也不会有 */
export function recoverLink(origin: string, code: string): string {
  return `${origin}/recover#${code}`;
}

export function recoveryCodePage(code: string, origin: string): string {
  const link = recoverLink(origin, code);
  const qr = qrSvg(link, "在手机上打开的二维码");
  return page("保存恢复码", [
    QR_STYLE,
    "<h1>先保存恢复码</h1>",
    "<p>换手机或浏览器时用它接着用，内容都在。它只显示这一次。</p>",
    `<p><code id="code">${escapeHtml(code)}</code></p>`,
    '<div class="acts"><button id="copy" class="btn-secondary" type="button">复制恢复码</button></div>',
    "<h2>在手机上打开</h2>",
    `<p>${qr === null ? "把链接发到手机上打开" : "用手机相机扫一扫，或者把链接发到手机上打开"}，再点「继续」。手机上继续以后，这个浏览器会退出。</p>`,
    qr ?? "",
    `<p id="link" hidden>${escapeHtml(link)}</p>`,
    '<div class="acts"><button id="copy-link" class="btn-secondary" type="button">复制链接</button></div><p id="said" role="status"></p>',
    "<p>没存或者丢了，就在这个浏览器的「关于 Lumi」里拿一份新的。拿到恢复码、链接或二维码的人都能打开你的数据，别发给别人。</p>",
    '<div class="acts"><a class="btn-primary" href="/">我已保存，进入 Lumi</a></div>',
  ].join(""), COPY_SCRIPT);
}

/** 从二维码或链接进来：把 # 后面的恢复码填好，再从地址栏里拿掉 */
const FILL_SCRIPT = [
  "const fill=()=>{const code=location.hash.slice(1).toLowerCase();if(!/^[a-f0-9]{64}$/.test(code))return;",
  'document.querySelector("input[name=code]").value=code;document.querySelector("#filled").hidden=false;',
  'history.replaceState(null,"",location.pathname)};fill();addEventListener("hashchange",fill);',
].join("");

/** replacing：这个浏览器里正有一份能用的 */
export function recoverPage(replacing: boolean, error = ""): string {
  return page("用恢复码继续", [
    "<h1>用恢复码继续</h1>",
    "<p>填上你保存的恢复码，就在这里接着用，内容都在。原来的浏览器会退出。</p>",
    replacing ? "<p>这个浏览器里现在的那份会换掉，要留着就先去「关于 Lumi」里拿它的恢复码。</p>" : "",
    error.length === 0 ? "" : `<p role="alert">${escapeHtml(error)}</p>`,
    '<p id="filled" role="status" hidden>恢复码已经填好，点「继续」就行。</p>',
    '<div class="acts"><form method="post" action="/recover"><label>恢复码 <input name="code" autocomplete="off" autocapitalize="none" spellcheck="false" required></label><button class="btn-primary" type="submit">继续</button></form></div>',
    "<p>没有恢复码？在原来的浏览器里打开「关于 Lumi」，可以拿一份新的。</p>",
    '<p><a href="/">返回</a></p>',
  ].join(""), FILL_SCRIPT);
}

const BAR_STYLE = [
  ".lumi-cloud-bar{position:fixed;left:12px;bottom:12px;z-index:5;display:flex;flex-wrap:wrap;gap:2px 12px;max-width:calc(100vw - 130px);padding:6px 12px;border-radius:14px;background:rgba(255,255,255,.94);color:#4a5068;font:12.5px/1.6 system-ui,-apple-system,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.1)}",
  ".lumi-cloud-bar a{color:#5a45d6}",
  "html.embed .lumi-cloud-bar{display:none}",
  "body{padding-bottom:64px}",
  ".news-list li>p.news-for{width:fit-content;max-width:100%;margin:0 0 .3rem;padding:.05rem .55rem;border-radius:999px;background:#eeebff;color:#4a37c0}",
  // 窄屏不浮着：跟在正文最后，不挡看板；宽度和主题里的手机样式一致。右边留给光泡，不然最后一行点不到
  "@media (max-width:54rem){body{padding-bottom:0}.lumi-cloud-bar{position:static;max-width:none;margin:0 8.5rem 1.5rem 1rem;background:none;box-shadow:none}}",
].join("");

export function cloudBar(left: number, status: Availability, storage: "saved" | "saving" | "conflict"): string {
  const talk = status.guard !== undefined ? "暂时停用了，我们在处理" : status.state === "available" || status.state === "background"
    ? `还能说 ${String(left)} 句`
    : status.state === "unknown"
      ? "现在说不了话，稍后再试"
      : status.tooManyFailures === true
        ? "今天连不上的次数太多，明天再来"
      : status.tomorrow === true
        ? `今天先聊到这里，明天还能说 ${String(left)} 句`
        : "这次试用聊到这里了";
  const save = storage === "saved" ? "已保存" : storage === "saving" ? "正在保存" : "没存上，请重新打开";
  return `<style>${BAR_STYLE}</style><div class="lumi-cloud-bar" role="note"><span>真实试用 · ${talk} · ${save}</span><a href="/my-data/delete">删除我的数据</a></div>`;
}
