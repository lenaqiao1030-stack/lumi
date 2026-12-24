/** 人多时排队。真实版传入，一位访客一份 */
export interface Turns {
  /** 一句对话 */
  chat<T>(run: () => Promise<T>): Promise<T>;
  /** 一次检查、备资料、写清单：排到了才开始。first 是用户刚点的第一次 */
  work<T>(job: { targetId: string; first: boolean; signal: AbortSignal }, run: () => Promise<T>): Promise<T>;
  /** 这句排了 5 秒以上时，前面还有几位；没在排是 null */
  chatAhead(): number | null;
  /** 还没轮到开始的那几件 */
  lining(): ReadonlySet<string>;
}
