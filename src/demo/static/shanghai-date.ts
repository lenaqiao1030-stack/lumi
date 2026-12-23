/**
 * 永远按上海时间算的 Date。演示故事发生在上海,服务器版把进程时区设成上海;浏览器里改不了时区,
 * 打包时把演示代码里的 Date 都换成它,访客在哪个时区看到的日期都一样。
 */
const Native = globalThis.Date;
type NativeDate = InstanceType<typeof Native>;

const ZONE = "Asia/Shanghai";
const HOUR = 3_600_000;
/** 1991 年 9 月 15 日以后上海没有夏令时,一直是 +08:00 */
const FIXED_SINCE = Native.UTC(1991, 8, 16);
let history: Intl.DateTimeFormat | null = null;

/** 这一刻上海比 UTC 早多少毫秒;更早的年份有过夏令时,查浏览器自带的时区表 */
function offsetAt(ms: number): number {
  if (!(ms < FIXED_SINCE)) return 8 * HOUR;
  history ??= new Intl.DateTimeFormat("en-US", {
    timeZone: ZONE, hourCycle: "h23", era: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  });
  const part: Record<string, string> = {};
  for (const { type, value } of history.formatToParts(ms)) part[type] = value;
  const year = part.era === "BC" ? 1 - Number(part.year) : Number(part.year);
  const wall = new Native(0);
  wall.setUTCFullYear(year, Number(part.month) - 1, Number(part.day));
  wall.setUTCHours(Number(part.hour), Number(part.minute), Number(part.second));
  return wall.getTime() - Math.floor(ms / 1000) * 1000;
}

/** 上海墙上的钟点(按 UTC 写成毫秒)是哪一刻;拨快跳过的和拨慢重复的,都按拨之前的算,和标准一致 */
function fromWall(wall: number): number {
  const before = wall - offsetAt(wall - 24 * HOUR);
  const after = wall - offsetAt(wall + 24 * HOUR);
  if (before === after || before + offsetAt(before) === wall) return before;
  return after + offsetAt(after) === wall ? after : before;
}

function parse(text: string): number {
  // 没写时区的日期时间按本地算;只有日期的按 UTC 算,交给原来的规则
  if (/^[+-]?\d{4,6}-\d\d(?:-\d\d)?T\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?$/.test(text)) return fromWall(Native.parse(`${text}Z`));
  if (/^\d{4}(?:-\d\d(?:-\d\d(?:T.*)?)?)?$/.test(text) || /(?:Z|GMT|UTC|[+-]\d\d:?\d\d|\))\s*$/i.test(text)) return Native.parse(text);
  return fromWall(Native.parse(`${text} UTC`));
}

function wallOf(date: NativeDate): NativeDate {
  const ms = date.getTime();
  return new Native(ms + offsetAt(ms));
}

export class ShanghaiDate extends Native {
  constructor(...args: unknown[]) {
    const [first] = args;
    if (args.length === 0) super();
    else if (args.length === 1) super(typeof first === "string" ? parse(first) : first instanceof Native ? first.getTime() : Number(first));
    else super(fromWall(Native.UTC(...(args.map(Number) as [number, number]))));
  }
  static override parse(text: string): number {
    return parse(text);
  }
  override getTimezoneOffset(): number {
    return -offsetAt(this.getTime()) / 60_000;
  }
  override toString(): string {
    if (Number.isNaN(this.getTime())) return "Invalid Date";
    return `${this.toDateString()} ${this.toTimeString()}`;
  }
  override toDateString(): string {
    return Number.isNaN(this.getTime()) ? "Invalid Date" : wallOf(this).toUTCString().replace(/^(\w+), (\d+) (\w+) (-?\d+).*$/, "$1 $3 $2 $4");
  }
  override toTimeString(): string {
    if (Number.isNaN(this.getTime())) return "Invalid Date";
    const hours = Math.trunc(offsetAt(this.getTime()) / HOUR);
    return `${wallOf(this).toISOString().slice(-13, -5)} GMT+0${String(hours)}00 (China Standard Time)`;
  }
  override toLocaleString(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions): string {
    return super.toLocaleString(locales, { timeZone: ZONE, ...options });
  }
  override toLocaleDateString(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions): string {
    return super.toLocaleDateString(locales, { timeZone: ZONE, ...options });
  }
  override toLocaleTimeString(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions): string {
    return super.toLocaleTimeString(locales, { timeZone: ZONE, ...options });
  }
}

type Fields = Record<string, (...args: number[]) => number>;
for (const field of ["FullYear", "Month", "Date", "Day", "Hours", "Minutes", "Seconds", "Milliseconds"]) {
  const read = function (this: NativeDate): number {
    return (wallOf(this) as unknown as Fields)[`getUTC${field}`]?.() ?? NaN;
  };
  Object.defineProperty(ShanghaiDate.prototype, `get${field}`, { value: read, writable: true, configurable: true });
  if (field === "Day") continue;
  const write = function (this: NativeDate, ...args: number[]): number {
    // 只有改年份能把无效日期变回有效
    const wall = field === "FullYear" && Number.isNaN(this.getTime()) ? new Native(0) : wallOf(this);
    (wall as unknown as Fields)[`setUTC${field}`]?.(...args);
    return this.setTime(fromWall(wall.getTime()));
  };
  Object.defineProperty(ShanghaiDate.prototype, `set${field}`, { value: write, writable: true, configurable: true });
}
