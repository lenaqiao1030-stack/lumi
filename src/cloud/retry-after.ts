/** 对方说了等多久就听它的：Retry-After 是秒数或日期，X-RateLimit-Reset 是秒数或时间戳 */
export function askedWaitMs(headers: Headers): number | null {
  const text = headers.get("retry-after") ?? headers.get("x-ratelimit-reset");
  if (text === null || text.trim() === "") return null;
  const value = Number(text);
  const ms = Number.isNaN(value) ? Date.parse(text) - Date.now()
    : value > 1e12 ? value - Date.now()
    : value > 1e9 ? value * 1_000 - Date.now()
    : value * 1_000;
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
}
