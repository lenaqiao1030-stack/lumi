import { escapeHtml } from "../page/render.js";
import { localDate } from "../pa/clock.js";
import { sortedOpen, timeLabel } from "../pa/todos.js";
import {
  goalsFileSchema,
  materialsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Todo,
} from "../schemas/index.js";
import type { Store } from "../store/index.js";

export interface FieldErrors {
  title?: string;
  date?: string;
}

export interface EditValues {
  title: string;
  date: string;
  time: string;
  remind: string;
  goalId: string;
}

export interface OnceFields {
  title: string;
  date: string | null;
  time: string | null;
  remind: Todo["remind"];
  goalId: string | null;
}

export interface DateFields {
  date: string;
  time: string | null;
}

export interface TodoRow {
  id: string;
  title: string;
  kind: Todo["kind"];
  status: "open" | "done";
  date: string | null;
  time: string | null;
  remind: Todo["remind"];
  goalId: string | null;
  goalTitle: string | null;
  label: { text: string; tone: "soon" | "overdue" | "plain" } | null;
  lumi: boolean;
  activeWatches: number;
  materialTitles: string[];
  first: boolean;
  last: boolean;
}

export interface TodoPageData {
  open: TodoRow[];
  doneToday: { id: string; title: string }[];
  goals: { id: string; title: string }[];
  rows: Map<string, TodoRow>;
}

export interface TodoDialog {
  kind: "edit" | "delete" | "date";
  row: TodoRow;
  values: EditValues;
  errors: FieldErrors;
}

export interface TodoChrome {
  csrf: string;
  nonce: () => string;
  ret: string;
  closeHref: string;
  goals: { id: string; title: string }[];
  dialog: TodoDialog | null;
  toast: { text: string; undoId: string } | null;
}

const WEEK = ["日", "一", "二", "三", "四", "五", "六"] as const;
const REMIND: readonly Todo["remind"][] = ["same_day_0800", "hour_before", "prev_day_2000", "none"];
const REMIND_LABELS = [
  { value: "same_day_0800", label: "当天 08:00" },
  { value: "hour_before", label: "提前 1 小时" },
  { value: "prev_day_2000", label: "前一天 20:00" },
  { value: "none", label: "不提醒" },
];
function weekChar(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  const date = new Date(Date.UTC(Number(match?.[1]), Number(match?.[2]) - 1, Number(match?.[3])));
  return WEEK[date.getUTCDay()] ?? "日";
}

function monthDay(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  return `${Number(match?.[2])}月${Number(match?.[3])}日`;
}

