import { randomBytes } from "node:crypto";
import { escapeHtml } from "../page/render.js";
import { themeCss } from "../server/theme.js";
import type { UsageStatus } from "./db.js";

/** 真实版自己的几页：邀请、恢复码、不能说话时的说明、删除数据，以及每页左下角的说明条。不改产品页面。 */

function page(title: string, body: string, script = ""): string {
  const nonce = randomBytes(16).toString("base64");
  const allow = script === "" ? "" : ` script-src 'nonce-${nonce}';`;
  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';${allow} form-action 'self'">`,
    '<meta name="robots" content="noindex"><meta name="referrer" content="same-origin">',
    `<title>${escapeHtml(title)}</title><style>${themeCss()}main section>form,main section>h2,section>p:has(.btn-primary,.btn-secondary){margin-block:20px 12px}</style></head>`,
    '<body data-page="hidden"><div class="sky" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>',
    // 说明页可能开在对话小窗里：链接都回到整页
    `<header><a class="brand" href="/" target="_top">Lumi</a></header><main><section>${body}</section></main>`,
    script === "" ? "" : `<script nonce="${nonce}">${script}</script>`,
    "</body></html>",
  ].join("");
}

export function invitePage(): string {
  return page("Lumi 邀请", [
    "<h1>你收到了 Lumi 的邀请</h1>",
    "<p>说出你想做成的事。Lumi 替你查资料、盯变化，要你决定时才来找你。</p>",
    "<p>它会真的去查网页：答一句话大约十秒，第一次查资料不到一分钟。</p>",
    '<form method="post"><button class="btn-primary" type="submit">开始使用</button></form>',
    '<p><a href="/">先看演示</a>（约 95 秒）</p>',
    "<h2>会存下什么</h2>",
    "<ul><li>你说的话、待办和查到的资料会存下来，别的访客看不到。开发者维护时可能看到。</li>",
    "<li>你说的话会发给 AI 和搜索服务。别写身份证号和密码。</li>",
    "<li>30 天没有打开就自动删除，你也可以随时自己删。</li></ul>",
  ].join(""));
}

export function notePage(title: string, text: string): string {
  return page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p><p><a href="/" target="_top">← 看板</a></p>`);
}

type Availability = Pick<UsageStatus, "state" | "tomorrow">;

/** 现在不能说话时的说明；看板照常能用 */
export function quotaPage(status: Availability): string {
  const rest = "这句没有算进句数。看板上的待办和资料照常能看、能改。";
  if (status.state === "unknown") return notePage("现在说不了话", `过一会儿再试。${rest}`);
  if (status.tomorrow === true) return notePage(status.state === "visitor" ? "今天先聊到这里" : "今天来的人有点多", `明天可以接着说。${rest}`);
  return notePage("这次试用聊到这里了", rest);
}

export function deletePage(): string {
  return page("删除我的数据", [
    "<h1>删除我的数据</h1>",
    "<p>你的对话、目标、待办、追踪和资料会全部删除，不能恢复。</p>",
    '<form method="post"><button class="btn-danger" type="submit">全部删除</button></form>',
    '<p><a href="/">不删，回到看板</a></p>',
  ].join(""));
}

const COPY_SCRIPT = [
  'const code=document.querySelector("#code"),said=document.querySelector("#said");',
  'document.querySelector("#copy").addEventListener("click",async()=>{',
  'try{await navigator.clipboard.writeText(code.textContent);said.textContent="已复制"}',
  'catch{getSelection().selectAllChildren(code);said.textContent="没复制成功，恢复码已选中，请自己复制"}});',
].join("");

export function recoveryCodePage(code: string): string {
  return page("保存恢复码", [
    "<h1>先保存恢复码</h1>",
    "<p>换浏览器，或清掉浏览器数据后，用它接着用这份 Lumi。它只显示这一次。</p>",
    `<p><code id="code" style="user-select:all;overflow-wrap:anywhere">${escapeHtml(code)}</code></p>`,
    '<p><button id="copy" class="btn-secondary" type="button">复制恢复码</button> <span id="said" role="status"></span></p>',
    "<p>丢了的话，这个浏览器还能接着用；换了浏览器就找不回来，我们也查不到。拿到它的人能打开你的数据，别发给别人。</p>",
    '<p><a class="btn-primary" href="/">我已保存，进入 Lumi</a></p>',
  ].join(""), COPY_SCRIPT);
}

export function recoverPage(error = ""): string {
  return page("恢复 Lumi", [
    "<h1>恢复我的 Lumi</h1>",
    "<p>输入你保存的恢复码。成功后在这里接着用，原来的浏览器会退出。</p>",
    error.length === 0 ? "" : `<p role="alert">${escapeHtml(error)}</p>`,
    '<form method="post" action="/recover"><label>恢复码 <input name="code" autocomplete="off" required></label><button class="btn-primary" type="submit">恢复</button></form>',
    '<p><a href="/">返回</a></p>',
  ].join(""));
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
  const talk = status.state === "available" || status.state === "background"
    ? `还能说 ${String(left)} 句`
    : status.state === "unknown"
      ? "现在说不了话，稍后再试"
      : status.tomorrow === true
        ? `今天先聊到这里，明天还能说 ${String(left)} 句`
        : "这次试用聊到这里了";
  const save = storage === "saved" ? "已保存" : storage === "saving" ? "正在保存" : "没存上，请重新打开";
  return `<style>${BAR_STYLE}</style><div class="lumi-cloud-bar" role="note"><span>真实试用 · ${talk} · ${save}</span><a href="/my-data/delete">删除我的数据</a></div>`;
}
