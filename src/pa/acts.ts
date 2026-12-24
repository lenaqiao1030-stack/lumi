import type { ChatAct } from "../schemas/chat.js";
import type { Goal, Todo, Watch } from "../schemas/index.js";
import { nearLabel } from "./when.js";
import { findNamed } from "./match.js";
import { numberRuleOf } from "./number-rule.js";
import { repeatSummary } from "./repeat.js";
import { namedApart, nameSaid, namesAnother, rivalsOf, saysAll, saysNotDone, type ActKind } from "./said.js";

/** 「做完了」「不用盯了」「删掉」对上了哪几条。模型给编号，做不做由这里照用户那句话核对。 */

/** 对上好几条时，最多列几条让用户挑 */
const ASK_MAX = 5;

/** hit 是可以动手的；text 是没动、要说的话，ask 是列出来的那几条，按先后 */
export type ActStep =
  | { do: "done" | "delete"; hit: Todo }
  | { do: "stop"; hit: Watch }
  | { do: ActKind; name: string; text: string; ask?: string[] };

export interface ActBoard {
  userId: string;
  todos: readonly Todo[];
  watches: readonly Watch[];
  goals: readonly Goal[];
  /** 从哪一条点进来说的 */
  entryId: string | null;
  now: Date;
  /** 盯数字的开关打开了 */
  numbers?: boolean;
}

export function whenOf(todo: Todo, now: Date): string {
  if (todo.kind === "repeat" && todo.repeat !== null) return repeatSummary(todo.repeat);
  return todo.date === null ? "" : nearLabel(todo.date, todo.time, now);
}

const WORDS: Record<ActKind, { which: string; none: (name: string) => string }> = {
  done: { which: "有几条都对得上，做完的是哪一条？", none: (name) => `没找到「${name}」这条待办，所以没有标完成。` },
  delete: { which: "有几条都对得上，要删哪一条？", none: (name) => `没找到「${name}」这条待办，所以没有删。` },
  stop: { which: "有几条都对得上，不用盯的是哪一条？", none: (name) => `没找到「${name}」这条追踪，所以没有停。` },
};

interface Line<T> {
  item: T;
  title: string;
  /** 用户可能拿它挂着的待办、目标来叫它 */
  about: string[];
  say: string;
}

function listed<T extends { id: string }>(lead: string, lines: readonly Line<T>[]): { text: string; ask: string[] } {
  const shown = lines.slice(0, ASK_MAX);
  const rest = lines.length > ASK_MAX ? `\n还有 ${String(lines.length - ASK_MAX)} 条，说得再具体一点就行。` : "";
  return { text: `${lead}\n${shown.map((line, index) => `${String(index + 1)}. ${line.say}`).join("\n")}${rest}`, ask: shown.map((line) => line.item.id) };
}

function askAbout<T extends { id: string }>(kind: ActKind, name: string, lines: readonly Line<T>[]): { text: string; ask: string[] } {
  const lead = `没找到「${name}」${kind === "stop" ? "这条追踪" : ""}。`;
  const only = lines.length === 1 ? lines[0] : undefined;
  return only === undefined ? listed(`${lead}是说哪一条？`, lines) : { text: `${lead}是说「${only.title}」吗？`, ask: [only.item.id] };
}

