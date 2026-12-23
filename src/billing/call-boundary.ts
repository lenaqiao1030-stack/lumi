/**
 * 供应商适配器在调用网络实现之前失败时，给同一个错误对象附加进程内证明。
 * WeakSet 不暴露可伪造字段；未知错误一律按已经发出或无法确认处理。
 */
const NOT_SENT = new WeakSet<object>();

export function markCallNotSent(error: unknown): Error {
  const marked = error instanceof Error ? error : new Error(String(error));
  NOT_SENT.add(marked);
  return marked;
}

export function isCallNotSent(error: unknown): boolean {
  return typeof error === "object" && error !== null && NOT_SENT.has(error);
}
