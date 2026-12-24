import { escapeHtml } from "../../page/render.js";
import { shiftDate } from "../../pa/attention.js";
import { localDate } from "../../pa/clock.js";
import { goalStats, parseContextLines, type GoalEditFields } from "../../pa/goals.js";
import { liveLine, materialLine, NO_LIVE, type LiveWork } from "../../pa/watch-view.js";
import {
  goalsFileSchema,
  materialsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Goal,
  type Material,
} from "../../schemas/index.js";
import type { Store } from "../../store/index.js";
import { whenText } from "../../pa/when.js";
import { COPY, dateLabel } from "../copy.js";
import { renderPage } from "./layout.js";
import { dialog, hint, postForm } from "./parts.js";
import { renderTodoList, type TodoPageData } from "./todos.js";

export interface ShownGoal {
  goal: Goal;
  deadlineLabel: string | null;
  endedLabel: string | null;
  contextText: string;
  keptTodos: number;
  watches: number;
  activeWatchCount: number;
  activeWatchIds: readonly string[];
  stats: { days: number; doneTodos: number; materials: number };
}

export interface GoalFormValues {
  title: string;
  deadline: string;
  context: string;
  date: string;
}

export interface GoalFieldErrors {
  title?: string;
  deadline?: string;
  context?: string;
  date?: string;
}

export type GoalDialogState =
  | { kind: "edit"; id: string; values: GoalFormValues; errors: GoalFieldErrors }
  | { kind: "date"; id: string; values: GoalFormValues; errors: GoalFieldErrors }
  | { kind: "end"; id: string }
  | { kind: "achieved"; id: string };

function monthDay(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return `${Number(match?.[2])}月${Number(match?.[3])}日`;
}

function byCreated(left: ShownGoal, right: ShownGoal): number {
  if (left.goal.createdAt < right.goal.createdAt) return -1;
  if (left.goal.createdAt > right.goal.createdAt) return 1;
  if (left.goal.id < right.goal.id) return -1;
  if (left.goal.id > right.goal.id) return 1;
  return 0;
}

function byEnded(left: ShownGoal, right: ShownGoal): number {
  const a = left.goal.endedAt ?? "";
  const b = right.goal.endedAt ?? "";
  if (a < b) return -1;
  if (a > b) return 1;
  return byCreated(left, right);
}

export function loadGoals(store: Store, userId: string, now: Date): ShownGoal[] {
  const goals = store.read("goals", goalsFileSchema, { version: 1, items: [] });
  const todos = store.read("todos", todosFileSchema, { version: 1, items: [] }).items.filter((todo) => todo.userId === userId);
  const materials = store.read("materials", materialsFileSchema, { version: 1, items: [] }).items.filter((item) => item.userId === userId);
  const watches = store.read("watches", watchesFileSchema, { version: 1, items: [] }).items;
  const today = localDate(now);
  return goals.items.filter((goal) => goal.userId === userId).map((goal) => ({
    goal,
    deadlineLabel: goal.deadline === null ? null : COPY.goalDeadline(whenText(goal.deadline, null, today)),
    endedLabel:
      goal.endedAt === null
        ? null
        : goal.status === "achieved"
          ? COPY.goalAchievedOn(monthDay(goal.endedAt))
          : COPY.goalEndedOn(monthDay(goal.endedAt)),
    contextText: goal.context.map((item) => `${item.label}：${item.text}`).join("\n"),
    keptTodos: todos.filter((todo) => todo.goalId === goal.id && todo.status !== "deleted").length,
    watches: watches.filter(
      (watch) => watch.userId === userId && watch.goalId === goal.id && watch.source === "with_goal" && watch.status === "active",
    ).length,
    activeWatchCount: watches.filter(
      (watch) => watch.userId === userId && watch.goalId === goal.id && watch.status === "active",
    ).length,
    activeWatchIds: watches.filter(
      (watch) => watch.userId === userId && watch.goalId === goal.id && watch.status === "active",
    ).map((watch) => watch.id),
    stats: goalStats(goal, todos, materials, today),
  }));
}

export function renderGoalBlock(goals: readonly ShownGoal[], cards: ReadonlyMap<string, string> = new Map()): string {
  if (goals.length === 0) return "";
  const active = goals.filter((item) => item.goal.status === "active").sort(byCreated);
  const ended = goals.filter((item) => item.goal.status !== "active").sort(byEnded);
  const rows = active
    .map((item) => {
      const due = item.deadlineLabel === null ? "" : `<span class="muted">${escapeHtml(item.deadlineLabel)}</span>`;
      return `<li><a class="goal-row" href="/goals/${escapeHtml(item.goal.id)}"><span class="muted">目标</span><span>${escapeHtml(item.goal.title)}</span>${due}<span>›</span></a></li>${cards.get(item.goal.id) ?? ""}`;
    })
    .join("");
  const list = rows.length === 0 ? "" : `<ul>${rows}</ul>`;
  const folded =
    ended.length === 0
      ? ""
      : `<details><summary>${escapeHtml(COPY.goalEndedSummary(ended.length))}</summary><ul>${ended
          .map((item) => `<li><a href="/goals/${escapeHtml(item.goal.id)}">${escapeHtml(item.goal.title)} <span class="muted">${escapeHtml(item.endedLabel ?? "")}</span></a></li>`)
          .join("")}</ul></details>`;
  return `<section class="goals">${list}${folded}</section>`;
}