function clockText(now: Date): string {
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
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

function realClock(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function valuesFromRow(row: TodoRow): EditValues {
  return {
    title: row.title,
    date: row.date ?? "",
    time: row.time ?? "",
    remind: row.remind,
    goalId: row.goalId ?? "",
  };
}

export function loadTodoPage(store: Store, userId: string, now: Date): TodoPageData {
  const todos = store.read("todos", todosFileSchema, { version: 1, items: [] });
  const goals = store.read("goals", goalsFileSchema, { version: 1, items: [] });
  const watches = store.read("watches", watchesFileSchema, { version: 1, items: [] });
  const materials = store.read("materials", materialsFileSchema, { version: 1, items: [] });
  const today = localDate(now);
  const nowTime = clockText(now);
  const goalById = new Map(goals.items.filter((goal) => goal.userId === userId).map((goal) => [goal.id, goal]));
  const activeGoals = goals.items
    .filter((goal) => goal.userId === userId && goal.status === "active")
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map((goal) => ({ id: goal.id, title: goal.title }));

  function toRow(todo: Todo): TodoRow {
    const goal = todo.goalId === null ? undefined : goalById.get(todo.goalId);
    const relatedWatches = watches.items.filter(
      (watch) => watch.userId === userId && watch.todoId === todo.id && watch.status === "active",
    );
    const relatedMaterials = materials.items.filter((item) => item.userId === userId && item.todoId === todo.id);
    return {
      id: todo.id,
      title: todo.title,
      kind: todo.kind,
      status: todo.status === "done" ? "done" : "open",
      date: todo.date,
      time: todo.time,
      remind: todo.remind,
      goalId: todo.goalId,
      goalTitle: goal === undefined ? null : goal.title,
      label: timeLabel(todo, today, nowTime),
      lumi: relatedWatches.length > 0 || relatedMaterials.length > 0,
      activeWatches: relatedWatches.length,
      materialTitles: relatedMaterials.map((item) => item.title),
      first: false,
      last: false,
    };
  }

  const rows = new Map<string, TodoRow>();
  for (const todo of todos.items) {
    if (todo.userId !== userId || todo.status === "deleted") continue;
    rows.set(todo.id, toRow(todo));
  }
  const open = sortedOpen(todos, userId).flatMap((todo) => {
    const row = rows.get(todo.id);
    return row === undefined ? [] : [row];
  });
  open.forEach((row, index) => {
    row.first = index === 0;
    row.last = index === open.length - 1;
  });
  const doneToday = todos.items
    .filter((todo) => todo.userId === userId && todo.status === "done" && todo.doneAt !== null && localDate(new Date(todo.doneAt)) === today)
    .sort((left, right) => (left.doneAt ?? "").localeCompare(right.doneAt ?? ""))
    .map((todo) => ({ id: todo.id, title: todo.title }));
  return { open, doneToday, goals: activeGoals, rows };
}

function hiddens(csrf: string, nonce: string, ret: string, extra: Record<string, string>): string {
  return Object.entries({ csrf, nonce, ret, ...extra })
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join("");
}

function form(action: string, chrome: TodoChrome, inner: string, extra: Record<string, string> = {}, ret = chrome.ret): string {
  return `<form method="post" action="${escapeHtml(action)}">${hiddens(chrome.csrf, chrome.nonce(), ret, extra)}${inner}</form>`;
}

function radios(name: string, options: readonly { value: string; label: string }[], current: string): string {
  return options
    .map((option) => {
      const checked = option.value === current ? " checked" : "";
      return `<label><input type="radio" name="${name}" value="${option.value}"${checked}>${escapeHtml(option.label)}</label>`;
    })
    .join("");
}

function errorText(text: string | undefined): string {
  return text === undefined ? "" : `<p>${escapeHtml(text)}</p>`;
}

function menu(row: TodoRow, chrome: TodoChrome, place: "board" | "detail"): string {
  const links: string[] = [];
  if (row.kind !== "repeat") links.push(`<a class="menu-item" href="?dialog=edit:${row.id}">编辑</a>`);
  if (place === "board" && !row.first) {
    links.push(form(`/todos/${row.id}/reorder`, chrome, `<button class="menu-item" type="submit">上移</button>`, { dir: "up" }));
  }
  if (place === "board" && !row.last) {
    links.push(form(`/todos/${row.id}/reorder`, chrome, `<button class="menu-item" type="submit">下移</button>`, { dir: "down" }));
  }
  links.push(`<a class="menu-item-danger" href="?dialog=delete:${row.id}">删除</a>`);
  return `<details class="menu"><summary aria-label="更多">···</summary>${links.join("")}</details>`;
}

function rowHtml(row: TodoRow, chrome: TodoChrome): string {
  const lead = row.kind === "once"
    ? form(
        `/todos/${row.id}/done`,
        chrome,
        `<button type="submit" aria-label="标记完成「${escapeHtml(row.title)}」">○</button>`,
      )
    : "";
  const dot = row.lumi
    ? `<span class="lumi-dot" title="Lumi 在帮这件事" aria-label="Lumi 在帮这件事"></span>`
    : "";
  const label = row.label === null ? "" : `<span class="label-${row.label.tone}">${escapeHtml(row.label.text)}</span>`;
  const title = `<a href="/todos/${row.id}">${escapeHtml(row.title)}</a>`;
  return `<li class="todo-row" id="todo-${row.id}">${lead}${title}${dot}${label}${menu(row, chrome, "board")}</li>`;
}

function doneItem(item: { id: string; title: string }, chrome: TodoChrome): string {
  const button = form(
    `/todos/${item.id}/undo-done`,
    chrome,
    `<button type="submit" aria-pressed="true" aria-label="取消完成「${escapeHtml(item.title)}」">✓</button>`,
  );
  return `<li>${button}<span>${escapeHtml(item.title)}</span></li>`;
}

function goalRadios(goals: readonly { id: string; title: string }[], current: string): string {
  const options = [...goals.map((goal) => ({ value: goal.id, label: goal.title })), { value: "", label: "不关联目标" }];
  return radios("goalId", options, current);
}

function actions(label: string, closeHref: string, danger = false): string {
  const klass = danger ? "btn-danger" : "btn-primary";
  return `<button class="${klass}" type="submit">${label}</button><a class="btn-secondary" href="${escapeHtml(closeHref)}">取消</a>`;
}

function dialogShell(title: string, body: string, closeHref: string): string {
  return `<a class="backdrop" href="${escapeHtml(closeHref)}">关闭</a><div role="dialog" aria-modal="true" aria-labelledby="dialog-title"><h2 id="dialog-title">${escapeHtml(title)}</h2>${body}</div>`;
}

function onceDialog(row: TodoRow, values: EditValues, errors: FieldErrors, chrome: TodoChrome): string {
  const body = [
    `<div><label for="f-title">标题</label><input id="f-title" name="title" maxlength="60" required value="${escapeHtml(values.title)}">${errorText(errors.title)}</div>`,
    `<div><label for="f-date">日期</label><input id="f-date" name="date" type="date" value="${escapeHtml(values.date)}">${errorText(errors.date)}</div>`,
    `<div><label for="f-time">时间（选填）</label><input id="f-time" name="time" type="time" value="${escapeHtml(values.time)}"></div>`,
    `<div><p>提醒</p>${radios("remind", REMIND_LABELS, values.remind)}</div>`,
    `<div><p>目标</p>${goalRadios(chrome.goals, values.goalId)}</div>`,
    actions("保存", chrome.closeHref),
  ].join("");
  return dialogShell("编辑待办", form(`/todos/${row.id}/edit`, chrome, body), chrome.closeHref);
}

function deleteCopy(row: TodoRow): string | null {
  const watches = row.activeWatches > 0 ? `这件事的 ${row.activeWatches} 项追踪会一起停止` : null;
  const title = row.materialTitles[0];
  const materials = row.materialTitles.length > 1
    ? `${row.materialTitles.length} 份资料也会删除`
    : title === undefined
      ? null
      : `${title}也会删除`;
  if (watches !== null && materials !== null) return `${watches}，${materials}。`;
  if (watches !== null) return `${watches}。`;
  if (materials !== null) return `${materials}。`;
  return null;
}

function deleteDialog(row: TodoRow, chrome: TodoChrome): string {
  const note = deleteCopy(row);
  const body = `${note === null ? "" : `<p>${escapeHtml(note)}</p>`}${actions("删除", chrome.closeHref, true)}`;
  return dialogShell(`删除「${row.title}」？`, form(`/todos/${row.id}/delete`, chrome, body, {}, "/"), chrome.closeHref);
}

function dateDialog(row: TodoRow, values: EditValues, errors: FieldErrors, chrome: TodoChrome): string {
  const body = [
    `<div><label for="f-date">日期</label><input id="f-date" name="date" type="date" required value="${escapeHtml(values.date)}">${errorText(errors.date)}</div>`,
    `<div><label for="f-time">时间（选填）</label><input id="f-time" name="time" type="time" value="${escapeHtml(values.time)}"></div>`,
    actions("确定", chrome.closeHref),
  ].join("");
  return dialogShell(`改日期 · ${row.title}`, form(`/todos/${row.id}/date`, chrome, body), chrome.closeHref);
}

function overlay(chrome: TodoChrome): string {
  const dialog = chrome.dialog;
  const box = dialog === null || (dialog.kind === "edit" && dialog.row.kind === "repeat")
    ? ""
    : dialog.kind === "delete"
      ? deleteDialog(dialog.row, chrome)
      : dialog.kind === "date"
        ? dateDialog(dialog.row, dialog.values, dialog.errors, chrome)
        : onceDialog(dialog.row, dialog.values, dialog.errors, chrome);
  const toast = chrome.toast === null
    ? ""
    : `<div class="toast"><p>${escapeHtml(chrome.toast.text)}</p>${form(`/undo/${chrome.toast.undoId}`, chrome, `<button type="submit">撤销</button>`)}</div>`;
  return `${box}${toast}`;
}

export function renderTodoSection(data: TodoPageData, chrome: TodoChrome): string {
  const open = data.open.length === 0 ? `<p>还没有待办。</p>` : `<ul>${data.open.map((row) => rowHtml(row, chrome)).join("")}</ul>`;
  const done = data.doneToday.length === 0
    ? ""
    : `<details><summary>今天已完成 · ${data.doneToday.length}</summary><ul>${data.doneToday.map((item) => doneItem(item, chrome)).join("")}</ul></details>`;
  return `<section><h2>待办</h2>${open}<p><a href="/chat">+ 添加待办</a></p>${done}</section>${overlay(chrome)}`;
}

function metaLine(row: TodoRow): string {
  const parts: string[] = [];
  if (row.status === "done") parts.push("已完成");
  if (row.kind !== "repeat" && row.date !== null) {
    const dateText = `${monthDay(row.date)} 周${weekChar(row.date)}`;
    parts.push(row.time === null ? dateText : `${dateText} ${row.time}`);
  }
  const head = parts.join(" · ");
  const goal = row.goalTitle === null || row.goalId === null
    ? ""
    : `${head.length > 0 ? " · " : ""}<a href="/goals/${row.goalId}">${escapeHtml(row.goalTitle)}</a>`;
  if (head.length === 0 && goal.length === 0) return "";
  return `<p class="muted">${escapeHtml(head)}${goal}</p>`;
}

export function renderTodoDetail(row: TodoRow, chrome: TodoChrome): string {
  const bubble = `<a class="bubble" href="/chat?ctx=todo:${row.id}">关于「${escapeHtml(row.title)}」，<br>有事随时问我。</a>`;
  return `<p><a href="/">← 看板</a></p><header class="todo-head"><h1>${escapeHtml(row.title)}</h1>${menu(row, chrome, "detail")}</header>${metaLine(row)}${bubble}${overlay(chrome)}`;
}

function posted(body: URLSearchParams, base: EditValues): EditValues {
  return {
    title: (body.get("title") ?? base.title).trim(),
    date: body.get("date") ?? base.date,
    time: body.get("time") ?? base.time,
    remind: body.get("remind") ?? base.remind,
    goalId: body.get("goalId") ?? base.goalId,
  };
}

function goalField(value: string): string | null | undefined {
  if (value === "") return null;
  return /^g_[a-z0-9]{12}$/.test(value) ? value : undefined;
}

function titleError(title: string): string | undefined {
  if (title.length === 0) return "标题不能为空";
  if (Array.from(title).length > 60) return "标题最多 60 个字";
  return undefined;
}

export function readOnceEdit(body: URLSearchParams, base: EditValues): { values: EditValues; errors: FieldErrors; fields: OnceFields | null } {
  const values = posted(body, base);
  const errors: FieldErrors = {};
  const title = titleError(values.title);
  if (title !== undefined) errors.title = title;
  if (values.date !== "" && !realDate(values.date)) errors.date = "日期不对";
  else if (values.time !== "" && values.date === "") errors.date = "填了时间就要填日期";
  const remind = REMIND.find((item) => item === values.remind);
  const goalId = goalField(values.goalId);
  const timeOk = values.time === "" || realClock(values.time);
  if (title !== undefined || errors.date !== undefined || remind === undefined || goalId === undefined || !timeOk) {
    return { values, errors, fields: null };
  }
  return {
    values,
    errors,
    fields: {
      title: values.title,
      date: values.date === "" ? null : values.date,
      time: values.time === "" ? null : values.time,
      remind,
      goalId,
    },
  };
}

export function readDateChange(body: URLSearchParams, base: EditValues): { values: EditValues; errors: FieldErrors; fields: DateFields | null } {
  const values = posted(body, base);
  const errors: FieldErrors = {};
  if (values.time !== "" && values.date === "") errors.date = "填了时间就要填日期";
  else if (values.date === "" || !realDate(values.date)) errors.date = "日期不对";
  const timeOk = values.time === "" || realClock(values.time);
  if (errors.date !== undefined || !timeOk) return { values, errors, fields: null };
  return { values, errors, fields: { date: values.date, time: values.time === "" ? null : values.time } };
}
