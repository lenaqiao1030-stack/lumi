/**
 * 处理器忙不过来时自己放慢（P-64）。
 * 忙不忙看主线程排队多久：定时器该响没响，晚了多少。一直晚就让页面隔久一点再来，缓过来再一点点恢复。
 */

const TICK_MS = 250;
/** 晚这么多算忙；低于后一个算缓过来 */
const BUSY_MS = 150;
const CALM_MS = 60;
/** 最多让页面隔这么久再来一次 */
const MAX_WAIT_SEC = 10;
/** 要画页面、要开会话的请求同时最多做几件；忙的时候少一点，别的先等着 */
const ACTIVE = 6;
const ACTIVE_BUSY = 3;

export interface Pressure {
  /** 页面至少隔几秒再来；不忙是 0 */
  waitSec(): number;
  high(): boolean;
  /** 排到了才开始，返回「做完了」。0 是说话，1 是已经在用的人，2 是新来的：先让前面的做完 */
  enter(rank: 0 | 1 | 2): Promise<() => void>;
  /** 画页面一张一张来，中间让出一次，健康检查插得进来 */
  turn(): Promise<void>;
  stop(): void;
}

export function createPressure(options: { tickMs?: number } = {}): Pressure {
  const tickMs = options.tickMs ?? TICK_MS;
  let due = performance.now() + tickMs;
  let late = 0;
  let wait = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    late = late * 0.5 + Math.max(0, now - due) * 0.5;
    due = now + tickMs;
    if (late > BUSY_MS) wait = Math.min(MAX_WAIT_SEC, Math.max(2, wait * 1.5));
    else if (late < CALM_MS) wait = wait <= 1.5 ? 0 : wait / 1.25;
    pump();
  }, tickMs);
  timer.unref();

  const line: (() => void)[] = [];
  let moving = false;
  const step = (): void => {
    const next = line.shift();
    if (next === undefined) {
      moving = false;
      return;
    }
    next();
    setImmediate(step);
  };
  const waiting: { rank: number; go: () => void }[] = [];
  let active = 0;
  const pump = (): void => {
    while (waiting.length > 0 && active < (wait > 0 ? ACTIVE_BUSY : ACTIVE)) {
      const rank = Math.min(...waiting.map((item) => item.rank));
      const [next] = waiting.splice(waiting.findIndex((item) => item.rank === rank), 1);
      active += 1;
      next?.go();
    }
  };
  return {
    // 错开一点，免得大家一起来
    waitSec: () => (wait === 0 ? 0 : Math.round(wait * (0.85 + Math.random() * 0.3) * 10) / 10),
    high: () => wait > 0,
    enter(rank) {
      return new Promise((resolve) => {
        let done = false;
        waiting.push({
          rank,
          go: () => resolve(() => {
            if (done) return;
            done = true;
            active -= 1;
            pump();
          }),
        });
        pump();
      });
    },
    turn() {
      return new Promise((resolve) => {
        line.push(resolve);
        if (moving) return;
        moving = true;
        setImmediate(step);
      });
    },
    stop: () => clearInterval(timer),
  };
}
