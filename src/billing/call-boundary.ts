/**
 * 供应商适配器在调用网络实现之前失败时，给同一个错误对象附加进程内证明。
 * WeakSet 不暴露可伪造字段；未知错误一律按已经发出或无法确认处理。
 * 对方明确拒绝、没有处理的请求同样不花钱，也走这份证明。
 */
const NOT_SENT = new WeakSet<object>();
const REJECTED = new WeakSet<object>();

/** 这几种状态说明请求没有被处理。400 可能是输出触发审查，500、504 可能已经算过，都不在内 */
const REJECTED_STATUSES: ReadonlySet<number> = new Set([401, 403, 404, 429, 503]);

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

/** 接口返回了失败状态：能证明没有处理的就标上，其余原样返回 */
export function markIfRejected<T extends Error & { status: number }>(error: T): T {
  return REJECTED_STATUSES.has(error.status) ? markCallRejected(error) : error;
}

/** 发出去了，但对方拒绝处理 */
export function isCallRejected(error: unknown): boolean {
  return typeof error === "object" && error !== null && REJECTED.has(error);
}

/** 没有发出去，或对方拒绝处理：都不记账 */
export function isCallNotSent(error: unknown): boolean {
  return typeof error === "object" && error !== null && NOT_SENT.has(error);
}
