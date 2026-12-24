import { messagesFileSchema, type Message } from "../schemas/index.js";

/** 两边同时说话，存的时候撞上了：把我这边新说的、新答的补到最新的对话后面。 */

export const TALK_FILE = "data/messages.json";

export interface MergedTalk {
  items: Message[];
  /** 我这边多出来几条，最新的对话里还没有 */
  added: number;
  /** 我只加了新的，没改也没删旧的；这时别的文件可以照常存 */
  onlyAdded: boolean;
}

function read(text: string | undefined): Message[] {
  return text === undefined ? [] : messagesFileSchema.parse(JSON.parse(text)).items;
}

/** base 是上一次存好时的样子，mine 是我手上的，theirs 是数据库里最新的 */
export function mergeTalk(base: string | undefined, mine: string | undefined, theirs: string | undefined): MergedTalk {
  const before = new Map(read(base).map((item) => [item.id, JSON.stringify(item)]));
  const latest = read(theirs);
  const there = new Set(latest.map((item) => item.id));
  const own = read(mine);
  const fresh = own.filter((item) => !before.has(item.id));
  const missing = fresh.filter((item) => !there.has(item.id));
  const kept = own.filter((item) => before.get(item.id) === JSON.stringify(item)).length;
  return { items: [...latest, ...missing], added: missing.length, onlyAdded: kept === before.size && own.length === kept + fresh.length };
}
