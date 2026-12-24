import type { ReplyProblem } from "../agent/index.js";
import type { ChatJobInput } from "../pa/chat.js";
import { goalWords, isGoalId } from "../pa/goal-end.js";
import { claimsIn, type Claim } from "../pa/honest.js";
import { namesAnother, saysNotDone } from "../pa/said.js";
import type { ChatOutput } from "../schemas/chat.js";

/**
 * 格式对了，但代码一看就知道不对的回答：编号不存在，说做了却没有要求任何动作，动的不是用户说的那件，用户说没做却标完成。
 * 只在先问便宜的模型时用，决定要不要换一家重答；存进数据前的核对照旧在 src/pa。
 */

/** 早先几句里已经办成的，再说一遍「已记下」不算乱说 */
const RECENT = 6;
const EARLIER: Record<Claim, RegExp> = {
  done: /已标完成「|已完成这次「/,
  stop: /已停止追踪「/,
  delete: /」已删除\)/,
  save: /」已确认\)/,
  watch: /」已确认\)/,
  change: /」已确认\)/,
};

function listed(input: ChatJobInput): Record<"todo" | "goal" | "watch" | "context", Set<string>> {
  const ids = {
    todo: new Set(input.todos.map((item) => item.id)),
    goal: new Set(input.goals.map((item) => item.id)),
    watch: new Set((input.watches ?? []).map((item) => item.id)),
    context: new Set(input.goals.flatMap((goal) => goal.context.map((item) => item.id))),
  };
  // 从某一条点进来说话时，那一条也算给过
  const entry = input.entry;
  const id = entry === null || entry.untrusted ? undefined : /^编号 (\S+?)「/.exec(entry.text)?.[1];
  const kind = ({ 待办: "todo", 目标: "goal", 追踪: "watch" } as const)[entry?.label ?? ""];
  if (id !== undefined && kind !== undefined) ids[kind].add(id);
  return ids;
}

function hasUnknownId(output: ChatOutput, input: ChatJobInput): boolean {
  const ids = listed(input);
  const lines = new Set(input.memory.map((row) => row.line));
  const card = output.card;
  const all = [...(card === null ? [] : [card]), ...(output.more ?? [])];
  const drafts = all.filter((item) => item.kind === "todo");
  const { autoWatch, memory, forget } = output;
  const checks: [keyof typeof ids, string | null | undefined][] = [
    ...drafts.map((draft): [keyof typeof ids, string | null] => ["goal", draft.goalId]),
    ...(output.acts ?? []).flatMap((act) => act.ids.map((id): [keyof typeof ids, string] => [isGoalId(id) ? "goal" : act.do === "stop" ? "watch" : "todo", id])),
    ["todo", autoWatch?.todoId],
    ["goal", autoWatch?.goalId],
    ...(forget?.contextIds ?? []).map((id): [keyof typeof ids, string] => ["context", id]),
  ];
  for (const item of all) if (item.kind === "edit") checks.push([item.target, item.id], ["goal", item.changes.goalId]);
  if (card?.kind === "progress") checks.push(["goal", card.goalId]);
  if (card?.kind === "note") checks.push(["todo", card.todoId]);
  if (checks.some(([kind, id]) => id != null && !ids[kind].has(id))) return true;
  return [memory?.replaceLine ?? null, ...(forget?.lines ?? [])].some((line) => line !== null && !lines.has(line));
}

function claimsNothingDone(output: ChatOutput, input: ChatJobInput): boolean {
  const asked = output.card !== null || (output.more ?? []).length > 0 || (output.acts ?? []).length > 0 || output.autoWatch != null || output.memory != null || output.forget != null;
  if (asked) return false;
  const earlier = input.history.slice(-RECENT).map((item) => item.text).join("\n");
  const titles = [...input.todos.map((todo) => todo.title), ...(input.watches ?? []).map((watch) => watch.query)];
  const sentences = output.reply.match(/[^。！？!?\n]+[。！？!?\n]*/g) ?? [];
  return sentences.some((sentence) => claimsIn(sentence.trim(), input.text, titles).some((claim) => !EARLIER[claim].test(earlier)));
}

/** 模型读错了用户那句话。要问用户是哪一件的不算 */
function misread(output: ChatOutput, input: ChatJobInput): ReplyProblem | null {
  const goal = (id: string | null): string[] => input.goals.filter((item) => item.id === id).map((item) => item.title);
  const todos = input.todos.map((todo) => ({ id: todo.id, title: todo.title, about: [todo.title, ...goal(todo.goalId)] }));
  const watches = (input.watches ?? []).map((watch) => ({
    id: watch.id, title: watch.query, about: [watch.query, ...input.todos.filter((todo) => todo.id === watch.todoId).map((todo) => todo.title), ...goal(watch.goalId)],
  }));
  const goals = input.goals.map((item) => ({ id: item.id, title: item.title, about: [item.title] }));
  for (const act of output.acts ?? []) {
    const ofGoal = act.ids.some(isGoalId);
    const said = ofGoal ? goalWords(input.text) : input.text;
    const hits = (ofGoal ? goals : act.do === "stop" ? watches : todos).filter((item) => act.ids.includes(item.id));
    if (hits.length === 0) continue;
    if (hits.every((item) => namesAnother(said, act.do, item.about))) return "name_mismatch";
    if (act.do === "done" && hits.every((item) => saysNotDone(said, item.title))) return "not_done";
  }
  return null;
}

export function chatProblem(output: ChatOutput, input: ChatJobInput): ReplyProblem | null {
  if (hasUnknownId(output, input)) return "unknown_id";
  return claimsNothingDone(output, input) ? "claim_without_action" : misread(output, input);
}