function resolveKind<T extends { id: string }>(
  kind: ActKind,
  acts: readonly ChatAct[],
  said: string,
  lines: readonly Line<T>[],
  entryId: string | null,
): Map<ChatAct, { hits: T[] } | { text: string; ask?: string[] }> {
  const out = new Map<ChatAct, { hits: T[] } | { text: string; ask?: string[] }>();
  const all = saysAll(said);
  const unclear = new Set<Line<T>>();
  const ready = new Map<ChatAct, Line<T>[]>();
  const missed = new Map<ChatAct, Line<T>[]>();
  for (const act of acts) {
    const byId = lines.filter((line) => act.ids.includes(line.item.id));
    // 模型看到的不一定是全部，它没对上时在全部里按标题再找一遍
    const found = byId.length > 0 ? byId : findNamed(lines, (line) => line.title, act.name);
    const named = found.filter((line) => !namesAnother(said, kind, line.about));
    if (found.length === 0) {
      out.set(act, { text: WORDS[kind].none(act.name) });
      continue;
    }
    if (named.length === 0) {
      missed.set(act, found);
      continue;
    }
    const left = kind === "done" ? named.filter((line) => !saysNotDone(said, line.title)) : named;
    if (left.length === 0) {
      out.set(act, { text: `${named.map((line) => `「${line.title}」`).join("")}还没做完，先不标完成。` });
      continue;
    }
    ready.set(act, left);
    if (left.length > 1 && !(byId.length > 0 && (all || namedApart(said, left.map((line) => line.title))))) for (const line of left) unclear.add(line);
    if (all) continue;
    for (const line of left) {
      if (line.item.id === entryId) continue;
      const others = lines.filter((other) => other !== line);
      const rivals = rivalsOf(said, line.title, others.map((other) => other.title)).flatMap((index) => others[index] ?? []);
      if (rivals.length > 0) for (const one of [line, ...rivals]) unclear.add(one);
    }
  }
  const known = [...ready.values()].flat().map((line) => line.title);
  // 名字一个字都对不上，多半只是换了个说法（「快递」和「取包裹」）：把模型认的那几件拿来问一句，都不动
  const guessed = new Set<Line<T>>();
  let first: { act: ChatAct; name: string } | null = null;
  for (const [act, found] of missed) {
    const name = nameSaid(said, kind, act.name, known);
    if (name === null) continue;
    // 说的是还没做，就没有要办的，不用问
    const maybe = kind === "done" ? found.filter((line) => !saysNotDone(said, line.title)) : found;
    if (maybe.length === 0) {
      out.set(act, { text: WORDS[kind].none(name) });
      continue;
    }
    first ??= { act, name };
    for (const line of maybe) guessed.add(line);
  }
  if (first !== null) out.set(first.act, askAbout(kind, first.name, lines.filter((line) => guessed.has(line))));
  let asked = false;
  for (const [act, left] of ready) {
    if (!left.some((line) => unclear.has(line))) {
      out.set(act, { hits: left.map((line) => line.item) });
      continue;
    }
    // 几个动作说的是同一个名字，只问一次
    if (asked) {
      out.set(act, { hits: left.filter((line) => !unclear.has(line)).map((line) => line.item) });
      continue;
    }
    asked = true;
    const list = lines.filter((line) => unclear.has(line));
    out.set(act, listed(WORDS[kind].which, list));
  }
  return out;
}

/** 「国际金价，跌 1% 才说」的名字是「国际金价」：不然「股票跌了，不用盯了」靠一个「跌」也对得上。用户说了条件里的数才连条件一起对 */
function calledBy(query: string, said: string): string {
  const spoken: readonly string[] = said.normalize("NFKC").match(/\d+/g) ?? [];
  const byNumber = (query.normalize("NFKC").match(/\d+/g) ?? []).some((part) => spoken.includes(part));
  return byNumber ? query : (numberRuleOf(query)?.subject ?? query);
}

export function resolveActs(acts: readonly ChatAct[], said: string, board: ActBoard): ActStep[] {
  const goalTitle = (id: string | null): string[] => board.goals.filter((goal) => goal.id === id && goal.userId === board.userId).map((goal) => goal.title);
  const todos = board.todos.filter((todo) => todo.userId === board.userId && todo.status === "open").map((todo): Line<Todo> => ({
    item: todo, title: todo.title, about: [todo.title, ...goalTitle(todo.goalId)], say: [todo.title, whenOf(todo, board.now)].filter((part) => part !== "").join(" "),
  }));
  const watches = board.watches.filter((watch) => watch.userId === board.userId && watch.status === "active").map((watch): Line<Watch> => ({
    item: watch, title: watch.query, say: watch.query,
    about: [board.numbers === true ? calledBy(watch.query, said) : watch.query, ...board.todos.filter((todo) => todo.id === watch.todoId && todo.userId === board.userId).map((todo) => todo.title), ...goalTitle(watch.goalId)],
  }));
  const of = (kind: ActKind): ChatAct[] => acts.filter((act) => act.do === kind);
  const stops = resolveKind("stop", of("stop"), said, watches, board.entryId);
  const changes = new Map([
    ...resolveKind("done", of("done"), said, todos, board.entryId),
    ...resolveKind("delete", of("delete"), said, todos, board.entryId),
  ]);
  return acts.flatMap((act): ActStep[] => {
    if (act.do === "stop") {
      const found = stops.get(act);
      if (found === undefined) return [];
      return "hits" in found ? found.hits.map((hit) => ({ do: "stop", hit })) : [{ do: "stop", name: act.name, ...found }];
    }
    const kind = act.do;
    const found = changes.get(act);
    if (found === undefined) return [];
    return "hits" in found ? found.hits.map((hit) => ({ do: kind, hit })) : [{ do: kind, name: act.name, ...found }];
  });
}
