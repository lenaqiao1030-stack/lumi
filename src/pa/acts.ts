import type { ChatAct } from "../schemas/chat.js";
import type { Todo, Watch } from "../schemas/index.js";
import { nearLabel } from "./decide.js";
import { findNamed } from "./match.js";
import { repeatSummary } from "./repeat.js";

/** 「做完了」「不用盯了」「删掉」对上了哪几条。模型给编号，做不做由这里定。 */

/** 对上好几条时，最多列几条让用户挑 */
const ASK_MAX = 5;

export type Found<T> = { hit: T } | { text: string };

export function whenOf(todo: Todo, now: Date): string {
  if (todo.kind === "repeat" && todo.repeat !== null) return repeatSummary(todo.repeat);
  return todo.date === null ? "" : nearLabel(todo.date, todo.time, now);
}

function resolve<T extends { id: string }>(
  act: ChatAct,
  items: readonly T[],
  titleOf: (item: T) => string,
  sayOf: (item: T) => string,
  words: { which: string; none: string },
): Found<T> {
  const named = items.filter((item) => act.ids.includes(item.id));
  // 模型看到的不一定是全部，它没对上时在全部里按标题再找一遍
  const found = named.length > 0 ? named : findNamed(items, titleOf, act.name);
  const only = found[0];
  if (only === undefined) return { text: words.none };
  if (found.length === 1) return { hit: only };
  const lines = found.slice(0, ASK_MAX).map((item, index) => `${String(index + 1)}. ${sayOf(item)}`);
  const rest = found.length > ASK_MAX ? `\n还有 ${String(found.length - ASK_MAX)} 条，说得再具体一点就行。` : "";
  return { text: `${words.which}\n${lines.join("\n")}${rest}` };
}

export function resolveTodo(act: ChatAct, todos: readonly Todo[], userId: string, now: Date): Found<Todo> {
  const open = todos.filter((todo) => todo.userId === userId && todo.status === "open");
  const doing = act.do === "delete" ? "删" : "标完成";
  return resolve(act, open, (todo) => todo.title, (todo) => [todo.title, whenOf(todo, now)].filter((part) => part !== "").join(" "), {
    which: act.do === "delete" ? "有几条都对得上，要删哪一条？" : "有几条都对得上，做完的是哪一条？",
    none: `没找到「${act.name}」这条待办，所以没有${doing}。`,
  });
}

export function resolveWatch(act: ChatAct, watches: readonly Watch[], userId: string): Found<Watch> {
  const active = watches.filter((watch) => watch.userId === userId && watch.status === "active");
  return resolve(act, active, (watch) => watch.query, (watch) => watch.query, {
    which: "有几条都对得上，不用盯的是哪一条？",
    none: `没找到「${act.name}」这条追踪，所以没有停。`,
  });
}
