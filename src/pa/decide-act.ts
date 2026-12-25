import { suggestionsFileSchema, suggestionSchema, todosFileSchema, type Event } from "../schemas/index.js";
import type { Store } from "../store/index.js";
import { overdueDrafts, replayTitle } from "./decide.js";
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

/** 处理 replay / keep;改日期走 date_change;不归这里管的返回 false */
export function actOnDecision(event: Event, ctx: DecideContext): boolean {
  if (event.type !== "suggestion_act") return false;
  const { action, suggestionId, undoId = null } = event.payload;
  if (action !== "replay" && action !== "keep") return false;
  const cards = ctx.store.read("suggestions", suggestionsFileSchema, EMPTY);
  const card = cards.items.find((item) => item.id === suggestionId && item.userId === ctx.userId);
  if (card === undefined || (card.status !== "shown" && card.status !== "queued")) return false;
  if (card.kind !== "time_change") return false;
  const todos = ctx.store.read("todos", todosFileSchema, EMPTY);
  const todo = todos.items.find((item) => item.id === card.todoId && item.userId === ctx.userId);
  if (todo === undefined || todo.status !== "open") return false;

  // 同一件待办的几个新时间在一张卡里，一起收起
  const group = cards.items.filter((item) => item.id === card.id || (item.userId === ctx.userId && item.kind === "time_change" && item.todoId === card.todoId && (item.status === "shown" || item.status === "queued")));
  const restore: RestoreItem[] = group.map((item) => ({ store: "suggestions", id: item.id, before: structuredClone(item) }));
  let text = `「${todo.title}」保持不变`;
  if (action === "replay") {
    if (card.proposedDate === null) return false;
    restore.push({ store: "todos", id: todo.id, before: structuredClone(todo) });
    // 看回放不占具体时间
    const next = setTodoDate(todos, todo.id, card.proposedDate, null, ctx.now);
    ctx.store.write("todos", todosFileSchema, editTodo(next, todo.id, { title: replayTitle(todo.title) }, ctx.now));
    text = `「${todo.title}」改看回放`;
  }
  const resolved = new Map(group.map((item) => [item.id, suggestionSchema.parse({
    ...item,
    status: "resolved",
    resolution: action === "keep" ? "kept" : "changed",
    resolvedAt: ctx.now.toISOString(),
  })]));
  ctx.store.write("suggestions", suggestionsFileSchema, {
    version: 1,
    items: cards.items.map((item) => resolved.get(item.id) ?? item),
  });
  if (undoId !== null) ctx.remember(undoId, text, restore, ctx.now);
  return true;
}

/** 到点扫一次过期的待办,出待确认;旧的待确认被新的替换 */
export function askOverdue(ctx: Pick<DecideContext, "store" | "userId" | "now" | "random">, rules: Pick<Rules, "overdue">): void {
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
