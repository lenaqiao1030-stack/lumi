import { escapeHtml } from "../page/render.js";
import { themeCss } from "../server/theme.js";

/** 真实版自己的几页：邀请、额度用完、删除数据，以及每页左下角的说明条。不改产品页面。 */

function page(title: string, body: string): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'\">",
    '<meta name="robots" content="noindex"><meta name="referrer" content="same-origin">',
    `<title>${escapeHtml(title)}</title><style>${themeCss()}</style></head>`,
    '<body data-page="hidden"><div class="sky" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>',
    `<header><a class="brand" href="/">Lumi</a></header><main><section>${body}</section></main></body></html>`,
  ].join("");
}

export function invitePage(messages: string): string {
  return page("Lumi 邀请", [
    "<h1>你收到了 Lumi 的邀请</h1>",
    "<p>Lumi 是一个私人助理。你说出想做成的事，它替你盯着变化、整理资料，要你拍板时才来找你。</p>",
    "<p>这里是真实可用的版本：会真的去查网页，再给你回答。说一句话大约要等半分钟，第一次查资料要一两分钟。</p>",
    "<h2>开始之前</h2>",
    `<ul><li>${escapeHtml(messages)}</li>`,
    "<li>你说的话、待办和 Lumi 整理的资料会存下来，只有你这个浏览器能看到；Lumi 的开发者维护系统时也可能看到。</li>",
    "<li>你说的话会发给模型和搜索服务处理。请不要写身份证号、密码这类信息。</li>",
    "<li>30 天没有打开就自动删除，你也可以随时自己删除。</li></ul>",
    '<form method="post"><button class="btn-primary" type="submit">开始使用</button></form>',
    '<p><a href="/">先看 90 秒演示</a></p>',
  ].join(""));
}

export function notePage(title: string, text: string): string {
  return page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p><p><a href="/">← 看板</a></p>`);
}

export function deletePage(): string {
  return page("删除我的数据", [
    "<h1>删除我的数据</h1>",
    "<p>你的对话、目标、待办、追踪和资料会全部删除，不能恢复。</p>",
    '<form method="post"><button class="btn-danger" type="submit">全部删除</button></form>',
    '<p><a href="/">不删，回到看板</a></p>',
  ].join(""));
}

const BAR_STYLE = [
  ".lumi-cloud-bar{position:fixed;left:12px;bottom:12px;z-index:5;display:flex;flex-wrap:wrap;gap:2px 12px;max-width:calc(100vw - 130px);padding:6px 12px;border-radius:14px;background:rgba(255,255,255,.78);color:#4a5068;font:12.5px/1.6 system-ui,-apple-system,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.1)}",
  ".lumi-cloud-bar a{color:#5a45d6}",
  "html.embed .lumi-cloud-bar{display:none}",
  "body{padding-bottom:64px}",
  "@media (max-width:54rem){html:not(.embed) main>form:has(textarea){bottom:58px!important}}",
].join("");

export function cloudBar(left: number): string {
  return `<style>${BAR_STYLE}</style><div class="lumi-cloud-bar" role="note"><span>体验版 · 还能说 ${String(left)} 句</span><a href="/my-data/delete">删除我的数据</a></div>`;
}
