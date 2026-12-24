/**
 * 供应商适配器在调用网络实现之前失败时，给同一个错误对象附加进程内证明。
 * WeakSet 不暴露可伪造字段；未知错误一律按已经发出或无法确认处理。
 * 对方明确回了错误（400、401、403、404、429、5xx）就是没有答，同样不花钱，也走这份证明（P-61）。
 */
const NOT_SENT = new WeakSet<object>();
const REJECTED = new WeakSet<object>();

export function markCallNotSent(error: unknown): Error {
  const marked = error instanceof Error ? error : new Error(String(error));
  NOT_SENT.add(marked);
  return marked;
}

export function markCallRejected<T extends Error>(error: T): T {
  REJECTED.add(error);
  NOT_SENT.add(error);
  return error;
}

/** 发出去了，但对方明确回了错误 */
export function isCallRejected(error: unknown): boolean {
  return typeof error === "object" && error !== null && REJECTED.has(error);
}

/** 没有发出去，或对方明确回了错误：都不记账 */
export function isCallNotSent(error: unknown): boolean {
  return typeof error === "object" && error !== null && NOT_SENT.has(error);
}
