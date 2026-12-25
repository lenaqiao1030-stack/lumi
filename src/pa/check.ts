import { checkOutputSchema, OTHERS_MAX, type CheckJobInput, type CheckOutput } from "../assistant/check.js";
import { numberRuleOf } from "./number-rule.js";
import { sourceSchema, type Goal, type Run, type Todo, type Watch } from "../schemas/index.js";

export function buildCheckInput(
  watch: Watch,
  todos: readonly Todo[],
  goals: readonly Goal[],
  today: string,
  /** 开着才认盯数字的 */
  numbers: boolean,
): Pick<CheckJobInput, "query" | "today" | "target" | "number" | "others"> {
  const rule = numbers ? numberRuleOf(watch.query) : null;
  const others = rule === null ? siblings(watch, todos, today) : [];
  return {
    query: watch.query,
    today,
    target: linkedTarget(watch, todos, goals),
    ...(others.length === 0 ? {} : { others }),
    ...(rule === null ? {} : { number: { rule, known: watch.number?.from ?? [] } }),
  };
}

/** 同一个目标下别的、还没到的待办，近的在前 */
function siblings(watch: Watch, todos: readonly Todo[], today: string): NonNullable<CheckJobInput["others"]> {
  const own = todos.filter((todo) => todo.userId === watch.userId);
  const goalId = watch.goalId ?? own.find((todo) => todo.id === watch.todoId)?.goalId ?? null;
  if (goalId === null) return [];
  return own
    .flatMap((todo) => (todo.goalId === goalId && todo.id !== watch.todoId && todo.status === "open" && todo.kind === "once" && todo.date !== null && todo.date >= today ? [{ id: todo.id, title: todo.title, date: todo.date, time: todo.time }] : []))
    .sort((left, right) => (`${left.date} ${left.time ?? ""}` < `${right.date} ${right.time ?? ""}` ? -1 : 1))
    .slice(0, OTHERS_MAX);
}

export interface FoundChange { todoId: string; date: string; time: string | null }

/** 第一处以外的改期，编号换成待办；对不上的不要 */
export function moreChangesOf(output: CheckOutput, watch: Pick<Watch, "todoId">, others: CheckJobInput["others"]): FoundChange[] {
  return (output.moreChanges ?? []).flatMap(({ todo, date, time }) => {
    const todoId = todo === 0 ? watch.todoId : others?.[todo - 1]?.id ?? null;
    return todoId === null ? [] : [{ todoId, date, time }];
  });
}

function linkedTarget(
  watch: Watch,
  todos: readonly Todo[],
  goals: readonly Goal[],
): CheckJobInput["target"] {
  if (watch.todoId !== null) {
    const todo = todos.find((item) => item.id === watch.todoId && item.userId === watch.userId);
    if (todo === undefined) return null;
    return { kind: "todo", title: todo.title, date: todo.date, time: todo.time };
  }
  if (watch.goalId !== null) {
    const goal = goals.find((item) => item.id === watch.goalId && item.userId === watch.userId);
    if (goal === undefined) return null;
    return { kind: "goal", title: goal.title, date: goal.deadline, time: null };
  }
  return null;
}

export function planCheckAttempt(latest: Run | undefined): { attempt: 1 | 2; retryOf: string | null } {
  if (latest !== undefined && latest.status === "failed" && latest.retryOf === null) {
    return { attempt: 2, retryOf: latest.id };
  }
  return { attempt: 1, retryOf: null };
}

export function failedRetryNextCheckAt(now: Date, scheduledNext: string, retryMinutes: number): string {
  const retryMs = now.getTime() + retryMinutes * 60_000;
  const scheduledMs = new Date(scheduledNext).getTime();
  const chosen = Number.isNaN(scheduledMs) || retryMs <= scheduledMs ? retryMs : scheduledMs;
  return new Date(chosen).toISOString();
}

export function materializeCheckRun(input: {
  userId: string;
  watchId: string;
  jobId: string;
  scheduledFor: string;
  ok: boolean;
  output: unknown;
  sources: unknown;
  retryOf: string | null;
  createdAt: string;
  runId: string;
}): Run {
  const base = {
    id: input.runId,
    userId: input.userId,
    watchId: input.watchId,
    scheduledFor: input.scheduledFor,
    retryOf: input.retryOf,
    jobId: input.jobId,
    createdAt: input.createdAt,
  };
  const parsed = input.ok ? checkOutputSchema.safeParse(input.output) : null;
  const sources = readSources(input.sources);
  if (parsed !== null && parsed.success && sources !== null) {
    return {
      ...base,
      status: "ok",
      outcome: parsed.data.outcome,
      timeChange: parsed.data.timeChange,
      body: parsed.data.body,
      sources,
    };
  }
  return {
    ...base,
    status: "failed",
    outcome: null,
    timeChange: null,
    body: null,
    sources: [],
  };
}

function readSources(value: unknown): Run["sources"] | null {
  if (!Array.isArray(value)) return null;
  const sources: Run["sources"] = [];
  for (const item of value) {
    const parsed = sourceSchema.safeParse(item);
    if (!parsed.success) return null;
    sources.push(parsed.data);
  }
  return sources;
}
