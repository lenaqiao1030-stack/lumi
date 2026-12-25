import { escapeHtml } from "../../page/render.js";
import { shiftDate } from "../../pa/attention.js";
import { localDate } from "../../pa/clock.js";
import { REMINDS, type Remind } from "../../schemas/chat.js";
import { remindLabel } from "../../pa/chat.js";
import { knownRemind, remindMs } from "../../pa/remind.js";
import { dayNumbers, isAnytime, isOnceADay, nextRepeatRemind, nextRepeatStart, onceADay, repeatSummary, repeatTimes, repeatToday } from "../../pa/repeat.js";
import { sortedOpen, timeLabel } from "../../pa/todos.js";
import {
  activeTodoWatches,
  latestLine,
  liveLine,
  materialLine,
  NO_LIVE,
  latestPage,
  RECORD_LIMIT,
  runsForWatches,
  type LiveWork,
} from "../../pa/watch-view.js";
import {
  goalsFileSchema,
  materialsFileSchema,
  todosFileSchema,
  watchesFileSchema,
  type Material,
  type Run,
  type Todo,
  type Watch,
} from "../../schemas/index.js";
import type { Store } from "../../store/index.js";
import { nearLabel, whenText } from "../../pa/when.js";
import { COPY, dateLabel } from "../copy.js";
import { renderPage } from "./layout.js";
import { renderDateLink } from "./date-link.js";
import { dialog, hint, postForm, type FormButton } from "./parts.js";
import { lookedHtml, recordsHtml } from "./watch-records.js";

export interface FieldErrors {
  title?: string;
  date?: string;
  to?: string;
}

export interface EditValues {
  title: string;
  date: string;
  time: string;
  remind: string;
  goalId: string;
  everyMinutes: string;
  from: string;
  to: string;
  days: string;
}

export interface OnceFields {
  title: string;
  date: string | null;
  time: string | null;
  remind: Todo["remind"];
  goalId: string | null;
}

export interface RepeatFields {
  title: string;
  repeat: NonNullable<Todo["repeat"]>;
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
  repeat: Todo["repeat"];
  goalId: string | null;
  goalTitle: string | null;
  label: { text: string; tone: "soon" | "overdue" | "plain" } | null;
  progress: string | null;
  achieved: boolean;
  offText: string | null;
  lumi: boolean;
  activeWatches: number;
  materialTitles: string[];
  savedCount: number;
  first: boolean;
  last: boolean;
}

export interface TodoPageData {
  open: TodoRow[];
  doneToday: { id: string; title: string }[];
  goals: { id: string; title: string }[];
  rows: Map<string, TodoRow>;
}

export interface TodoDialogState {
  kind: "edit" | "delete" | "date" | "note";
  row: TodoRow;
  /** 要去掉的那条补充 */
  note?: { at: number; text: string };
  values: EditValues;
  errors: FieldErrors;
}

/** 星期几按 1（周一）到 7（周日）写，和存的一样 */
const DAY_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;
const PICKED_DAYS = /^[1-7](?:,[1-7])*$/;

function clockText(now: Date): string {
  const hour = String(now.getHours()).padStart(2, "0");
  const minute = String(now.getMinutes()).padStart(2, "0");
  return hour + ":" + minute;
}

