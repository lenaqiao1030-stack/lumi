import { escapeHtml } from "../../page/render.js";
import {
  endReasonText,
  groupWatches,
  latestLine,
  liveLine,
  NO_LIVE,
  latestPage,
  listWatchRecords,
  relationLink,
  type LiveWork,
} from "../../pa/watch-view.js";
import { nextNumberDay } from "../../pa/number-schedule.js";
import { DEFAULT_RULES, type Rules } from "../../pa/rules.js";
import type { Goal, Run, Todo, Watch } from "../../schemas/index.js";
import { nearLabel } from "../../pa/when.js";
import { COPY } from "../copy.js";
import { renderPage } from "./layout.js";
import { hint, postForm } from "./parts.js";
import { lookedHtml, recordHtml } from "./watch-records.js";

export interface WatchesPageInput {
  watches: readonly Watch[];
  todos: readonly Todo[];
  goals: readonly Goal[];
  runs: readonly Run[];
  live?: LiveWork;
  /** 盯数字的几天查一次 */
  every?: Pick<Rules["watch"], "checkAt" | "numberEveryDays">;
  userId: string;
  now: Date;
  csrf: string;
  dialog?: string;
  toast?: string;
  top?: string;
}

function ownRuns(runs: readonly Run[], watchId: string, userId: string): Run[] {
  return runs.filter((run) => run.watchId === watchId && run.userId === userId);
}

function watchMenu(watch: Watch, csrf: string): string {
  const edit = `<a class="menu-item" href="/chat?ctx=watch:${escapeHtml(watch.id)}">${escapeHtml(COPY.watchModify)}</a>`;
  const stopping = watch.source !== "auto";
  const form = postForm({
    action: `/watches/${watch.id}/${stopping ? "stop" : "remove"}`,
    csrf,
    fields: { ret: "/watches" },
    buttons: [{ label: stopping ? COPY.watchStop : COPY.watchRemove, role: "menu" }],
  });
  return `<details class="menu"><summary aria-label="${escapeHtml(COPY.todoMore)}">···</summary>${edit}${form}</details>`;
}

function watchRecords(watch: Watch, input: WatchesPageInput): string {
  const records = listWatchRecords([watch], ownRuns(input.runs, watch.id, input.userId), 10);
  if (records.length === 0) return "";
  return `<details><summary>${escapeHtml(COPY.watchLog)}</summary><ul>${records.map((row) => recordHtml(row)).join("")}</ul></details>`;
}

function nextLine(watch: Watch, runs: readonly Run[], input: WatchesPageInput): string {
  const next = nextNumberDay(watch, runs, input.every ?? DEFAULT_RULES.watch, input.now);
  if (next === null) return "";
  const day = nearLabel(next.day, null, input.now);
  return ` · ${escapeHtml(next.ends ? COPY.numberEnds(day) : COPY.numberNext(day))}`;
}

function watchRow(watch: Watch, input: WatchesPageInput): string {
  const reason = watch.source === "auto" && watch.reason !== null
    ? `<span>${escapeHtml(COPY.watchReason + watch.reason)}</span>`
    : "";
  const link = relationLink(watch, input.todos, input.goals, input.userId);
  const runs = ownRuns(input.runs, watch.id, input.userId);
  const doing = liveLine(input.live ?? NO_LIVE, watch.id, input.now);
  const line = doing === null ? lookedHtml(latestLine(runs, input.now), latestPage(runs)) + nextLine(watch, runs, input) : escapeHtml(doing);
  const linked = link === null ? "" : ` · <a href="${escapeHtml(link.href)}">${escapeHtml(link.title)}</a>`;
  return `<li><p>${escapeHtml(watch.query)}${reason}</p><p>${line}${linked}</p>${watchMenu(watch, input.csrf)}${watchRecords(watch, input)}</li>`;
}

function groupSection(title: string, rows: readonly string[]): string {
  if (rows.length === 0) return "";
  return `<section><h2>${escapeHtml(title)}</h2><ul>${rows.join("")}</ul></section>`;
}

function endedSection(ended: readonly Watch[]): string {
  if (ended.length === 0) return "";
  const rows = ended
    .map((watch) => `<li>${escapeHtml(watch.query)} · ${escapeHtml(endReasonText(watch.endReason))}</li>`)
    .join("");
  return `<details><summary>${escapeHtml(COPY.watchEnded(ended.length))}</summary><ul>${rows}</ul></details>`;
}

export function renderWatchesPage(input: WatchesPageInput): string {
  const groups = groupWatches(input.watches, input.userId);
  const empty = groups.added.length === 0 && groups.auto.length === 0 && groups.ended.length === 0;
  const content = empty
    ? `<p>${escapeHtml(COPY.watchesEmpty)}</p>`
    : [
        groupSection(COPY.watchAdded, groups.added.map((watch) => watchRow(watch, input))),
        groupSection(COPY.watchAuto, groups.auto.map((watch) => watchRow(watch, input))),
        endedSection(groups.ended),
      ].join("");
  const body = [`<h1>${escapeHtml(COPY.watchesTitle)}${hint(COPY.watchesHint)}</h1>`, content].join("");
  const checking = [...groups.added, ...groups.auto].some((watch) => input.live?.checking.has(watch.id) === true);
  return renderPage({
    title: COPY.watchesTitle,
    nav: "watches",
    body,
    bubble: true,
    dialog: input.dialog,
    toast: input.toast,
    top: input.top,
    live: checking,
  });
}
