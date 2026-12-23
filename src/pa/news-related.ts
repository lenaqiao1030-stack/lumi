import { bodyWithoutSourceMarkers } from "../schemas/citations.js";
import type { Card, Goal, Todo, Watch } from "../schemas/index.js";
import { GENERIC_WORDS, KNOWN_NAMES, type KnownName } from "./news-names.js";

/** 哪条新闻和你的哪件事有关：只看双方有没有提到同一个公司、产品、人名或专有名词，不问模型。 */

export interface NewsRelation {
  kind: "goal" | "todo" | "watch";
  title: string;
  /** 新闻里对上的词 */
  words: string[];
}

export interface NewsItems {
  goals: readonly Goal[];
  todos: readonly Todo[];
  watches: readonly Watch[];
  userId: string;
}

interface Item {
  kind: NewsRelation["kind"];
  title: string;
  date: string | null;
  names: ReadonlySet<string>;
}

const WORD = /[A-Za-z0-9][A-Za-z0-9.+-]*/g;
/** 连着写的几个英文名字，如 Thinking Machines */
const RUN = /[A-Za-z0-9][A-Za-z0-9.+-]*(?: +[A-Z0-9][A-Za-z0-9.+-]*)*/g;
const DISTINCT = /[A-Za-z][A-Za-z0-9.-]*[A-Z0-9]/;
const QUOTED = /[「『《“]([^「」『』《》“”]{2,20})[」』》”]/g;
const AMOUNT = /^\d+(?:\.\d+)?[a-z]{0,2}$/;
const INDUSTRY = /公司|股票|股价|财报|发布|手机|汽车|模型|产品|团队|平台|智能体|AI|芯片|开发/;
const KIND_ORDER = { goal: 0, todo: 1, watch: 2 } as const;
const BY_ID = new Map(KNOWN_NAMES.map((item) => [item.id, item]));

function trimWord(word: string): string {
  return word.replace(/[.+-]+$/, "");
}

function generic(word: string): boolean {
  return word.split(/[.-]/).every((part) => part.length === 0 || GENERIC_WORDS.has(part) || AMOUNT.test(part));
}

/** 有大写或数字才像名字；纯小写的英文多半是普通词 */
function nameLike(word: string): boolean {
  return /[A-Za-z]/.test(word) && /[A-Z0-9]/.test(word) && word.length > 1 && !generic(word.toLowerCase());
}

function mentions(text: string, words: ReadonlySet<string>, name: string): boolean {
  if (/[\u3400-\u9fff ]/.test(name)) return text.toLowerCase().includes(name);
  return words.has(name);
}

/** 连着的两个以上的词，加上只有一个词的整段 */
function phrasesOf(parts: readonly string[]): string[][] {
  if (parts.length === 1) return [[...parts]];
  return parts.flatMap((_, from) => parts.slice(from + 1).map((_word, more) => parts.slice(from, from + more + 2)));
}

