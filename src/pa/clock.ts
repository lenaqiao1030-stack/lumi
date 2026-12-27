export interface Clock {
  now(): Date;
}

export interface ClockOffset {
  get(): number;
  set(offsetMs: number): void;
}

export function createClock(realNow: () => Date, offsetMs: number): Clock {
  return {
    now() {
      return new Date(realNow().getTime() + offsetMs);
    },
  };
}

export function createClockOffset(initialMs: number): ClockOffset {
  let offsetMs = initialMs;
  return {
    get() {
      return offsetMs;
    },
    set(next: number) {
      offsetMs = next;
    },
  };
}

/** 偏移可改的演示时钟。createClock 的固定偏移行为不变。 */
export function createAdjustableClock(realNow: () => Date, offset: ClockOffset): Clock {
  return {
    now() {
      return new Date(realNow().getTime() + offset.get());
    },
  };
}

/** 进程本地时区的日历日,与 cli 的 localDateString 同一规则。 */
export function localDate(date: Date): string {
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const BEIJING_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** 真实云端的日键和月账单固定按北京时间，不受进程 TZ 影响。 */
export function beijingDate(date: Date): string {
  const parts = Object.fromEntries(BEIJING_DATE.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year ?? ""}-${parts.month ?? ""}-${parts.day ?? ""}`;
}

export function localNineAm(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const yearText = match?.[1];
  const monthText = match?.[2];
  const dayText = match?.[3];
  if (yearText === undefined || monthText === undefined || dayText === undefined) {
    throw new Error(`日期格式不合法: ${date}`);
  }
  return new Date(Number(yearText), Number(monthText) - 1, Number(dayText), 9, 0, 0, 0).toISOString();
}
