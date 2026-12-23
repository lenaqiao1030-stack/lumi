import { addDays } from "./web.js";

/** 演示站每页顶部的说明条：只在演示站出现，不进产品页面和 copy.ts。 */

function monthDay(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${String(month ?? 1)}月${String(day ?? 1)}日`;
}

/** 演示步骤里的日期按这位访客开始演示的那天算：报名截止在 9 天后，大会在 30 天后 */
export function demoSteps(start: string): string[] {
  const signup = monthDay(addDays(start, 9));
  const event = monthDay(addDays(start, 30));
  return [
    "点右下角的 Lumi，说「想在下个月底前给我的 AI 助手加上记忆功能，用户最担心它记错了改不掉」，点「确认」",
    "说「Anthropic 有关于记忆的新论文就告诉我」，点「开始追踪」，看 Lumi 马上去查的第一次追踪",
    `说「${signup}前要报名 AI 开发者大会」，点「加入待办」（大会是模拟的）`,
    "打开「演示时钟」，点「跳到下一个到点」，直到看板的目标下面出现「已备好 · 清单」，点「查看」看论文清单",
    "在演示时钟点 3 次「快进 1 天」，再打开「追踪」，展开追踪记录：没有新论文的日子只留记录，不提醒",
    "回看板（没有今天的早报时，先在演示时钟点「现在生成早报」），点早报里 OpenAI 那条新闻，再点右下角的 Lumi 说「这条能用到我的产品里吗？能的话记一件待办」，点「加入待办」",
    "在演示时钟点「跳到下一个到点」，直到 Lumi 冒出泡泡：报名截止提前了两天（模拟）。点「改日期」→「确定」（手机上先点开泡泡）",
    `继续「跳到下一个到点」到截止当天，给报名打勾，在「怎么样了」里说「报名成功，大会${event}上午 9 点开始」，点「记下」`,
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
    "<span>真实新闻和论文 · 预设回答 · 大会是模拟的</span>",
    note,
    '<a href="/demo">演示时钟</a>',
    '<form method="post" action="/demo-restart"><button type="submit">重新开始</button></form>',
    `<details class="lumi-demo-steps"><summary>演示步骤</summary><ol>${steps}</ol></details>`,
    "</div>",
    // 有脚本时，说明条换成自动演示面板；没有脚本时说明条照旧
    `<script src="/demo-guide.js" data-start="${escapeHtml(input.start)}" data-restarted="${input.restarted ? "1" : "0"}" defer></script>`,
  ].join("");
}
