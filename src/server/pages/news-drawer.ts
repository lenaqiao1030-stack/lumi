import { ATTRIBUTION_LABEL, escapeHtml, renderBody } from "../../page/render.js";
import { sourceIdsInBody, type Report, type Source } from "../../schemas/index.js";
import { COPY, dateLabel } from "../copy.js";

const SENTENCE_END = /[。！？\n]/;
const LINE_DASH = /^- /gm;
const SOURCE_MARKER = /\[s\d+\]/g;

function reportDayLabel(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return date;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return dateLabel(new Date(year, month - 1, day));
}

function oneSentence(body: string): string {
  const cleaned = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(SOURCE_MARKER, "").replace(LINE_DASH, "");
  const end = cleaned.search(SENTENCE_END);
  const slice = end === -1 ? cleaned : cleaned.slice(0, end);
  const chars = Array.from(slice);
  if (chars.length === 0) return "";
  if (chars.length > 60) return chars.slice(0, 60).join("") + "…";
  return slice;
}

function citedSources(report: Report, body: string): Source[] {
  const byId = new Map(report.sources.map((source) => [source.id, source]));
  const found: Source[] = [];
  for (const id of sourceIdsInBody(body)) {
    const source = byId.get(id);
    if (source !== undefined) found.push(source);
  }
  return found;
}

export function renderNewsList(report: Report, linkBase: string): string {
  const items = report.cards.map((card) => {
    const href = linkBase + "?news=" + encodeURIComponent(card.id);
    const sentence = oneSentence(card.body);
    const line = sentence.length === 0 ? "" : `<p>${escapeHtml(sentence)}</p>`;
    return `<li><a href="${escapeHtml(href)}">${escapeHtml(card.title)}</a>${line}</li>`;
  });
  return `<ul class="news-list">${items.join("")}</ul>`;
}

export function renderNewsDrawer(report: Report, cardId: string, closeHref: string): string | null {
  const card = report.cards.find((item) => item.id === cardId);
  if (card === undefined) return null;
  const cited = citedSources(report, card.body);
  const sources = new Map(report.sources.map((source) => [source.id, source]));
  const parts = [
    `<aside class="drawer" role="dialog" aria-labelledby="news-drawer-title">`,
    `<p>${escapeHtml(ATTRIBUTION_LABEL[card.attribution])}</p>`,
    `<h2 id="news-drawer-title">${escapeHtml(card.title)}</h2>`,
    `<p>${escapeHtml(COPY.drawerMeta(reportDayLabel(report.date), cited.length))}</p>`,
    renderBody(card.body, sources),
  ];
  if (card.forYou !== undefined) {
    parts.push(`<h3>${escapeHtml(COPY.drawerForYou)}</h3>`, `<p>${escapeHtml(card.forYou)}</p>`);
  }
  if (card.attribution !== "confirmed" && card.boundary !== undefined) {
    parts.push(`<h3>${escapeHtml(COPY.drawerUncertain)}</h3>`, `<p>${escapeHtml(card.boundary)}</p>`);
  }
  const rows = cited
    .map((source) => {
      const name = source.publisher ?? source.title;
      const text = source.id + " · " + name;
      return `<li><a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a></li>`;
    })
    .join("");
  parts.push(
    `<h3>${escapeHtml(COPY.drawerSources)}</h3>`,
    `<ul>${rows}</ul>`,
    `<p><a href="${escapeHtml(closeHref)}">${escapeHtml(COPY.drawerClose)}</a></p>`,
    `</aside>`,
  );
  return parts.join("");
}
