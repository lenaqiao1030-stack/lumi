import { escapeHtml, renderReportSection } from "../page/render.js";
import type { Report } from "../schemas/index.js";

const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'";

const STYLE = `
:root { color-scheme: light dark; --bg: #f7f4ef; --text: #1f1a17; --muted: #5c534c; --line: #e4ddd4; --lead: #9a3412; --link: #1d4ed8; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #171412; --text: #f5f1ea; --muted: #b7aea6; --line: #3a332e; --lead: #fdba74; --link: #93c5fd; }
}
body { margin: 0; background: var(--bg); color: var(--text); font: 18px/1.7 "Songti SC", "Noto Serif CJK SC", "Times New Roman", serif; }
main { max-width: 680px; margin: 0 auto; padding: 28px 20px 64px; }
a { color: var(--link); }
nav { display: flex; gap: 16px; margin-bottom: 24px; }
nav a { color: inherit; }
h1 { font-size: 1.8rem; }
.banner { padding: 12px 0; border-bottom: 1px solid var(--line); }
button { font: inherit; padding: 8px 16px; }
.summary { font-size: 1.25rem; }
.card { margin: 28px 0; padding-left: 16px; }
.card-lead { border-left: 4px solid var(--lead); }
.tier, .attribution, .boundary, .muted, .label-plain { color: var(--muted); }
.lumi-dot { display: inline-block; width: 0.5em; height: 0.5em; border-radius: 50%; background: var(--lead); vertical-align: middle; }
.label-soon, .label-overdue, .menu-item-danger { color: var(--lead); }
.todo-head { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; }
.backdrop { position: fixed; inset: 0; }
[role="dialog"] { position: fixed; top: 12vh; left: 1rem; right: 1rem; max-width: 36rem; margin: 0 auto; background: var(--bg); border: 1px solid var(--line); padding: 1rem; }
.toast { position: fixed; bottom: 1rem; left: 1rem; right: 1rem; background: var(--bg); border: 1px solid var(--line); padding: 0.5rem 1rem; }
`.trim();

const ABOUT_PARAS = [
  "Lumi 是每天早上给你开晨会的私人助理:先告诉你今天该知道什么,再汇报替你跟进的事有了什么进展,最后把需要你拍板的事摆到你面前。",
  "它按一直在线的 Agent 的五个部件搭建:",
];

const ABOUT_ITEMS = [
  "事件收件箱管可靠:你的每个操作和每次到点都先变成一条事件,一次只处理一件,不丢不乱",
  "定时器管主动:到点就回头看,不用你记着",
  "记忆管关系:只记查不到的事,每条都有来源,你看得见、改得了",
  "治理管信任:先复述再执行,读网页的部分没有任何写入能力",
  "发件箱管注意力:没变化不打扰,有进展并进晨会,真正紧急才单独提醒",
];

const ABOUT_TAIL = "这个版本是 2026 年 12 月的演示版,只在你的电脑上运行。";

function layout(title: string, body: string, refresh: boolean): string {
  const refreshMeta = refresh ? '<meta http-equiv="refresh" content="15">' : "";
  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    refreshMeta,
    `<title>${escapeHtml(title)}</title>`,
    `<style>${STYLE}</style>`,
    "</head>",
    "<body>",
    "<main>",
    "<nav>",
    '<a href="/">晨会</a>',
    '<a href="/briefings">往期</a>',
    '<a href="/about">关于</a>',
    "</nav>",
    body,
    "</main>",
    "</body>",
    "</html>",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}

export function formatLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function generateForm(csrfToken: string): string {
  return [
    '<form method="post" action="/briefings/generate">',
    `<input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">`,
    '<button type="submit">生成今天的晨会</button>',
    "</form>",
  ].join("");
}

function newsColumn(report: Report | null, failed: boolean): string {
  if (failed || report === null) {
    return "<h2>今天你该知道的</h2><p>新闻生成失败</p>";
  }
  return `<h2>今天你该知道的</h2>${renderReportSection(report)}`;
}

export function renderDocument(title: string, body: string): string {
  return layout(title, body, false);
}

export function renderHomePage(input: {
  csrfToken: string;
  running: boolean;
  startedAt: string | null;
  date: string | null;
  report: Report | null;
  failed: boolean;
  empty: boolean;
  todosHtml?: string;
}): string {
  const parts: string[] = [];
  if (input.running) {
    const when = input.startedAt === null ? "" : formatLocal(input.startedAt);
    const suffix = when.length > 0 ? when : "";
    parts.push(`<p class="banner">晨会生成中,约需 7 分钟,开始于 ${escapeHtml(suffix)}</p>`);
  }
  if (input.empty) parts.push("<p>还没有晨会</p>");
  else parts.push(`<h1>晨会 · ${escapeHtml(input.date ?? "")}</h1>`, newsColumn(input.report, input.failed));
  if (input.todosHtml !== undefined && input.todosHtml.length > 0) parts.push(input.todosHtml);
  if (!input.running) parts.push(generateForm(input.csrfToken));
  const title = input.date === null ? "晨会" : `晨会 · ${input.date}`;
  return layout(title, parts.join(""), input.running);
}

export function renderBriefingList(items: readonly { id: string; date: string; createdAt: string }[]): string {
  const body =
    items.length === 0
      ? "<h1>往期</h1><p>还没有晨会</p>"
      : `<h1>往期</h1><ul>${items
          .map((item) => {
            const label = `${item.date} · ${formatLocal(item.createdAt)}`;
            return `<li><a href="/briefings/${escapeHtml(item.id)}">${escapeHtml(label)}</a></li>`;
          })
          .join("")}</ul>`;
  return layout("往期", body, false);
}

export function renderBriefingDetail(input: {
  date: string;
  report: Report | null;
  failed: boolean;
}): string {
  const body = [`<h1>晨会 · ${escapeHtml(input.date)}</h1>`, newsColumn(input.report, input.failed)].join("");
  return layout(`晨会 · ${input.date}`, body, false);
}

export function renderAboutPage(): string {
  const items = ABOUT_ITEMS.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  const paras = ABOUT_PARAS.map((para) => `<p>${escapeHtml(para)}</p>`).join("");
  const body = `<h1>关于 Lumi</h1>${paras}<ul>${items}</ul><p>${escapeHtml(ABOUT_TAIL)}</p>`;
  return layout("关于 Lumi", body, false);
}

export function renderStatusPage(title: string, message: string): string {
  return layout(title, `<p>${escapeHtml(message)}</p>`, false);
}
