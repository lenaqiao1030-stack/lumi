import { clashOf, hasReplay, overduePlan } from "../../pa/decide.js";
import { nearLabel } from "../../pa/when.js";
import { localDate } from "../../pa/clock.js";
import { nextMonthDay } from "../../pa/goal-due.js";
import { escapeHtml } from "../../page/render.js";
import type { Goal, Run, Suggestion, Todo } from "../../schemas/index.js";
import { COPY } from "../copy.js";
import { renderDateLink } from "./date-link.js";
import { postForm, type FormButton } from "./parts.js";

/** 要你定的一件事:没有脚本时是一张卡片,有脚本时是一个泡泡。按钮文字写死;新时间写在卡片和泡泡上。 */

const SHORT_TITLE = 8;

export interface DecideInput {
  todos: readonly Todo[];
  runs: readonly Run[];
  userId: string;
  now: Date;
  csrf: string;
}

function act(card: Suggestion, action: "replay" | "keep", label: string, role: FormButton["role"], csrf: string): string {
  return postForm({
    action: `/suggestions/${card.id}/${action}`,
    csrf,
    fields: { ret: "/" },
    buttons: [{ label, role }],
  });
}

/** 「改日期」打开日期选择,建议的日期和时间已经选好 */
function changeDate(card: Suggestion, todo: Todo, date: string, time: string | null, role: "primary" | "secondary", input: DecideInput): string {
  return renderDateLink({ todo, date, time, now: input.now, csrf: input.csrf, ret: "/", className: `btn-${role}`, cardId: card.id });
}

function article(input: { id: string; kind: string; todo: Pick<Todo, "id" | "title">; moved: string; note?: string; lines: readonly string[]; actions: string }): string {
  const lines = input.lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  return `<article class="suggestion" data-id="${escapeHtml(input.id)}" data-kind="${input.kind}" data-todo="${escapeHtml(input.todo.id)}" data-title="${escapeHtml(input.todo.title)}" data-moved="${escapeHtml(input.moved)}" data-note="${escapeHtml(input.note ?? "")}">${lines}${input.actions}</article>`;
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
  const earlier = todo.date !== null && date < todo.date;
  const moved = clash !== null ? when : earlier ? COPY.suggestEarlier(when) : COPY.suggestMoved(when);
  const lines = clash === null
    ? [COPY.suggestPending(todo.title), card.headline, moved]
    : [COPY.suggestPending(todo.title), COPY.suggestClash(when, clash.title), replay ? COPY.suggestHasReplay : card.headline];
  if (source.length > 0) lines.push(COPY.suggestSource(source));
  const note = clash === null ? "" : COPY.bubbleClash(Array.from(clash.title).length <= SHORT_TITLE ? clash.title : COPY.bubbleOther);
  const actions =
    (replay ? act(card, "replay", COPY.suggestReplay, "primary", input.csrf) : "") +
    changeDate(card, todo, date, card.proposedTime, replay ? "secondary" : "primary", input) +
    act(card, "keep", COPY.suggestKeep, "secondary", input.csrf);
  return article({ id: card.id, kind: clash === null ? "change" : "clash", todo, moved, note, lines, actions });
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
      changeDate(card, todo, plan.date, todo.time, "primary", input) +
      done +
      `<a class="btn-secondary" href="/?dialog=delete:${todo.id}">${escapeHtml(COPY.todoDelete)}</a>`,
  });
}

export function renderDecideArticle(card: Suggestion, todo: Todo, input: DecideInput): string {
  if (card.kind === "time_change") return changeArticle(card, todo, input);
  if (card.kind === "overdue" && todo.date !== null && todo.date < localDate(input.now)) return overdueArticle(card, todo, input);
  return "";
}

/** 目标到期:改日期打开时选好下个月同一天;结束目标还要再确认 */
export function renderGoalDueArticle(card: Suggestion, goal: Goal, input: Pick<DecideInput, "now" | "csrf">): string {
  if (goal.deadline === null) return "";
  const due = COPY.suggestDue(nearLabel(goal.deadline, null, input.now));
  const date = nextMonthDay(goal.deadline, localDate(input.now));
  const achieve = postForm({
    action: `/goals/${goal.id}/achieve`,
    csrf: input.csrf,
    fields: { ret: "/" },
    buttons: [{ label: COPY.goalAchieve, role: "secondary" }],
  });
  return article({
    id: card.id,
    kind: "goal",
    todo: goal,
    moved: due,
    lines: [COPY.suggestPending(goal.title), COPY.suggestGoalDue(due)],
    actions:
      `<a class="btn-primary" href="/?dialog=date:${goal.id}&amp;d=${date}">${escapeHtml(COPY.suggestChangeDate)}</a>` +
      achieve +
      `<a class="btn-secondary" href="/?dialog=end:${goal.id}">${escapeHtml(COPY.goalEnd)}</a>`,
  });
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
