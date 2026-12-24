/** 排队的时间不算进时限：排队的那一层停表，外面套着的每一个时限都跟着停。 */

/** 能停的表 */
export interface Pausable {
  hold(): void;
  resume(): void;
}

export interface TimeLimit extends Pausable {
  readonly signal: AbortSignal;
  /** 一共停了多久（毫秒） */
  heldMs(): number;
  clear(): void;
}

/** 记住「外面套着哪些表」。只有真实版会排队，由它装上；别处（浏览器里的演示版）什么也不做 */
export interface ClockScope {
  get(): readonly Pausable[];
  run<T>(clocks: readonly Pausable[], fn: () => T): T;
}

let scope: ClockScope = { get: () => [], run: (_clocks, fn) => fn() };

export function useClockScope(next: ClockScope): void {
  scope = next;
}

/** 停了多久。可以停几层，全部放开才接着走 */
export function createStopwatch(onHold: () => void = () => {}, onResume: () => void = () => {}): Pausable & { heldMs(): number } {
  let holds = 0;
  let since = 0;
  let total = 0;
  return {
    hold() {
      holds += 1;
      if (holds > 1) return;
      since = performance.now();
      onHold();
    },
    resume() {
      holds -= 1;
      if (holds > 0) return;
      total += performance.now() - since;
      onResume();
    },
    heldMs: () => total + (holds > 0 ? performance.now() - since : 0),
  };
}

export function createTimeLimit(ms: number, onTimeout: (abort: (reason: unknown) => void) => void): TimeLimit {
  const controller = new AbortController();
  let left = ms;
  let started = performance.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cleared = false;
  const run = (): void => {
    if (cleared) return;
    started = performance.now();
    timer = setTimeout(() => onTimeout((reason) => controller.abort(reason)), Math.max(0, left));
  };
  const halt = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    left -= performance.now() - started;
  };
  const watch = createStopwatch(halt, run);
  run();
  return {
    ...watch,
    signal: controller.signal,
    clear() {
      cleared = true;
      if (timer !== null) clearTimeout(timer);
    },
  };
}

/** 在这里面排队时，这个表会停 */
export function timedBy<T>(clock: Pausable, run: () => Promise<T>): Promise<T> {
  return scope.run([...scope.get(), clock], run);
}

/** 开始排队：停下外面所有的表。返回「排到了」 */
export function holdClocks(): () => void {
  const clocks = scope.get();
  for (const clock of clocks) clock.hold();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    for (const clock of clocks) clock.resume();
  };
}
