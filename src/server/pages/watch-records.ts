import { escapeHtml } from "../../page/render.js";
import { listWatchRecords, type WatchRecordView } from "../../pa/watch-view.js";
import type { Run, Watch } from "../../schemas/index.js";
import { COPY } from "../copy.js";

export function sourceHtml(sources: WatchRecordView["sources"]): string {
  if (sources.length === 0) return "";
  const parts = sources.map((source) => {
    const title = source.linked
      ? `<a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.title)}</a>`
      : escapeHtml(source.title);
    return `${escapeHtml(source.id)} · ${title}`;
  });
  return `<p>${parts.join(" ")}</p>`;
}

function recordHtml(row: WatchRecordView): string {
  const tag = row.tag.length === 0 ? "" : ` <span>${escapeHtml(row.tag)}</span>`;
  const detail = row.detail === null ? "" : `<p>${escapeHtml(row.detail)}</p>`;
  if (row.figure !== undefined) {
    return `<li class="figure"><p><span class="muted">${escapeHtml(row.when)}</span> ${row.figure === null ? "" : `<strong>${escapeHtml(row.figure)}</strong>`}${tag}</p>${detail}${sourceHtml(row.sources)}</li>`;
  }
  return `<li><p>${escapeHtml(COPY.watchLogWhen(row.when, row.query))}${tag}</p>${detail}${sourceHtml(row.sources)}</li>`;
}

/** 一次次查的记录，最近的在前；只列得下几次时写明一共查过几次 */
export function recordsHtml(watches: readonly Watch[], runs: readonly Run[], limit: number): string {
  if (runs.length === 0) return "";
  const rows = listWatchRecords(watches, runs, limit).map((row) => recordHtml(row)).join("");
  const cut = runs.length > limit ? `<p class="muted">${escapeHtml(COPY.watchLogCut(limit, runs.length))}</p>` : "";
  return `<details><summary>${escapeHtml(COPY.watchLog)}</summary><ul>${rows}</ul>${cut}</details>`;
}

/** 看板上「什么时候看的、结果是什么」；要自己点开看的那句做成链接 */
export function lookedHtml(line: string, url: string | null): string {
  if (url === null) return escapeHtml(line);
  const at = line.indexOf("：") + 1;
  return `${escapeHtml(line.slice(0, at))}<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(line.slice(at))}</a>`;
}
