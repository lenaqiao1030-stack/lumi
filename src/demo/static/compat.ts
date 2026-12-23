import { config } from "zod";

/** 打包时用 inject 接到演示代码里的几个 Node 全局,加上旧一点的手机浏览器缺的几个函数 */

// zod 默认会试一下 new Function;页面的 CSP 不许,控制台会报错
config({ jitless: true });

/** 产品代码只用 Buffer.byteLength */
export const Buffer = { byteLength: (text: string): number => new TextEncoder().encode(text).length };

type Timer = number & { unref(): void };
/** Node 的定时器有 unref;浏览器里不需要,留个空的。clearInterval 会把它当数字用 */
export function setInterval(run: () => void, ms: number): Timer {
  return Object.assign(new Number(globalThis.setInterval(run, ms)), { unref: () => {} }) as unknown as Timer;
}

function patch(target: object, name: string, value: unknown): void {
  if (!(name in target)) Object.defineProperty(target, name, { value, writable: true, configurable: true });
}
function at<T>(this: ArrayLike<T>, index: number): T | undefined {
  return this[index < 0 ? this.length + index : index];
}
patch(Array.prototype, "at", at);
patch(String.prototype, "at", at);
patch(Object, "hasOwn", (target: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(target, key));
// 只用来复制演示数据,都是 JSON
patch(globalThis, "structuredClone", (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown);
patch(AbortSignal, "any", (signals: AbortSignal[]) => {
  const all = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) all.abort();
    else signal.addEventListener("abort", () => all.abort(), { once: true });
  }
  return all.signal;
});
