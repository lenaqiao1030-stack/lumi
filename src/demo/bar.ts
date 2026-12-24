/** 演示站每页左下角的说明:只在演示站出现,不进产品页面和 copy.ts。有脚本时换成自动播放的细条。 */

/** 自动播放的 7 段:名字和一句说明。脚本从页面上读,只在这里写一份 */
export const DEMO_SEGMENTS: readonly (readonly [name: string, line: string])[] = [
  ["心跳开屏", ""],
  ["早上好", "你没开口，它已经跑了一轮"],
  ["你来拍板", "懂你的安排，你点头才动"],
  ["AI 早报", "只看和你有关的"],
  ["交代一句", "说一句就行"],
  ["安静三天", "没事不出声"],
  ["回看", "省下的，比打扰的多"],
];

export const DEMO_NOTE: readonly string[] = [
  "真实的：5 条新闻、论文和它们的链接。到点追踪、早报、撞期、到期没做、改日期和撤销，都是 Lumi 本来就有的功能。",
  "模拟的：人物和安排、AI 开发者大会、线上分享、评审数据。Lumi 的回答是预设的，网页内容是事先存好的摘要。",
  "只在演示里有的：「关注方向」和「资料变了」。",
  "时间停在 2026年12月21日 那一周，三天是快进的。自动播放会替你点选和打勾；给访谈打勾后问的那句「怎么样了？」，它替你跳过了。",
];

const STYLE = [
  // 固定在左下角、层级低于 Lumi 的对话面板和弹窗,不挡页面顶部的按钮
  ".lumi-demo-bar{position:fixed;left:12px;bottom:12px;z-index:5;max-width:min(560px,calc(100vw - 110px));display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;padding:8px 14px;border-radius:18px;background:rgba(20,26,46,.92);color:#fff;font:12.5px/1.5 system-ui,-apple-system,sans-serif}",
  ".lumi-demo-bar strong{font-weight:600}",
  ".lumi-demo-bar a,.lumi-demo-bar summary,.lumi-demo-bar form>button{color:#c9b8ff;font:inherit;cursor:pointer;text-decoration:underline;text-underline-offset:3px;background:none;border:0;padding:0}",
  ".lumi-demo-bar details[open]{flex-basis:100%;order:-1}",
  ".lumi-demo-bar p,.lumi-demo-bar ol{margin:4px 0;color:#d6daee}",
  "body{padding-bottom:64px}",
  ".board-status{font-size:.9375rem}.board-status span{display:inline-block}",
  // 早报里的关注方向和标签
  ".topics{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:2px 0 8px}",
  ".topics .btn-secondary,.topics details:not(.menu):not(.hint)>summary{min-height:32px;padding:0 13px;border-radius:99px;font-size:13px;line-height:32px;color:var(--color-text);background:var(--color-surface-2);border:1px solid var(--color-rim)}",
  ".topics details:not(.menu):not(.hint)>summary::before{content:none}",
  ".topics .btn-secondary[aria-pressed=true]{background:var(--color-ai);border-color:var(--color-ai);color:#fff}",
  ".topics details[open]{flex-basis:100%;order:9}.topics details p{margin:6px 0 0;font-size:13px;color:var(--color-muted)}",
  ".topics>.muted{margin-left:auto;font-size:12px}",
  ".topics+.muted{margin:0 0 2px}",
  ".tag{display:inline-block;margin-left:8px;padding:0 8px;border-radius:99px;font-size:12px;line-height:20px;font-weight:400;color:var(--color-muted);background:var(--color-surface-2);white-space:nowrap}",
  ".tag.on{color:var(--color-ai)}",
  ".tag.mine{color:var(--color-ai);background:var(--color-brand-soft);font-weight:600}",
].join("");

/** 网站图标写在页面里,浏览器不用另外来要；和 public/icon.svg 是同一张 */
export const DEMO_ICON =
  '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 32 32%22%3E%3Cdefs%3E%3ClinearGradient id=%22a%22 x1=%22.1%22 y1=%22.2%22 x2=%22.9%22 y2=%22.85%22%3E%3Cstop offset=%220%22 stop-color=%22%235b7cff%22/%3E%3Cstop offset=%22.45%22 stop-color=%22%23a565ff%22/%3E%3Cstop offset=%22.8%22 stop-color=%22%23ff72ba%22/%3E%3Cstop offset=%221%22 stop-color=%22%23ffae7a%22/%3E%3C/linearGradient%3E%3CradialGradient id=%22b%22 cx=%22.36%22 cy=%22.3%22 r=%22.34%22%3E%3Cstop offset=%220%22 stop-color=%22%23fff%22/%3E%3Cstop offset=%22.35%22 stop-color=%22%23fff%22 stop-opacity=%22.85%22/%3E%3Cstop offset=%221%22 stop-color=%22%23fff%22 stop-opacity=%220%22/%3E%3C/radialGradient%3E%3C/defs%3E%3Ccircle cx=%2216%22 cy=%2216%22 r=%2215%22 fill=%22url(%23a)%22/%3E%3Ccircle cx=%2216%22 cy=%2216%22 r=%2215%22 fill=%22url(%23b)%22/%3E%3C/svg%3E">';

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderDemoBar(input: { start: string; restarted: boolean }): string {
  const steps = DEMO_SEGMENTS.map(([name, line]) => `<li data-line="${escapeHtml(line)}">${escapeHtml(name)}</li>`).join("");
  const note = input.restarted ? '<span class="lumi-demo-note">演示已重新开始（数据只保留 30 分钟）</span>' : "";
  return [
    `<style>${STYLE}</style>`,
    '<div class="lumi-demo-bar" role="note">',
    "<strong>Lumi 演示版</strong>",
    note,
    '<a href="/demo">演示时钟</a>',
    '<form method="post" action="/demo-restart"><button type="submit">重新开始</button></form>',
    `<details class="lumi-demo-real"><summary>真实和模拟</summary>${DEMO_NOTE.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}</details>`,
    `<ol class="lumi-demo-steps" hidden>${steps}</ol>`,
    "</div>",
    `<script src="/demo-guide.js" data-start="${escapeHtml(input.start)}" data-restarted="${input.restarted ? "1" : "0"}" defer></script>`,
  ].join("");
}