function listDayLabel(updatedAt: string, now: Date): string {
  const at = new Date(updatedAt);
  if (Number.isNaN(at.getTime())) return dateLabel(now);
  const day = localDate(at);
  const today = localDate(now);
  if (day === today) return COPY.watchToday;
  const yesterday = shiftDate(today, -1);
  if (yesterday !== null && day === yesterday) return COPY.watchYesterday;
  return dateLabel(at);
}

function httpHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

function renderListItem(
  item: { title: string; meta: string; sourceId: string },
  sources: readonly { id: string; url: string }[],
): string {
  const source = sources.find((entry) => entry.id === item.sourceId);
  const href = source === undefined ? null : httpHref(source.url);
  const meta = item.meta.length === 0 ? "" : " · " + escapeHtml(item.meta);
  const link =
    href === null
      ? ""
      : ` · <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(COPY.materialsOriginal)}</a>`;
  return `<p>${escapeHtml(item.title)}${meta}${link}</p>`;
}

export function renderGoalMaterials(material?: Material | null, now?: Date, doing: string | null = null): string {
  if (material == null && doing !== null) return `<section><h2>${escapeHtml(COPY.materialsTitle)}</h2><p>${escapeHtml(doing)}</p></section>`;
  if (material == null || material.type !== "list" || material.content.type !== "list") return "";
  const at = now ?? new Date();
  const items = material.content.items;
  const body =
    items.length === 0
      ? `<p>${escapeHtml(COPY.listEmpty)}</p>`
      : items.map((item) => renderListItem(item, material.sources)).join("");
  return [
    "<section>",
    `<div class="news-head"><h2>${escapeHtml(COPY.materialsTitle)}</h2>${hint(COPY.materialsHint)}</div>`,
    `<p>${escapeHtml(COPY.materialsList(listDayLabel(material.updatedAt, at)))}</p>`,
    body,
    `<p class="muted">${escapeHtml(COPY.listAsk)}</p>`,
    "</section>",
  ].join("");
}

export function renderGoalWatches(count: number, doing: string | null = null): string {
  if (!Number.isInteger(count) || count < 1) return "";
  const more = doing === null ? "" : " · " + doing;
  return `<p>${escapeHtml(COPY.watchGoalCount(count) + more)} <a href="/watches">${escapeHtml(COPY.watchManage)}</a></p>`;
}

function goalMenu(shown: ShownGoal, csrf: string, ret: string): string {
  if (shown.goal.status !== "active") return "";
  const id = shown.goal.id;
  const achieve = postForm({
    action: `/goals/${id}/achieve`,
    csrf,
    fields: { ret },
    buttons: [{ label: COPY.goalAchieve, role: "menu" }],
  });
  return `<details class="menu" id="goal-menu"><summary aria-label="${escapeHtml(COPY.todoMore)}">···</summary><a class="menu-item" href="?dialog=edit:${escapeHtml(id)}">${escapeHtml(COPY.todoEditLink)}</a>${achieve}<a class="menu-item-danger" href="?dialog=end:${escapeHtml(id)}">${escapeHtml(COPY.goalEnd)}</a></details>`;
}

function contextBlock(shown: ShownGoal): string {
  const edit =
    shown.goal.status === "active"
      ? `<a href="?dialog=edit:${escapeHtml(shown.goal.id)}">${escapeHtml(COPY.todoEditLink)}</a>`
      : "";
  const lines =
    shown.goal.context.length === 0
      ? `<p class="muted">${escapeHtml(COPY.goalContextEmpty)}</p>`
      : shown.goal.context
          .map((item) => `<p><span class="muted">${escapeHtml(item.label)}</span> ${escapeHtml(item.text)}</p>`)
          .join("");
  return `<section><div class="news-head"><h2>${escapeHtml(COPY.goalContextTitle)}${hint(COPY.goalContextHint)}</h2>${edit}</div>${lines}</section>`;
}

function statusLine(shown: ShownGoal): string {
  if (shown.goal.status === "active") {
    return shown.deadlineLabel === null ? "" : `<p class="muted">${escapeHtml(shown.deadlineLabel)}</p>`;
  }
  return shown.endedLabel === null ? "" : `<p class="muted">${escapeHtml(shown.endedLabel)}</p>`;
}

