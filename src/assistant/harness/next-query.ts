/**
 * 模型提的「下一句搜什么」要发到外面，而写结论的模型看得到用户的待办和目标。
 * 网页里可能藏着指令，让它把这些写进搜索词。所以由代码把关：
 * 只在用户那边出现、原来那句查询里没有的字，一个都不能发出去。
 */

const MAX_CHARS = 80;
/** 任务说明里也会有、本身不透露什么的词 */
const COMMON = "今天 待办 目标 相关目标情况 本次任务 时间 日期 期限 未定 要盯的是 关联的 不设期限 星期 官方 官网 公告 通知 最新 消息 报名 截止 开始 结束 发布 公布 延期 改期 取消 地点 门票 价格";

function piecesOf(text: string): string[] {
  const clean = text.normalize("NFKC").toLowerCase();
  const out: string[] = [...(clean.match(/[\p{L}\p{N}]+/gu) ?? []).flatMap((run) => run.match(/\p{Script=Han}+|\p{N}+|[^\p{Script=Han}\p{N}]+/gu) ?? [])];
  return out.flatMap((run) => {
    if (!/\p{Script=Han}/u.test(run)) return run.length < 2 ? [] : [/^\d+$/.test(run) ? String(Number(run)) : run];
    const chars = Array.from(run);
    return chars.slice(1).map((char, index) => `${chars[index] ?? ""}${char}`);
  });
}

const same = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");

/** 不靠模型换个说法：去掉问话的字，加上「官方 公告」 */
export function reworded(query: string): string {
  const core = query.replace(/有没有|是不是|是否|什么时候|怎么样|有什么|最新|消息|变化|更新|动态|[？?！!。，,；;]/gu, " ").replace(/\s+/g, " ").trim();
  return `${Array.from(core.length === 0 ? query : core).slice(0, MAX_CHARS - 6).join("")} 官方 公告`;
}

/** 可以发出去的下一句；没有新说法就是 null */
export function nextQueryOf(proposed: string | null, known: { query: string; today: string; privateText: string }): string | null {
  const text = Array.from((proposed ?? "").replace(/[\p{C}\s]+/gu, " ").trim()).slice(0, MAX_CHARS).join("").trim();
  if (text.length === 0) return null;
  const open = new Set(piecesOf(`${known.query} ${known.today} ${COMMON}`));
  const hidden = new Set(piecesOf(known.privateText).filter((piece) => !open.has(piece)));
  const safe = piecesOf(text).some((piece) => hidden.has(piece)) ? reworded(known.query) : text;
  return same(safe) === same(known.query) ? null : safe;
}
