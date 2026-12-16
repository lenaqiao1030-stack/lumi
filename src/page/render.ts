import type { Card, Report, Source } from "../schemas/index.js";

export const ATTRIBUTION_LABEL = {
  confirmed: "已确认",
  reported: "据报道",
  unverified: "未证实",
} as const satisfies Record<Card["attribution"], string>;

const PAGE_STYLE = `
:root {
  color-scheme: light dark;
  --bg: #f7f4ef;
  --text: #1f1a17;
  --muted: #5c534c;
  --line: #e4ddd4;
  --lead: #9a3412;
  --link: #1d4ed8;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #171412;
    --text: #f5f1ea;
    --muted: #b7aea6;
    --line: #3a332e;
    --lead: #fdba74;
    --link: #93c5fd;
  }
}
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font: 18px/1.7 "Songti SC", "Noto Serif CJK SC", "Times New Roman", serif;
}
main { max-width: 680px; margin: 0 auto; padding: 28px 20px 64px; }
a { color: var(--link); }
header {
  display: flex;
  gap: 12px;
  align-items: baseline;
  border-bottom: 1px solid var(--line);
  padding-bottom: 12px;
}
header p { margin: 0; }
.domain { color: var(--muted); }
header p:last-child { margin-left: auto; }
.summary { font-size: 1.25rem; }
.card { margin: 28px 0; padding-left: 16px; }
.card-lead { border-left: 4px solid var(--lead); }
.card-lead h2 { font-size: 1.7rem; }
.card-brief h2 { font-size: 1.15rem; }
.tier { margin: 0; font-size: 0.8rem; letter-spacing: 0.12em; color: var(--muted); }
.card-lead .tier { color: var(--lead); font-weight: 700; }
.attribution, .boundary { color: var(--muted); }
h3 { font-size: 1rem; margin: 1rem 0 0; }
.task { margin: 0.2rem 0; }
h1, h2, p, li { overflow-wrap: anywhere; }
footer {
  margin-top: 40px;
  color: var(--muted);
  border-top: 1px solid var(--line);
  padding-top: 16px;
}
`.trim();

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isRealDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function documentPage(title: string, body: string): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    `<title>${escapeHtml(title)}</title>`,
    `<style>${PAGE_STYLE}</style>`,
    "</head>",
    "<body>",
    "<main>",
    body,
    "</main>",
    "</body>",
    "</html>",
  ].join("\n");
}

function sourceById(sources: readonly Source[]): Map<string, Source> {
  return new Map(sources.map((source) => [source.id, source]));
}

function renderLink(url: string, text: string): string {
  return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`;
}

function renderInline(text: string, sources: ReadonlyMap<string, Source>): string {
  const pattern = /\[(s\d+)\]/g;
  let html = "";
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index;
    const id = match[1];
    if (index === undefined || id === undefined) continue;
    html += escapeHtml(text.slice(last, index));
    const source = sources.get(id);
    html += source === undefined ? escapeHtml(match[0]) : `<sup>${renderLink(source.url, id)}</sup>`;
    last = index + match[0].length;
  }
  return html + escapeHtml(text.slice(last));
}

type Block = { kind: "p"; lines: string[] } | { kind: "ul"; items: string[] };

function blocksOf(body: string): Block[] {
  const blocks: Block[] = [];
  let current: Block | undefined;
  for (const raw of body.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim() === "") {
      current = undefined;
      continue;
    }
    if (line.startsWith("- ")) {
      const item = line.slice(2);
      if (current?.kind === "ul") current.items.push(item);
      else {
        current = { kind: "ul", items: [item] };
        blocks.push(current);
      }
      continue;
    }
    if (current?.kind === "p") current.lines.push(line);
    else {
      current = { kind: "p", lines: [line] };
      blocks.push(current);
    }
  }
  return blocks;
}

export function renderBody(body: string, sources: ReadonlyMap<string, Source>): string {
  return blocksOf(body)
    .map((block) => {
      if (block.kind === "ul") {
        const items = block.items.map((item) => `<li>${renderInline(item, sources)}</li>`).join("");
        return `<ul>${items}</ul>`;
      }
      return `<p>${block.lines.map((line) => renderInline(line, sources)).join("<br>")}</p>`;
    })
    .join("");
}

function renderCard(card: Card, sources: ReadonlyMap<string, Source>): string {
  const tier = card.tier === "lead" ? "头条" : "短讯";
  const marker = card.confidence === "single_source" ? "(单一来源)" : "";
  const boundary =
    card.attribution !== "confirmed" && card.boundary !== undefined
      ? `<p class="boundary">${escapeHtml(card.boundary)}</p>`
      : "";
  const forYou =
    card.forYou === undefined ? "" : `<h3>和你的关系</h3><p>${escapeHtml(card.forYou)}</p>`;
  const tasks = (card.suggestedTasks ?? [])
    .map((task) => `<p class="task">→ ${escapeHtml(task.label)}</p>`)
    .join("");
  return [
    `<article class="card card-${card.tier}">`,
    `<p class="tier">${tier}</p>`,
    `<h2>${escapeHtml(card.title)}${marker}</h2>`,
    `<p class="attribution">${ATTRIBUTION_LABEL[card.attribution]}</p>`,
    boundary,
    renderBody(card.body, sources),
    forYou,
    tasks,
    "</article>",
  ].join("");
}

function renderSources(sources: readonly Source[]): string {
  const items = sources
    .map((source) => {
      const name = source.publisher ?? source.title;
      return `<li>${escapeHtml(source.id)} ${escapeHtml(name)} ${renderLink(source.url, source.title)}</li>`;
    })
    .join("");
  return `<section class="sources"><h2>来源</h2><ul>${items}</ul></section>`;
}

function renderDegradations(report: Report): string {
  if (report.status === "complete" || report.meta.degradations.length === 0) return "";
  const items = report.meta.degradations.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  return `<section class="degradations"><ul>${items}</ul></section>`;
}

export function renderReportSection(report: Report): string {
  const sources = sourceById(report.sources);
  return [
    `<p class="summary">${escapeHtml(report.summary)}</p>`,
    renderDegradations(report),
    ...report.cards.map((card) => renderCard(card, sources)),
    renderSources(report.sources),
  ].join("");
}

export function renderReportPage(report: Report): string {
  const body = [
    "<header>",
    `<p class="date">${escapeHtml(report.date)}</p>`,
    '<p class="domain">AI</p>',
    '<p><a href="index.html">往期</a></p>',
    "</header>",
    renderReportSection(report),
    `<footer>由 Lumi 生成 · ${escapeHtml(report.date)}</footer>`,
  ].join("");
  return documentPage(`Lumi AI 日报 ${report.date}`, body);
}

export function renderIndexPage(dates: readonly string[]): string {
  const unique = [...new Set(dates.filter(isRealDate))];
  unique.sort((left, right) => (left > right ? -1 : left < right ? 1 : 0));
  const items = unique
    .map((date) => `<li><a href="${escapeHtml(date)}-ai.html">${escapeHtml(date)}</a></li>`)
    .join("");
  const list = items.length === 0 ? "<p>还没有日报</p>" : `<ul>${items}</ul>`;
  const body = `<h1>Lumi AI 日报 · 往期</h1>${list}`;
  return documentPage("Lumi AI 日报 · 往期", body);
}
