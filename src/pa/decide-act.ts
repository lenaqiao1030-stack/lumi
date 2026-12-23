import { suggestionsFileSchema, suggestionSchema, todosFileSchema, type Event } from "../schemas/index.js";
import type { Store } from "../store/index.js";
import { nearLabel, overdueDrafts, replayTitle } from "./decide.js";
import { newId } from "./ids.js";
import type { Rules } from "./rules.js";
import { editTodo, setTodoDate } from "./todos.js";
import type { RestoreItem } from "./undo.js";

/** 要你定的事的写入:出过期卡、点一下就改。worker.ts 只调用,逻辑都在这里。 */

export interface DecideContext {
  store: Store;
  userId: string;
  now: Date;
  random: () => number;
  remember: (undoId: string | null, text: string, restore: RestoreItem[], now: Date) => void;
}

const EMPTY = { version: 1 as const, items: [] };

/** 处理 change / replay / keep;不归这里管的返回 false */
export function actOnDecision(event: Event, ctx: DecideContext): boolean {
  if (event.type !== "suggestion_act") return false;
  const { action, suggestionId, undoId = null, date = null } = event.payload;
  if (action !== "change" && action !== "replay" && action !== "keep") return false;
  const cards = ctx.store.read("suggestions", suggestionsFileSchema, EMPTY);
  const card = cards.items.find((item) => item.id === suggestionId && item.userId === ctx.userId);
  if (card === undefined || (card.status !== "shown" && card.status !== "queued")) return false;
  if (card.kind !== "time_change" && !(card.kind === "overdue" && action === "change")) return false;
  const todos = ctx.store.read("todos", todosFileSchema, EMPTY);
  const todo = todos.items.find((item) => item.id === card.todoId && item.userId === ctx.userId);
  if (todo === undefined || todo.status !== "open") return false;

  const target = card.kind === "overdue" ? (date ?? card.proposedDate) : card.proposedDate;
  const restore: RestoreItem[] = [{ store: "suggestions", id: card.id, before: structuredClone(card) }];
  let text = `「${todo.title}」保持不变`;
  if (action !== "keep") {
    if (target === null) return false;
    restore.push({ store: "todos", id: todo.id, before: structuredClone(todo) });
    // 过期的改到新的一天,原来的时刻照旧;时间变更用新的时刻;看回放不占具体时间
    const time = action === "replay" ? null : card.kind === "overdue" ? todo.time : card.proposedTime;
    let next = setTodoDate(todos, todo.id, target, time, ctx.now);
    if (action === "replay") next = editTodo(next, todo.id, { title: replayTitle(todo.title) }, ctx.now);
    ctx.store.write("todos", todosFileSchema, next);
    text = action === "replay" ? `「${todo.title}」改看回放` : `「${todo.title}」改到${nearLabel(target, time, ctx.now)}`;
  }
  const resolved = suggestionSchema.parse({
    ...card,
    status: "resolved",
    resolution: action === "keep" ? "kept" : "changed",
    resolvedAt: ctx.now.toISOString(),
  });
  ctx.store.write("suggestions", suggestionsFileSchema, {
    version: 1,
    items: cards.items.map((item) => (item.id === card.id ? resolved : item)),
  });
  if (undoId !== null) ctx.remember(undoId, text, restore, ctx.now);
  return true;
}

/** 到点扫一次过期的待办,出待确认;旧的待确认被新的替换 */
export function askOverdue(ctx: Pick<DecideContext, "store" | "userId" | "now" | "random">, rules: Pick<Rules, "decide" | "overdue">): void {
  const file = ctx.store.read("suggestions", suggestionsFileSchema, EMPTY);
  const todos = ctx.store.read("todos", todosFileSchema, EMPTY).items;
  const drafts = overdueDrafts({ todos, suggestions: file.items, userId: ctx.userId, now: ctx.now, rules });
  if (drafts.length === 0) return;
  const asked = new Set(drafts.map((draft) => draft.todoId));
  const items = file.items.map((item) =>
    item.userId === ctx.userId && item.kind === "overdue" && asked.has(item.todoId) && (item.status === "shown" || item.status === "queued")
      ? { ...item, status: "expired" as const }
      : item,
  );
  const taken = new Set(items.map((item) => item.id));
  for (const draft of drafts) {
    let id = newId("s", ctx.random);
    for (let step = 1; taken.has(id); step += 1) id = newId("s", () => (ctx.random() + step * 0.173) % 1);
    taken.add(id);
    items.push(suggestionSchema.parse({ ...draft, id }));
  }
  ctx.store.write("suggestions", suggestionsFileSchema, { version: 1, items });
}
