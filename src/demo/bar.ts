import { addDays } from "./web.js";

/** 演示站每页顶部的说明条：只在演示站出现，不进产品页面和 copy.ts。 */

function monthDay(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${String(month ?? 1)}月${String(day ?? 1)}日`;
}

/** 演示步骤里的日期按这位访客开始演示的那天算：面试在 7 天后，二面再过 7 天 */
export function demoSteps(start: string): string[] {
  const interview = monthDay(addDays(start, 7));
  const second = monthDay(addDays(start, 14));
  return [
    "点右下角的 Lumi，说「在找工作，想这个月拿到 AI 产品经理的 offer。偏 Agent 和开发者平台，国内或海外都可以」，点「确认」",
    `说「${interview}上午 10 点去 OpenAI 面试」，点「加入待办」，看 Lumi 马上去查的第一次追踪`,
    "说「帮我给 HR 发封邮件」，看 Lumi 直说做不到",
    "说「OpenAI 下一届 DevDay 定了日期就告诉我」，点「开始追踪」",
    "打开「演示时钟」，点 4 次「快进 1 天」（看板还没有今天的早报时，再点「现在生成早报」）；回看板，点早报里 OpenAI 那条新闻，再点右下角的 Lumi 问「这条对我的面试有用吗」，点「写进速览」",
    "在演示时钟点「跳到下一个到点」，直到看板上 Lumi 说「有 1 件要你定」，看它冒出的泡泡（改期是模拟的）；速览写好了会安静地挂在面试待办下面",
    "点泡泡下面的「改日期」→「确定」（手机上先点开泡泡），再点进面试待办，看速览和追踪记录",
    `继续「跳到下一个到点」到面试当天，给面试打勾，在「怎么样了」里说「一面过了，二面${second}上午 10 点」，点「记下」`,
  ];
}

const STYLE = [
  // 固定在左下角、层级低于 Lumi 的对话面板和弹窗,不挡页面顶部的按钮
  ".lumi-demo-bar{position:fixed;left:12px;bottom:12px;z-index:5;max-width:min(560px,calc(100vw - 110px));display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;padding:8px 12px;border-radius:14px;background:rgba(29,27,22,.9);color:#f4efe6;font:12.5px/1.5 system-ui,-apple-system,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.18)}",
  ".lumi-demo-bar strong{font-weight:600}",
  ".lumi-demo-bar a,.lumi-demo-bar details.lumi-demo-steps>summary,.lumi-demo-bar form>button{color:#f2c879;font:inherit;cursor:pointer;text-decoration:underline;text-underline-offset:3px;background:none;border:0;padding:0}",
  ".lumi-demo-bar form{margin:0;display:inline}",
  ".lumi-demo-bar details{flex-basis:100%;order:-1}",
  ".lumi-demo-bar details:not([open]){flex-basis:auto;order:0}",
  ".lumi-demo-bar ol{margin:4px 0 6px;padding-left:18px;max-height:55vh;overflow:auto}",
  ".lumi-demo-bar li{margin:3px 0}",
  ".lumi-demo-bar .lumi-demo-note{color:#f2c879}",
  "body{padding-bottom:72px}",
].join("");

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderDemoBar(input: { start: string; restarted: boolean }): string {
  const steps = demoSteps(input.start)
    .map((step) => `<li>${escapeHtml(step)}</li>`)
    .join("");
  const note = input.restarted ? '<span class="lumi-demo-note">演示已重新开始（数据只保留 30 分钟）</span>' : "";
  return [
    `<style>${STYLE}</style>`,
    '<div class="lumi-demo-bar" role="note">',
    "<strong>Lumi 演示版</strong>",
    "<span>真实新闻和岗位 · 预设回答 · 改期是模拟的</span>",
    note,
    '<a href="/demo">演示时钟</a>',
    '<form method="post" action="/demo-restart"><button type="submit">重新开始</button></form>',
    `<details class="lumi-demo-steps"><summary>演示步骤</summary><ol>${steps}</ol></details>`,
    "</div>",
    // 有脚本时，说明条换成自动演示面板；没有脚本时说明条照旧
    `<script src="/demo-guide.js" data-start="${escapeHtml(input.start)}" data-restarted="${input.restarted ? "1" : "0"}" defer></script>`,
  ].join("");
}
