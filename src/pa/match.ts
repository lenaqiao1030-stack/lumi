/** 用词对标题：给模型挑清单，和模型说没对上时在全部里再找一遍。都不用模型。 */

function plain(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** 说法本身，不是事情的名字 */
const FILLER = /已经|不用|不要|不再|别再|完成|做完|搞定|好了|弄好|取消|删掉|删除|停掉|停止|盯了|追踪|提醒|待办|那条|这条|那件|这件|帮我|一下|今天|明天|后天|昨天/g;

/** 中文按相邻两个字，英文和数字按整个词 */
export function pieces(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of plain(text).match(/[a-z0-9]+|[^a-z0-9\s]+/g) ?? []) {
    if (/^[a-z0-9]+$/.test(word)) {
      if (word.length > 1) out.add(word);
      continue;
    }
    const chars = Array.from(word);
    for (let index = 0; index + 1 < chars.length; index += 1) out.add(`${chars[index] ?? ""}${chars[index + 1] ?? ""}`);
  }
  return out;
}

/** 两段话共有几个词 */
export function sharedWords(said: string, title: string): number {
  const known = pieces(plain(said).replace(FILLER, " "));
  return [...pieces(title)].filter((piece) => known.has(piece)).length;
}

/** 挑出最多 max 条：话里提到的先进来，其余按给的先后补满 */
export function pickListed<T>(items: readonly T[], titleOf: (item: T) => string, said: string, max: number): T[] {
  if (items.length <= max) return [...items];
  const scored = items.map((item, index) => ({ item, index, score: sharedWords(said, titleOf(item)) }));
  scored.sort((left, right) => right.score - left.score || left.index - right.index);
  return scored.slice(0, max).sort((left, right) => left.index - right.index).map((entry) => entry.item);
}

/** 按叫法在全部里找：一样的最优先，其次是一个包含另一个，再次是大半相同 */
export function findNamed<T>(items: readonly T[], titleOf: (item: T) => string, name: string): T[] {
  const squash = (text: string): string => plain(text).replace(/ /g, "");
  const wanted = squash(plain(name).replace(FILLER, " ")) || squash(name);
  if (wanted.length === 0) return [];
  const same = items.filter((item) => squash(titleOf(item)) === wanted);
  if (same.length > 0) return same;
  const inside = items.filter((item) => {
    const title = squash(titleOf(item));
    return title.length > 1 && wanted.length > 1 && (title.includes(wanted) || wanted.includes(title));
  });
  if (inside.length > 0) return inside;
  const mine = pieces(name);
  const sorted = Array.from(wanted).sort().join("");
  return items.filter((item) => {
    const title = titleOf(item);
    const theirs = pieces(title);
    const smaller = Math.min(mine.size, theirs.size);
    const shared = [...theirs].filter((piece) => mine.has(piece)).length;
    return Array.from(squash(title)).sort().join("") === sorted || (smaller > 1 && shared / smaller >= 0.6);
  });
}
