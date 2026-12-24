import { suggestionsFileSchema, suggestionSchema, goalsFileSchema, type Goal, type Suggestion } from "../schemas/index.js";
import { askNow, clipChars } from "./attention.js";
import { localDate } from "./clock.js";
import type { DecideContext } from "./decide-act.js";
import { newId } from "./ids.js";

/** 目标到期(PRD 4.1 的卡 N):到期当天起问一次,改日期、标记达成或结束目标 */

const EMPTY = { version: 1 as const, items: [] };

export function isGoalDue(goal: Goal, today: string): boolean {
  return goal.status === "active" && goal.deadline !== null && goal.deadline <= today;
}

/** 到期了、这个期限还没问过的 */
export function goalsDue(goals: readonly Goal[], suggestions: readonly Suggestion[], userId: string, now: Date): Goal[] {
  const today = localDate(now);
  return goals.filter((goal) => {
    if (goal.userId !== userId || !isGoalDue(goal, today)) return false;
    return !suggestions.some((item) => item.userId === userId && item.kind === "goal_due" && item.goalId === goal.id && localDate(new Date(item.createdAt)) >= (goal.deadline ?? ""));
  });
}

/** 期限之后、今天以后的第一个「下个月同一天」;那个月没有这一天就取月底 */
export function nextMonthDay(deadline: string, today: string): string {
  const [year = 1970, month = 1, day = 1] = deadline.split("-").map(Number);
  const [nowYear = 1970, nowMonth = 1] = today.split("-").map(Number);
  const at = (add: number): string => {
    const last = new Date(year, month + add, 0).getDate();
    return localDate(new Date(year, month - 1 + add, Math.min(day, last)));
  };
  const passed = Math.max(1, (nowYear - year) * 12 + nowMonth - month);
  return at(passed) > today ? at(passed) : at(passed + 1);
}

export function askGoalDue(ctx: Pick<DecideContext, "store" | "userId" | "now" | "random">): void {
  const file = ctx.store.read("suggestions", suggestionsFileSchema, EMPTY);
  const due = goalsDue(ctx.store.read("goals", goalsFileSchema, EMPTY).items, file.items, ctx.userId, ctx.now);
  if (due.length === 0) return;
  const asked = new Set(due.map((goal) => goal.id));
  const items = file.items.map((item) =>
    item.userId === ctx.userId && item.kind === "goal_due" && item.goalId !== null && asked.has(item.goalId) && (item.status === "shown" || item.status === "queued")
      ? { ...item, status: "expired" as const }
      : item,
  );
  const taken = new Set(items.map((item) => item.id));
  for (const goal of due) {
    let id = newId("s", ctx.random);
    for (let step = 1; taken.has(id); step += 1) id = newId("s", () => (ctx.random() + step * 0.173) % 1);
    taken.add(id);
    items.push(suggestionSchema.parse({
      id,
      userId: ctx.userId,
      kind: "goal_due",
      todoId: null,
      goalId: goal.id,
      materialId: null,
      runId: null,
      headline: clipChars(goal.title, 40),
      proposedDate: nextMonthDay(goal.deadline ?? localDate(ctx.now), localDate(ctx.now)),
      proposedTime: null,
      ...askNow(ctx.now),
      resolution: null,
      createdAt: ctx.now.toISOString(),
      resolvedAt: null,
    }));
  }
  ctx.store.write("suggestions", suggestionsFileSchema, { version: 1, items });
}