export function renderGoalTodoSection(data: TodoPageData, goalId: string, csrf: string, ret: string, now: Date): string {
  const open = data.open.filter((row) => row.goalId === goalId);
  const done: string[] = [];
  for (const row of data.rows.values()) {
    if (row.goalId === goalId && row.status === "done") done.push(row.title);
  }
  if (open.length === 0 && done.length === 0) return "";
  const fold =
    done.length === 0
      ? ""
      : `<details><summary>${escapeHtml(COPY.goalDoneSummary(done.length))}</summary><ul>${done
          .map((title) => `<li>${escapeHtml(title)}</li>`)
          .join("")}</ul></details>`;
  return `<section><h2>${escapeHtml(COPY.goalTodoTitle)}</h2>${renderTodoList(open, csrf, ret, now)}${fold}</section>`;
}

export function renderGoalDetailPage(input: {
  shown: ShownGoal;
  todoHtml: string;
  csrf: string;
  listMaterial?: Material | null;
  live?: LiveWork;
  now?: Date;
  dialog?: string;
  toast?: string;
  top?: string;
}): string {
  const shown = input.shown;
  const live = input.live ?? NO_LIVE;
  const now = input.now ?? new Date();
  const doing = shown.activeWatchIds.map((id) => liveLine(live, id, now)).filter((line) => line !== null);
  const watching = doing.find((line) => line === COPY.watchChecking) ?? doing[0] ?? null;
  const body = [
    `<p><a href="/">${escapeHtml(COPY.backBoard)}</a></p>`,
    `<header class="todo-head"><h1>${escapeHtml(shown.goal.title)}</h1>${goalMenu(shown, input.csrf, `/goals/${shown.goal.id}`)}</header>`,
    statusLine(shown),
    contextBlock(shown),
    input.todoHtml,
    renderGoalMaterials(input.listMaterial, input.now, materialLine(live, shown.goal.id, now)),
    renderGoalWatches(shown.activeWatchCount, watching),
  ].join("");
  return renderPage({
    title: COPY.goalDetailTitle(shown.goal.title),
    nav: "other",
    body,
    bubble: { kind: "goal", ctx: `goal:${shown.goal.id}` },
    dialog: input.dialog,
    toast: input.toast,
    top: input.top,
    live: live.checking.has(shown.goal.id) || shown.activeWatchIds.some((id) => live.checking.has(id)),
  });
}

function endCopy(shown: ShownGoal): string {
  const head = `「${shown.goal.title}」会移到「已结束的目标」。`;
  const watch = shown.watches > 0 ? `随它的 ${shown.watches} 项追踪会停止` : "";
  const todos = shown.keptTodos > 0 ? `挂在下面的 ${shown.keptTodos} 件待办保留` : "";
  if (watch !== "" && todos !== "") return `${head}${watch}，${todos}。`;
  if (watch !== "") return `${head}${watch}。`;
  if (todos !== "") return `${head}${todos}。`;
  return head;
}

function field(id: string, label: string, control: string, error?: string): string {
  const message = error === undefined ? "" : `<p>${escapeHtml(error)}</p>`;
  return `<div><label for="${escapeHtml(id)}">${escapeHtml(label)}</label>${control}${message}</div>`;
}

function textInput(id: string, name: string, type: string, value: string, extra = ""): string {
  return `<input id="${escapeHtml(id)}" name="${name}" type="${type}" value="${escapeHtml(value)}"${extra}>`;
}

function valuesOf(shown: ShownGoal): GoalFormValues {
  const deadline = shown.goal.deadline ?? "";
  return { title: shown.goal.title, deadline, context: shown.contextText, date: deadline };
}