/** 找出一段话里的名字：键是统一的编号，值是原文的写法 */
function namesIn(text: string, mine: boolean): Map<string, string> {
  const found = new Map<string, string>();
  const written = new Map<string, string>();
  for (const [raw] of text.matchAll(WORD)) {
    const word = trimWord(raw);
    const lower = word.toLowerCase();
    // GPT-6、Qwen3 也算 GPT、Qwen
    for (const form of [lower, /^[a-z]{3,}/.exec(lower)?.[0] ?? lower]) if (!written.has(form)) written.set(form, word);
  }
  const words = new Set(written.keys());
  const looseOk = !mine || INDUSTRY.test(text);
  const known = (item: KnownName): string | undefined => [...item.names, ...(looseOk ? (item.loose ?? []) : [])].find((name) => mentions(text, words, name));
  for (const item of KNOWN_NAMES) {
    const name = known(item);
    if (name !== undefined) found.set(item.id, written.get(name) ?? name);
  }
  const covered = new Set(KNOWN_NAMES.flatMap((item) => [...item.names, ...(item.loose ?? [])]).flatMap((name) => name.split(" ")));
  const isKnown = (word: string): boolean => covered.has(word) || covered.has(/^[a-z]{3,}/.exec(word)?.[0] ?? word);
  for (const [run] of text.matchAll(RUN)) {
    const parts = run.split(/ +/).map(trimWord).filter((word) => nameLike(word) && !isKnown(word.toLowerCase()));
    if (parts.length === 0) continue;
    // 你写的 Thinking Machines 要整个对上；新闻里前后还跟着别的词也认得出，所以把连着的几个词都列出来
    for (const phrase of mine ? [parts] : phrasesOf(parts)) found.set(`word:${phrase.join(" ").toLowerCase()}`, phrase.join(" "));
    // Mem0、vLLM 这种写法单独一个就认得出
    for (const word of parts) if (DISTINCT.test(word)) found.set(`word:${word.toLowerCase()}`, word);
  }
  for (const match of text.matchAll(QUOTED)) {
    const name = match[1] ?? "";
    if (/[\u3400-\u9fff]{3,}/.test(name)) found.set(`quoted:${name}`, name);
  }
  return found;
}

function withCovered(names: ReadonlyMap<string, string>): Set<string> {
  return new Set([...names.keys()].flatMap((id) => [id, ...(BY_ID.get(id)?.covers ?? [])]));
}

/** 没做完的目标、待办和追踪；挂在目标或待办下的追踪算到那一件头上 */
function openItems(input: NewsItems): Item[] {
  const own = <T extends { userId: string }>(items: readonly T[]): T[] => items.filter((item) => item.userId === input.userId);
  const watches = own(input.watches).filter((watch) => watch.status === "active");
  const item = (kind: Item["kind"], title: string, date: string | null, texts: readonly string[]): Item => ({
    kind, title, date, names: new Set(texts.flatMap((text) => [...withCovered(namesIn(text, true))])),
  });
  return [
    ...own(input.goals).filter((goal) => goal.status === "active").map((goal) => item("goal", goal.title, goal.deadline, [
      goal.title, ...goal.context.map((entry) => entry.text), ...watches.filter((watch) => watch.goalId === goal.id).map((watch) => watch.query),
    ])),
    ...own(input.todos).filter((todo) => todo.status === "open").map((todo) => item("todo", todo.title, todo.date, [
      todo.title, ...watches.filter((watch) => watch.todoId === todo.id).map((watch) => watch.query),
    ])),
    ...watches.filter((watch) => watch.goalId === null && watch.todoId === null).map((watch) => item("watch", watch.query, watch.until, [watch.query])),
  ].filter((entry) => entry.names.size > 0);
}

/** 每条新闻最多标一件：对上的名字最多的那件，标题里的算两份；一样多时先目标、再待办，再看哪件日期近 */
export function relateNews(cards: readonly Card[], input: NewsItems): Map<string, NewsRelation> {
  const items = openItems(input);
  const related = new Map<string, NewsRelation>();
  if (items.length === 0) return related;
  for (const card of cards) {
    const title = namesIn(card.title, false);
    const all = new Map([...namesIn(bodyWithoutSourceMarkers(card.body), false), ...title]);
    const scored = items.map((item) => {
      const hits = [...all.keys()].filter((id) => item.names.has(id));
      return { item, hits, score: hits.length + hits.filter((id) => title.has(id)).length };
    }).filter((entry) => entry.score > 0);
    scored.sort((left, right) => right.score - left.score || KIND_ORDER[left.item.kind] - KIND_ORDER[right.item.kind]
      || (left.item.date ?? "9999").localeCompare(right.item.date ?? "9999"));
    const best = scored[0];
    if (best === undefined) continue;
    related.set(card.id, { kind: best.item.kind, title: best.item.title, words: best.hits.map((id) => all.get(id) ?? "").slice(0, 3) });
  }
  return related;
}
