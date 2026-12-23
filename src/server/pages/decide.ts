import { clashOf, hasReplay, nearLabel, overduePlan } from "../../pa/decide.js";
import { localDate } from "../../pa/clock.js";
import { escapeHtml } from "../../page/render.js";
import type { Run, Suggestion, Todo } from "../../schemas/index.js";
import { COPY } from "../copy.js";
import { postForm, type FormButton } from "./parts.js";

/** 要你定的一件事:没有脚本时是一张卡片,有脚本时是一个泡泡。按钮上写的就是点了以后的结果。 */

const SHORT_TITLE = 8;

export interface DecideInput {
  todos: readonly Todo[];
  runs: readonly Run[];
  userId: string;
  now: Date;
  csrf: string;
}

function dateHref(todoId: string, date: string, time: string | null): string {
  const href = "/?dialog=date:" + todoId + "&d=" + date;
  return time === null || time.length === 0 ? href : href + "&t=" + time;
}

function act(card: Suggestion, action: "change" | "replay" | "keep", label: string, role: FormButton["role"], csrf: string, date?: string): string {
  return postForm({
    action: `/suggestions/${card.id}/${action}`,
    csrf,
    fields: { ret: "/", ...(date === undefined ? {} : { date }) },
    buttons: [{ label, role }],
  });
}

function dateLink(href: string): string {
  return `<p><a href="${escapeHtml(href)}">${escapeHtml(COPY.suggestChangeDate)}</a></p>`;
}

function article(input: { id: string; kind: string; todo: Todo; moved: string; lines: readonly string[]; actions: string }): string {
  const lines = input.lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  return `<article class="suggestion" data-id="${escapeHtml(input.id)}" data-kind="${input.kind}" data-todo="${escapeHtml(input.todo.id)}" data-title="${escapeHtml(input.todo.title)}" data-moved="${escapeHtml(input.moved)}">${lines}${input.actions}</article>`;
}

function changeArticle(card: Suggestion, todo: Todo, input: DecideInput): string {
  const date = card.proposedDate;
  if (date === null) return "";
  const when = nearLabel(date, card.proposedTime, input.now);
  const run = card.runId === null ? undefined : input.runs.find((item) => item.id === card.runId && item.userId === input.userId);
  const source = run?.sources[0]?.title ?? "";
  const clash = clashOf(card, input.todos);
  const replay = clash !== null && hasReplay(run);
  // 撞期时,规则算出来的那句最要紧,放成标题
  const lines = clash === null
    ? [COPY.suggestPending(todo.title), card.headline]
    : [COPY.suggestPending(todo.title), COPY.suggestClash(when, clash.title), replay ? COPY.suggestHasReplay : card.headline];
  if (source.length > 0) lines.push(COPY.suggestSource(source));
  const earlier = todo.date !== null && date < todo.date;
  const moved = clash !== null
    ? COPY.bubbleClash(Array.from(clash.title).length <= SHORT_TITLE ? clash.title : COPY.bubbleOther)
    : earlier ? COPY.suggestEarlier(when) : COPY.suggestMoved(when);
  const actions =
    (replay ? act(card, "replay", COPY.suggestReplay, "primary", input.csrf) : "") +
    act(card, "change", COPY.suggestMoved(when), replay ? "secondary" : "primary", input.csrf) +
    act(card, "keep", COPY.suggestKeep, "secondary", input.csrf) +
    dateLink(dateHref(todo.id, date, card.proposedTime));
  return article({ id: card.id, kind: clash === null ? "change" : "clash", todo, moved, lines, actions });
}

function overdueArticle(card: Suggestion, todo: Todo, input: DecideInput): string {
  if (todo.date === null) return "";
  const plan = overduePlan(todo, input.todos, input.now);
  const due = COPY.suggestDue(nearLabel(todo.date, null, input.now));
  const when = nearLabel(plan.date, null, input.now);
  const next = plan.next === null || plan.next.date === null ? null : { title: plan.next.title, when: nearLabel(plan.next.date, null, input.now) };
  const done = postForm({
    action: `/todos/${todo.id}/done`,
    csrf: input.csrf,
    fields: { ret: "/" },
    buttons: [{ label: COPY.suggestDone, role: "secondary" }],
  });
  return article({
    id: card.id,
    kind: "overdue",
    todo,
    moved: due,
    lines: [COPY.suggestPending(todo.title), next === null ? COPY.suggestOverdue(due, when) : COPY.suggestOverdueNext(due, next.when, next.title)],
    actions:
      act(card, "change", COPY.suggestMoved(when), "primary", input.csrf, plan.date) +
      done +
      `<a class="btn-secondary" href="/?dialog=delete:${todo.id}">${escapeHtml(COPY.todoDelete)}</a>` +
      dateLink(dateHref(todo.id, plan.date, todo.time)),
  });
}

export function renderDecideArticle(card: Suggestion, todo: Todo, input: DecideInput): string {
  if (card.kind === "time_change") return changeArticle(card, todo, input);
  if (card.kind === "overdue" && todo.date !== null && todo.date < localDate(input.now)) return overdueArticle(card, todo, input);
  return "";
}

/** 做完了:看板上的「怎么样了?」。说一句,进对话;不想说就跳过。 */
export function renderAskArticle(input: { goalId: string; todo: Todo; csrf: string; skipHref: string }): string {
  const form = postForm({
    action: "/chat",
    csrf: input.csrf,
    fields: { ctx: "goal:" + input.goalId },
    buttons: [{ label: COPY.chatSend, role: "primary" }],
    body: `<input name="text" maxlength="500" required aria-label="${escapeHtml(COPY.askHow)}">`,
  });
  return article({
    id: "ask_" + input.todo.id,
    kind: "done",
    todo: input.todo,
    moved: COPY.askHow,
    lines: [COPY.askDone(input.todo.title), COPY.askHow],
    actions: `${form}<p><a data-skip href="${escapeHtml(input.skipHref)}">${escapeHtml(COPY.askSkip)}</a></p>`,
  });
}