function oneDialog(shown: ShownGoal, state: GoalDialogState, csrf: string, ret: string, closeHref: string): string {
  const id = shown.goal.id;
  if (state.kind === "end") {
    return dialog({
      id: `end-${id}`,
      title: COPY.goalEndTitle,
      body: `<p>${escapeHtml(endCopy(shown))}</p>`,
      actions: postForm({
        action: `/goals/${id}/abandon`,
        csrf,
        fields: { ret },
        buttons: [{ label: COPY.goalEnd, role: "danger" }],
      }),
      closeHref,
    });
  }
  if (state.kind === "achieved") {
    const stats = shown.stats;
    return dialog({
      id: `achieved-${id}`,
      title: COPY.goalAchievedTitle,
      body: `<p>${escapeHtml(shown.goal.title)}</p><div class="goal-stats">${stat(`${stats.days} 天`, COPY.goalStatDays)}${stat(`${stats.doneTodos} 件`, COPY.goalStatTodos)}${stat(`${stats.materials} 份`, COPY.goalStatMaterials)}</div>`,
      actions: `<a href="/chat">${escapeHtml(COPY.goalNew)}</a>`,
      closeHref,
      closeLabel: COPY.goalClose,
    });
  }
  if (state.kind === "date") {
    const dateId = `goal-date-${id}`;
    return dialog({
      id: `date-${id}`,
      title: COPY.goalDateTitle(shown.goal.title),
      body: "",
      actions: postForm({
        action: `/goals/${id}/date`,
        csrf,
        fields: { ret },
        body: field(dateId, COPY.todoFieldDate, textInput(dateId, "date", "date", state.values.date, " required"), state.errors.date),
        buttons: [{ label: COPY.todoConfirm, role: "primary" }],
      }),
      closeHref,
    });
  }
  const titleId = `goal-title-${id}`;
  const deadlineId = `goal-deadline-${id}`;
  const contextId = `goal-context-${id}`;
  return dialog({
    id: `edit-${id}`,
    title: COPY.goalEditTitle,
    body: "",
    actions: postForm({
      action: `/goals/${id}/edit`,
      csrf,
      fields: { ret },
      body: [
        field(titleId, COPY.goalFieldTitle, textInput(titleId, "title", "text", state.values.title, ' maxlength="40" required'), state.errors.title),
        field(deadlineId, COPY.goalFieldDeadline, textInput(deadlineId, "deadline", "date", state.values.deadline), state.errors.deadline),
        field(contextId, COPY.goalContextField, `<textarea id="${escapeHtml(contextId)}" name="context">${escapeHtml(state.values.context)}</textarea>`, state.errors.context),
      ].join(""),
      buttons: [{ label: COPY.todoSave, role: "primary" }],
    }),
    closeHref,
  });
}

function stat(value: string, label: string): string {
  return `<p><span>${escapeHtml(value)}</span><span class="muted">${escapeHtml(label)}</span></p>`;
}

function stateFromRaw(raw: string | null, views: readonly ShownGoal[], date: string | null): GoalDialogState | null {
  if (raw === null) return null;
  const match = /^(edit|end|date|achieved):(g_[a-z0-9]{12})$/.exec(raw);
  const kind = match?.[1];
  const id = match?.[2];
  if (kind === undefined || id === undefined) return null;
  const shown = views.find((item) => item.goal.id === id);
  if (shown === undefined) return null;
  if (kind === "end" || kind === "achieved") return { kind, id };
  const values = valuesOf(shown);
  if (kind === "edit") return { kind, id, values, errors: {} };
  if (kind === "date") return { kind, id, values: date !== null && realDate(date) ? { ...values, date } : values, errors: {} };
  return null;
}

export function renderGoalDialog(input: {
  views: readonly ShownGoal[];
  csrf: string;
  ret: string;
  closeHref: string;
  raw: string | null;
  /** 改日期打开时已经选好的日期 */
  date?: string | null;
  override: GoalDialogState | null;
}): string | undefined {
  const state = input.override ?? stateFromRaw(input.raw, input.views, input.date ?? null);
  if (state === null) return undefined;
  const shown = input.views.find((item) => item.goal.id === state.id);
  if (shown === undefined) return undefined;
  return oneDialog(shown, state, input.csrf, input.ret, input.closeHref);
}

function realDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function readGoalEdit(body: URLSearchParams): {
  values: GoalFormValues;
  errors: GoalFieldErrors;
  fields: GoalEditFields | null;
} {
  const values: GoalFormValues = {
    title: (body.get("title") ?? "").trim(),
    deadline: body.get("deadline") ?? "",
    context: body.get("context") ?? "",
    date: "",
  };
  const errors: GoalFieldErrors = {};
  if (values.title.length === 0) errors.title = COPY.goalTitleEmpty;
  else if (Array.from(values.title).length > 40) errors.title = COPY.goalTitleLong;
  if (values.deadline !== "" && !realDate(values.deadline)) errors.deadline = COPY.todoDateBad;
  const parsed = parseContextLines(values.context);
  if (!parsed.ok) errors.context = COPY.goalLine(parsed.line, parsed.reason);
  if (errors.title !== undefined || errors.deadline !== undefined || !parsed.ok) {
    return { values, errors, fields: null };
  }
  return {
    values,
    errors,
    fields: { title: values.title, deadline: values.deadline === "" ? null : values.deadline, context: parsed.items },
  };
}

export function readGoalDate(
  body: URLSearchParams,
  current: string,
): { values: GoalFormValues; errors: GoalFieldErrors; date: string | null } {
  const values: GoalFormValues = { title: "", deadline: "", context: "", date: body.get("date") ?? current };
  if (!realDate(values.date)) return { values, errors: { date: COPY.todoDateBad }, date: null };
  return { values, errors: {}, date: values.date };
}