function sampleDate(days: NonNullable<Todo["repeat"]>["days"]): string {
  const target = (dayNumbers(days)[0] ?? 1) % 7;
  for (let index = 0; index < 7; index += 1) {
    const date = new Date(Date.UTC(2026, 0, 1 + index));
    if (date.getUTCDay() === target) return date.toISOString().slice(0, 10);
  }
  return "2026-01-05";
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
    remind: knownRemind(row.remind),
    goalId: row.goalId ?? "",
    everyMinutes: String(row.repeat?.everyMinutes ?? 60),
    from: row.repeat?.from ?? "",
    to: row.repeat?.to ?? "",
    days: String(row.repeat?.days ?? "weekdays"),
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
    let progress: string | null = null;
    let achieved = false;
    let offText: string | null = null;
    let savedCount = 0;
    if (todo.kind === "repeat" && todo.repeat !== null) {
      const info = repeatToday(todo, today);
      savedCount = repeatTimes(todo.repeat, sampleDate(todo.repeat.days));
      if (info.state === "off") {
        const next = nextRepeatStart(todo.repeat, today);
        progress = "0/" + String(repeatTimes(todo.repeat, next.date));
        const from = whenText(next.date, next.time === "" ? null : next.time, today);
        offText = next.time === "" ? COPY.todoRepeatOffAnytime(from) : COPY.todoRepeatOff(from);
      } else {
        progress = String(info.done) + "/" + String(info.planned);
        achieved = info.state === "achieved";
      }
    }
    return {
      id: todo.id,
      title: todo.title,
      kind: todo.kind,
      status: todo.status === "done" ? "done" : "open",
      date: todo.date,
      time: todo.time,
      remind: todo.remind,
      repeat: todo.repeat,
      goalId: todo.goalId,
      goalTitle: goal === undefined ? null : goal.title,
      label: timeLabel(todo, today, nowTime),
      progress,
      achieved,
      offText,
      lumi: relatedWatches.length > 0 || relatedMaterials.length > 0,
      activeWatches: relatedWatches.length,
      materialTitles: relatedMaterials.map((item) => item.title),
      savedCount,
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

function radios(name: string, options: readonly { value: string; label: string }[], current: string): string {
  return options
    .map((option) => {
      const checked = option.value === current ? " checked" : "";
      return `<label><input type="radio" name="${name}" value="${escapeHtml(option.value)}"${checked}>${escapeHtml(option.label)}</label>`;
    })
    .join("");
}

function errorText(text: string | undefined): string {
  return text === undefined ? "" : `<p>${escapeHtml(text)}</p>`;
}

function formButton(label: string, role: FormButton["role"], ariaLabel?: string, pressed?: boolean): FormButton {
  return ariaLabel === undefined ? { label, role } : { label, role, ariaLabel, pressed };
}

function menu(row: TodoRow, csrf: string, ret: string, place: "board" | "detail", now: Date): string {
  const links: string[] = [];
  links.push(`<a class="menu-item" href="?dialog=edit:${row.id}">${escapeHtml(COPY.todoEditLink)}</a>`);
  if (row.kind === "once" && row.status === "open") {
    links.push(renderDateLink({ todo: row, date: row.date, time: row.time, now, csrf, ret, className: "menu-item" }));
  }
  if (place === "board" && !row.first) {
    links.push(postForm({
      action: `/todos/${row.id}/reorder`,
      csrf,
      fields: { ret, dir: "up" },
      buttons: [formButton(COPY.todoMoveUp, "menu")],
    }));
  }
  if (place === "board" && !row.last) {
    links.push(postForm({
      action: `/todos/${row.id}/reorder`,
      csrf,
      fields: { ret, dir: "down" },
      buttons: [formButton(COPY.todoMoveDown, "menu")],
    }));
  }
  links.push(`<a class="menu-item-danger" href="?dialog=delete:${row.id}">${escapeHtml(COPY.todoDelete)}</a>`);
  return `<details class="menu"><summary aria-label="${escapeHtml(COPY.todoMore)}">···</summary>${links.join("")}</details>`;
}

/** 一天一次的，和一次性待办一样点一下就完成；一天几次的写进度 */
function repeatLead(row: TodoRow, csrf: string, ret: string): string {
  if (row.repeat === null || !isOnceADay(row.repeat) || row.offText !== null) return `<span class="todo-progress">${escapeHtml(row.progress ?? "")}</span>`;
  if (row.achieved) return `<span class="todo-progress">${escapeHtml(COPY.todoMarked)}</span>`;
  return postForm({
    action: `/todos/${row.id}/tick`,
    csrf,
    fields: { ret },
    buttons: [formButton(COPY.todoMark, "secondary", COPY.todoTickOne(row.title))],
  });
}

function rowHtml(row: TodoRow, csrf: string, ret: string, now: Date): string {
  const lead = row.kind === "once"
    ? postForm({
        action: `/todos/${row.id}/done`,
        csrf,
        fields: { ret },
        buttons: [formButton(COPY.todoMark, "secondary", COPY.todoMarkDone(row.title))],
      })
    : repeatLead(row, csrf, ret);
  const achieved = row.achieved ? `<span class="muted">${escapeHtml(COPY.todoAchieved)}</span>` : "";
  const off = row.offText === null ? "" : `<span class="muted">${escapeHtml(row.offText)}</span>`;
  const dot = row.lumi
    ? `<span class="lumi-dot" title="${escapeHtml(COPY.todoLumi)}" aria-label="${escapeHtml(COPY.todoLumi)}"></span>`
    : "";
  const often = row.repeat !== null && isOnceADay(row.repeat) ? `<span class="label-plain">${escapeHtml(repeatSummary(row.repeat))}</span>` : "";
  const label = row.label === null ? often : `<span class="label-${row.label.tone}">${escapeHtml(row.label.text)}</span>`;
  const title = `<a href="/todos/${row.id}">${escapeHtml(row.title)}</a>${achieved}${off}`;
  return `<li class="todo-row" id="todo-${row.id}">${lead}${title}${dot}${label}${menu(row, csrf, ret, "board", now)}</li>`;
}

export function renderTodoList(
  rows: readonly TodoRow[],
  csrf: string,
  ret: string,
  now: Date,
  cards: ReadonlyMap<string, string> = new Map(),
): string {
  if (rows.length === 0) return "";
  return `<ul>${rows.map((row) => rowHtml(row, csrf, ret, now) + (cards.get(row.id) ?? "")).join("")}</ul>`;
}

export function renderTodoBlock(data: TodoPageData, csrf: string, now: Date, cards?: ReadonlyMap<string, string>): string {
  const open = data.open.length === 0
    ? `<p>${escapeHtml(COPY.todoEmpty)}</p>`
    : renderTodoList(data.open, csrf, "/", now, cards);
  const done = data.doneToday.length === 0
    ? ""
    : `<details><summary>${escapeHtml(COPY.todoDoneSummary(data.doneToday.length))}</summary><ul>${data.doneToday
        .map((item) => {
          const button = postForm({
            action: `/todos/${item.id}/undo-done`,
            csrf,
            fields: { ret: "/" },
            buttons: [formButton(COPY.todoMarked, "secondary", COPY.todoMarkUndone(item.title), true)],
          });
          return `<li>${button}<span>${escapeHtml(item.title)}</span></li>`;
        })
        .join("")}</ul></details>`;
  return `<section class="todos"><h2>${escapeHtml(COPY.todoTitle)}</h2>${open}<p><a href="/chat">${escapeHtml(COPY.todoAdd)}</a></p>${done}</section>`;
}

function goalRadios(goals: readonly { id: string; title: string }[], current: string): string {
  const options = [...goals.map((goal) => ({ value: goal.id, label: goal.title })), { value: "", label: COPY.todoNoGoal }];
  return radios("goalId", options, current);
}

const REMIND_LABEL: Record<Remind, string> = {
  at_time: COPY.todoRemindAt,
  before_10: COPY.todoRemind10,
  before_30: COPY.todoRemind30,
  hour_before: COPY.todoRemindHour,
  same_day_0800: COPY.todoRemindSameDay + " " + COPY.clock0800,
  prev_day_2000: COPY.todoRemindPrevDay + " " + COPY.clock2000,
  none: COPY.todoRemindNone,
};

function remindRadios(current: string): string {
  return radios("remind", REMINDS.map((value) => ({ value, label: REMIND_LABEL[value] })), current);
}

function inputField(id: string, label: string, control: string, error?: string): string {
  return `<div><label for="${id}">${escapeHtml(label)}</label>${control}${errorText(error)}</div>`;
}

function textControl(id: string, name: string, type: string, value: string, extra = ""): string {
  return `<input id="${id}" name="${name}" type="${type}" value="${escapeHtml(value)}"${extra}>`;
}

function onceBody(row: TodoRow, values: EditValues, errors: FieldErrors, goals: readonly { id: string; title: string }[]): string {
  const titleId = "title-" + row.id;
  const dateId = "date-" + row.id;
  const timeId = "time-" + row.id;
  return [
    inputField(titleId, COPY.todoFieldTitle, textControl(titleId, "title", "text", values.title, ' maxlength="60" required'), errors.title),
    inputField(dateId, COPY.todoFieldDate, textControl(dateId, "date", "date", values.date), errors.date),
    inputField(timeId, COPY.todoFieldTime, textControl(timeId, "time", "time", values.time)),
    `<div><p>${escapeHtml(COPY.todoFieldRemind)}</p>${remindRadios(values.remind)}</div>`,
    `<div><p>${escapeHtml(COPY.todoFieldGoal)}</p>${goalRadios(goals, values.goalId)}</div>`,
  ].join("");
}

function repeatBody(row: TodoRow, values: EditValues, errors: FieldErrors, goals: readonly { id: string; title: string }[]): string {
  if (row.repeat !== null && isOnceADay(row.repeat)) return dailyBody(row, row.repeat, values, errors, goals);
  const titleId = "title-" + row.id;
  const fromId = "from-" + row.id;
  const toId = "to-" + row.id;
  return [
    inputField(titleId, COPY.todoFieldTitle, textControl(titleId, "title", "text", values.title, ' maxlength="60" required'), errors.title),
    `<div><p>${escapeHtml(COPY.todoFieldInterval)}</p>${radios("everyMinutes", [
      { value: "30", label: COPY.todoEvery30 },
      { value: "60", label: COPY.todoEvery60 },
      { value: "120", label: COPY.todoEvery120 },
    ], values.everyMinutes)}</div>`,
    inputField(fromId, COPY.todoFieldFrom, textControl(fromId, "from", "time", values.from)),
    inputField(toId, COPY.todoFieldTo, textControl(toId, "to", "time", values.to), errors.to),
    `<div><p>${escapeHtml(COPY.todoFieldDays)}</p>${radios("days", [
      { value: "weekdays", label: COPY.todoWeekdays },
      { value: "everyday", label: COPY.todoEveryday },
      { value: "weekends", label: COPY.todoWeekends },
      ...(PICKED_DAYS.test(String(row.repeat?.days)) ? [{ value: String(row.repeat?.days), label: dayNumbers(row.repeat?.days ?? "everyday").map((day) => DAY_NAMES[day - 1] ?? "").join("、") }] : []),
    ], values.days)}</div>`,
    `<p class="muted">${escapeHtml(COPY.todoRepeatCount(row.savedCount))}</p>`,
    `<div><p>${escapeHtml(COPY.todoFieldGoal)}</p>${goalRadios(goals, values.goalId)}</div>`,
  ].join("");
}

/** 一天一次的：改几点、星期几 */
function dailyBody(row: TodoRow, repeat: NonNullable<Todo["repeat"]>, values: EditValues, errors: FieldErrors, goals: readonly { id: string; title: string }[]): string {
  const titleId = "title-" + row.id;
  const fromId = "from-" + row.id;
  const picked = PICKED_DAYS.test(values.days) ? values.days.split(",").map(Number) : values.days === "" ? [] : dayNumbers(repeat.days);
  const boxes = DAY_NAMES.map((name, index) => `<label><input type="checkbox" name="day" value="${String(index + 1)}"${picked.includes(index + 1) ? " checked" : ""}>${name}</label>`).join("");
  return [
    inputField(titleId, COPY.todoFieldTitle, textControl(titleId, "title", "text", values.title, ' maxlength="60" required'), errors.title),
    `<input type="hidden" name="once" value="1">`,
    inputField(fromId, COPY.todoFieldRepeatTime, textControl(fromId, "from", "time", isAnytime(repeat) && values.from === repeat.from ? "" : values.from)),
    `<div><p>${escapeHtml(COPY.todoFieldDays)}</p>${boxes}${errorText(errors.to)}</div>`,
    `<div><p>${escapeHtml(COPY.todoFieldGoal)}</p>${goalRadios(goals, values.goalId)}</div>`,
  ].join("");
}

export function deleteNote(row: Pick<TodoRow, "activeWatches" | "materialTitles">): string | null {
  const watches = row.activeWatches > 0 ? COPY.todoWatchesStop(row.activeWatches) : null;
  const title = row.materialTitles[0];
  const materials = row.materialTitles.length > 1
    ? COPY.todoMaterials(row.materialTitles.length)
    : title === undefined
      ? null
      : COPY.todoMaterialOne(title);
  if (watches !== null && materials !== null) return watches + "，" + materials;
  if (watches !== null) return watches + "。";
  return materials;
}

export function renderTodoDialog(input: {
  state: TodoDialogState;
  csrf: string;
  ret: string;
  closeHref: string;
  goals: readonly { id: string; title: string }[];
}): string {
  const { state, csrf, ret, closeHref, goals } = input;
  const row = state.row;
  if (state.kind === "delete") {
    const note = deleteNote(row);
    return dialog({
      id: "delete-" + row.id,
      title: COPY.todoDeleteTitle(row.title),
      body: note === null ? "" : `<p>${escapeHtml(note)}</p>`,
      actions: postForm({
        action: `/todos/${row.id}/delete`,
        csrf,
        fields: { ret: "/" },
        buttons: [formButton(COPY.todoDelete, "danger")],
      }),
      closeHref,
    });
  }
  if (state.kind === "note") {
    const note = state.note ?? { at: -1, text: "" };
    return dialog({
      id: "note-" + row.id,
      title: COPY.noteDropTitle,
      body: `<p>${escapeHtml(note.text)}</p>`,
      actions: postForm({
        action: `/todos/${row.id}/note`,
        csrf,
        fields: { at: String(note.at), text: note.text },
        buttons: [formButton(COPY.noteDrop, "danger")],
      }),
      closeHref,
    });
  }
  if (state.kind === "date") {
    const dateId = "date-" + row.id;
    const timeId = "time-" + row.id;
    return dialog({
      id: "date-" + row.id,
      title: COPY.todoDateTitle(row.title),
      body: "",
      actions: postForm({
        action: `/todos/${row.id}/date`,
        csrf,
        fields: { ret },
        body: [
          inputField(dateId, COPY.todoFieldDate, textControl(dateId, "date", "date", state.values.date, " required"), state.errors.date),
          inputField(timeId, COPY.todoFieldTime, textControl(timeId, "time", "time", state.values.time)),
        ].join(""),
        buttons: [formButton(COPY.todoConfirm, "primary")],
      }),
      closeHref,
    });
  }
  const editingRepeat = row.kind === "repeat";
  return dialog({
    id: "edit-" + row.id,
    title: editingRepeat ? COPY.todoEditRepeat : COPY.todoEdit,
    body: "",
    actions: postForm({
      action: `/todos/${row.id}/edit`,
      csrf,
      fields: { ret },
      body: editingRepeat ? repeatBody(row, state.values, state.errors, goals) : onceBody(row, state.values, state.errors, goals),
      buttons: [formButton(COPY.todoSave, "primary")],
    }),
    closeHref,
  });
}

export function renderTodoWatchSection(input: {
  todoId: string;
  userId: string;
  watches: readonly Watch[];
  runs: readonly Run[];
  live?: LiveWork;
  now: Date;
}): string {
  const related = input.watches.filter((watch) => watch.userId === input.userId && watch.todoId === input.todoId);
  const runs = runsForWatches(related, input.runs, input.userId);
  const active = activeTodoWatches(input.watches, input.todoId, input.userId);
  if (active.length === 0 && runs.length === 0) return "";
  const rows = active.map((watch) => {
    const auto = watch.source === "auto" ? `<span>${escapeHtml(COPY.watchAuto)}</span>` : "";
    const own = runs.filter((run) => run.watchId === watch.id);
    const doing = liveLine(input.live ?? NO_LIVE, watch.id, input.now);
    const line = doing === null ? lookedHtml(latestLine(own, input.now), latestPage(own)) : escapeHtml(doing);
    return `<li><p>${escapeHtml(watch.query)}${auto}</p><p>${line}</p></li>`;
  });
  const list = rows.length === 0 ? "" : `<ul>${rows.join("")}</ul>`;
  const log = recordsHtml(related, runs, RECORD_LIMIT);
  return `<section><div class="news-head"><h2>${escapeHtml(COPY.watchActive)}</h2><a href="/watches">${escapeHtml(COPY.watchManage)}</a></div>${list}${log}</section>`;
}

/** 几点提醒，写出具体时刻；做完的不写 */
function remindLine(row: TodoRow, now: Date): string {
  if (row.status !== "open") return "";
  let text: string = COPY.todoRemindNone;
  if (row.repeat !== null) {
    const next = nextRepeatRemind(row.repeat, localDate(now), clockText(now));
    if (next !== null) text = COPY.todoRemindFrom(nearLabel(next.date, next.time, now));
  } else {
    const ms = remindMs(row, row.remind);
    text = remindLabel(row, row.remind, now) + (ms !== null && ms <= now.getTime() ? COPY.todoRemindPast : "");
  }
  return `<p class="muted">${escapeHtml(COPY.todoFieldRemind)} ${escapeHtml(text)}</p>`;
}

function metaLine(row: TodoRow, now: Date): string {
  const parts: string[] = [];
  if (row.status === "done") parts.push(COPY.todoDonePrefix);
  if (row.kind === "repeat" && row.repeat !== null) parts.push(repeatSummary(row.repeat));
  else if (row.date !== null) parts.push(nearLabel(row.date, row.time, now));
  const head = parts.join(" · ");
  const goal = row.goalTitle === null || row.goalId === null
    ? ""
    : `${head.length > 0 ? " · " : ""}<a href="/goals/${row.goalId}">${escapeHtml(row.goalTitle)}</a>`;
  if (head.length === 0 && goal.length === 0) return "";
  return `<p class="muted">${escapeHtml(head)}${goal}</p>`;
}

function briefDayLabel(updatedAt: string, now: Date): string {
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

function sourceMarks(materialId: string, sourceIds: readonly string[]): string {
  return sourceIds
    .map((id) => `<a href="#src-${escapeHtml(materialId)}-${escapeHtml(id)}">[${escapeHtml(id)}]</a>`)
    .join("");
}

function renderBriefBlock(material: Material, now: Date): string {
  if (material.content.type !== "brief") return "";
  const recent =
    material.content.recent.length === 0
      ? ""
      : `<h3>${escapeHtml(COPY.materialsRecent)}</h3><ul>${material.content.recent
          .map((item) => {
            const decision = item.needsDecision ? ` · <a href="/">${escapeHtml(COPY.materialsPending)}</a>` : "";
            return `<li><p>${escapeHtml(item.text)}${sourceMarks(material.id, item.sourceIds)}${decision}</p></li>`;
          })
          .join("")}</ul>`;
  const questions =
    material.content.questions.length === 0
      ? ""
      : `<h3>${escapeHtml(COPY.materialsPrepare)}</h3><ul>${material.content.questions
          .map((item) => `<li><p>${escapeHtml(item.text)}</p></li>`)
          .join("")}</ul>`;
  const notes = material.content.notes ?? [];
  const notesBlock =
    notes.length === 0
      ? ""
      : `<h3 id="notes">${escapeHtml(COPY.materialsNotes)}</h3><ul>${notes
          .map((item, index) => {
            const drop = material.todoId === null ? "" : ` <a class="muted" href="/todos/${material.todoId}?dialog=note:${String(index)}">${escapeHtml(COPY.noteDrop)}</a>`;
            return `<li><p>${escapeHtml(item.text)}${sourceMarks(material.id, item.sourceIds)}${drop}</p></li>`;
          })
          .join("")}</ul>`;
  const sources = material.sources
    .map((source) => {
      const href = httpHref(source.url);
      const title =
        href === null
          ? escapeHtml(source.title)
          : `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.title)}</a>`;
      return `<span id="src-${escapeHtml(material.id)}-${escapeHtml(source.id)}">${escapeHtml(source.id)} · ${title}</span>`;
    })
    .join(" ");
  const sourceLine = sources.length === 0 ? "" : `<p>${sources}</p>`;
  return [
    "<section>",
    `<div class="news-head"><h2>${escapeHtml(COPY.materialsTitle)}</h2>${hint(COPY.materialsHint)}</div>`,
    `<p>${escapeHtml(COPY.materialsBrief(briefDayLabel(material.updatedAt, now)))}</p>`,
    recent,
    questions,
    notesBlock,
    sourceLine,
    "</section>",
  ].join("");
}

export function renderTodoMaterials(input: {
  todoId: string;
  userId: string;
  materials: readonly Material[];
  /** 还没有资料时：正在备，或者额度用完了 */
  doing?: string | null;
  now: Date;
}): string {
  const brief = input.materials.find(
    (item) => item.userId === input.userId && item.todoId === input.todoId && item.type === "brief",
  );
  if (brief === undefined) {
    if (input.doing == null) return "";
    return `<section><h2>${escapeHtml(COPY.materialsTitle)}</h2><p>${escapeHtml(input.doing)}</p></section>`;
  }
  return renderBriefBlock(brief, input.now);
}

export function renderTodoDetailPage(input: {
  row: TodoRow;
  csrf: string;
  userId: string;
  now: Date;
  watches: readonly Watch[];
  runs: readonly Run[];
  materials?: readonly Material[];
  live?: LiveWork;
  dialog?: string;
  toast?: string;
  top?: string;
}): string {
  const row = input.row;
  const live = input.live ?? NO_LIVE;
  const watched = activeTodoWatches(input.watches, row.id, input.userId).map((watch) => watch.id);
  // 下面的追踪已经说了额度用完，这里不再说一遍
  const said = watched.some((id) => liveLine(live, id, input.now) !== null);
  const body = [
    `<p><a href="/">${escapeHtml(COPY.backBoard)}</a></p>`,
    `<header class="todo-head"><h1>${escapeHtml(row.title)}</h1>${menu(row, input.csrf, `/todos/${row.id}`, "detail", input.now)}</header>`,
    metaLine(row, input.now),
    remindLine(row, input.now),
    renderTodoMaterials({
      todoId: row.id,
      userId: input.userId,
      materials: input.materials ?? [],
      doing: live.checking.has(row.id) || !said ? materialLine(live, row.id, input.now) : null,
      now: input.now,
    }),
    renderTodoWatchSection({
      todoId: row.id,
      userId: input.userId,
      watches: input.watches,
      runs: input.runs,
      live,
      now: input.now,
    }),
  ].join("");
  return renderPage({
    title: COPY.todoDetailTitle(row.title),
    nav: "other",
    body,
    bubble: { label: row.title, ctx: "todo:" + row.id },
    live: [row.id, ...watched].some((id) => live.checking.has(id)),
    dialog: input.dialog,
    toast: input.toast,
    top: input.top,
  });
}

function posted(body: URLSearchParams, base: EditValues): EditValues {
  return {
    title: (body.get("title") ?? base.title).trim(),
    date: body.get("date") ?? base.date,
    time: body.get("time") ?? base.time,
    remind: body.get("remind") ?? base.remind,
    goalId: body.get("goalId") ?? base.goalId,
    everyMinutes: body.get("everyMinutes") ?? base.everyMinutes,
    from: body.get("from") ?? base.from,
    to: body.get("to") ?? base.to,
    days: body.get("days") ?? base.days,
  };
}

function goalField(value: string): string | null | undefined {
  if (value === "") return null;
  return /^g_[a-z0-9]{12}$/.test(value) ? value : undefined;
}

function titleError(title: string): string | undefined {
  if (title.length === 0) return COPY.todoTitleEmpty;
  if (Array.from(title).length > 60) return COPY.todoTitleLong;
  return undefined;
}

export function readOnceEdit(body: URLSearchParams, base: EditValues): { values: EditValues; errors: FieldErrors; fields: OnceFields | null } {
  const values = posted(body, base);
  const errors: FieldErrors = {};
  const title = titleError(values.title);
  if (title !== undefined) errors.title = title;
  if (values.date !== "" && !realDate(values.date)) errors.date = COPY.todoDateBad;
  else if (values.time !== "" && values.date === "") errors.date = COPY.todoTimeNeedsDate;
  const remind = REMINDS.find((item) => item === values.remind);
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

function readDailyEdit(body: URLSearchParams, values: EditValues, errors: FieldErrors, titleOk: boolean): { values: EditValues; errors: FieldErrors; fields: RepeatFields | null } {
  const days = body.getAll("day").map(Number).filter((day) => Number.isInteger(day) && day >= 1 && day <= 7);
  const next = { ...values, days: days.join(",") };
  if (days.length === 0) errors.to = COPY.todoDaysNeeded;
  const goalId = goalField(values.goalId);
  const timeOk = values.from === "" || realClock(values.from);
  if (!titleOk || days.length === 0 || goalId === undefined || !timeOk) return { values: next, errors, fields: null };
  return { values: next, errors, fields: { title: values.title, repeat: onceADay(days, values.from === "" ? null : values.from), goalId } };
}

export function readRepeatEdit(body: URLSearchParams, base: EditValues): { values: EditValues; errors: FieldErrors; fields: RepeatFields | null } {
  const values = posted(body, base);
  const errors: FieldErrors = {};
  const title = titleError(values.title);
  if (title !== undefined) errors.title = title;
  if (body.get("once") === "1") return readDailyEdit(body, values, errors, title === undefined);
  const every = values.everyMinutes === "30" ? 30 : values.everyMinutes === "60" ? 60 : values.everyMinutes === "120" ? 120 : null;
  const days = values.days === "weekdays" || values.days === "everyday" || values.days === "weekends"
    ? values.days
    : PICKED_DAYS.test(values.days) ? values.days.split(",").map(Number) : null;
  if (values.from === "" || values.to === "" || !realClock(values.from) || !realClock(values.to) || values.from >= values.to) {
    errors.to = COPY.todoRange;
  }
  const goalId = goalField(values.goalId);
  if (title !== undefined || errors.to !== undefined || every === null || days === null || goalId === undefined) {
    return { values, errors, fields: null };
  }
  return {
    values,
    errors,
    fields: { title: values.title, repeat: { everyMinutes: every, from: values.from, to: values.to, days }, goalId },
  };
}

export function readDateChange(body: URLSearchParams, base: EditValues): { values: EditValues; errors: FieldErrors; fields: DateFields | null } {
  const values = posted(body, base);
  const errors: FieldErrors = {};
  if (values.time !== "" && values.date === "") errors.date = COPY.todoTimeNeedsDate;
  else if (values.date === "" || !realDate(values.date)) errors.date = COPY.todoDateBad;
  const timeOk = values.time === "" || realClock(values.time);
  if (errors.date !== undefined || !timeOk) return { values, errors, fields: null };
  return { values, errors, fields: { date: values.date, time: values.time === "" ? null : values.time } };
}
