import { CATCH_UP_FILES, owedToday, readCatchUpData } from "../pa/catch-up.js";
import { localDate } from "../pa/clock.js";
import { parseRules } from "../pa/rules.js";
import { slotToday } from "../pa/timers.js";
import { createFileStore } from "../store/index.js";
import type { CloudDb } from "./db.js";
import type { CloudHandler } from "./http.js";
import { CLAIM_FILE, claimedByOther, sessionRules, type CloudSession } from "./session.js";
import { readOnly } from "./signals.js";

/**
 * 每天 09:00 以后，替没打开页面的访客把欠的追踪和备资料做完。
 * 谁还欠着，每次都从访客的数据里现算：重启后只剩没做完的，做完的不会再做。
 */

const MINUTE = 60_000;
const SEEN_WITHIN_DAYS = 14;
const DEFAULT_CONCURRENCY = 2;
/** 一位访客最多做这么久；做不完的下一趟接着做 */
const VISITOR_MS = 10 * MINUTE;
const POLL_MS = 200;
/** 别的实例占着、备资料没做成：隔这么久再看一趟 */
const SOON_MINUTES = 11;
/** 模型一直停着：越隔越久再来，最长是 SOON_MINUTES 的几倍 */
const MAX_HELD_STEP = 3;
/** 一直出错时一天最多跑几趟；因为模型停着没做成的不算 */
const MAX_PASSES = 8;
/** 处理器忙、有人在说话的时候，下一位最多再等这么久 */
const YIELD_MS = MINUTE;

export interface RoundOptions {
  db: Pick<CloudDb, "recentVisitors" | "loadVersionedFiles">;
  lookAfter: CloudHandler["lookAfter"];
  now: () => Date;
  log: (text: string) => void;
  /** 主模型停着：先不替大家看，过一会儿再来 */
  paused?: () => boolean;
  /** 主模型停过、还没试成：一次只照看一位，免得几位一起白试 */
  shaky?: () => boolean;
  /** 处理器忙不过来，或者有人正在等回答：先让说话的人 */
  crowded?: () => boolean;
  /** 顺便重算这位访客每天那几个数，一天一次；不会抛错 */
  count?: (visitorId: string) => Promise<void>;
  /** 盯数字的，记到数以后隔几天再查；不传或 0 是不做 */
  numberEveryDays?: number;
  concurrency?: number;
  visitorMs?: number;
  pollMs?: number;
}

export interface DailyRound {
  /** 每分钟调一次；没到 09:00 或今天做完了就什么也不做 */
  tick(): Promise<void>;
  /** 预算那边每花一笔说一声；只算这一轮正在照看的访客 */
  spent(spend: { visitorId: string | null; kind: "model" | "search"; costMicros: number }): void;
  /** 不再照看下一位；正在做的由会话收起时停下 */
  stop(): void;
}

export function createDailyRound(options: RoundOptions): DailyRound {
  const rules = parseRules(sessionRules(options.numberEveryDays)).rules;
  /** 每次的数另存一份；要隔几天查时，得先看上次记到没有 */
  const names = [...CATCH_UP_FILES, ...(rules.watch.numberEveryDays > 1 ? ["watch_extras", "run_extras"] : [])];
  const nowMs = (): number => options.now().getTime();
  const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  const caring = new Set<string>();
  let day = "";
  let passes = 0;
  let nextPassMs = 0;
  /** 这一趟有人因为模型停着没看成；连着几趟都这样 */
  let held = false;
  let heldPasses = 0;
  /** 今天已经试过、没成的：排到后面，先看还没试过的 */
  const tried = new Set<string>();
  const counted = new Set<string>();
  /** 今天最后一行日志写的是不是「做完了」；null 是今天还没写过 */
  let loggedFinished: boolean | null = null;
  let running = false;
  let stopped = false;
  let sum = { visitors: 0, watches: 0, changed: 0, failed: 0, modelCalls: 0, searches: 0, costMicros: 0 };

  function retryAt(minutes: number): void {
    nextPassMs = Math.min(nextPassMs, nowMs() + minutes * MINUTE);
  }

  function hold(): void {
    held = true;
    retryAt(SOON_MINUTES * Math.min(MAX_HELD_STEP, heldPasses + 1));
  }

  async function wait(session: CloudSession): Promise<boolean> {
    const deadline = Date.now() + (options.visitorMs ?? VISITOR_MS);
    while (session.busy()) {
      if (Date.now() >= deadline) return false;
      await pause(options.pollMs ?? POLL_MS);
    }
    return true;
  }

  async function care(visitorId: string): Promise<void> {
    const read = async () => {
      const { files } = await options.db.loadVersionedFiles(visitorId, [CLAIM_FILE, ...names.map((name) => `data/${name}.json`)]);
      const data = readCatchUpData(createFileStore("data", readOnly(files)), "me");
      return { claim: files.get(CLAIM_FILE), owed: (inMinutes: number) => owedToday(data, new Date(nowMs() + inMinutes * MINUTE), rules).length > 0 };
    };
    const before = await read();
    if (before.owed(0)) {
      if (stopped) return;
      if (options.paused?.() === true) return hold();
      if (claimedByOther(before.claim, options.now(), null)) return retryAt(SOON_MINUTES);
      caring.add(visitorId);
      const since = options.now().toISOString();
      try {
        await options.lookAfter(visitorId, async (session) => {
          if (!(await session.catchUp())) return options.paused?.() === true ? hold() : retryAt(SOON_MINUTES);
          const finished = await wait(session);
          const done = session.tally(since);
          sum.visitors += 1;
          sum.watches += done.watches;
          sum.changed += done.changed;
          sum.failed += done.failed + (finished ? 0 : 1);
          if (done.failed > 0) tried.add(visitorId);
        });
      } finally {
        caring.delete(visitorId);
      }
    }
    const after = before.owed(0) ? await read() : before;
    if (after.owed(SOON_MINUTES)) retryAt(SOON_MINUTES);
    else if (after.owed(rules.watch.retryMinutes + 1)) retryAt(rules.watch.retryMinutes + 1);
  }

  function writeLine(startedMs: number, finished: boolean): void {
    loggedFinished = finished;
    options.log(JSON.stringify({
      event: "daily_round",
      visitors: sum.visitors,
      watches: sum.watches,
      changed: sum.changed,
      model_calls: sum.modelCalls,
      searches: sum.searches,
      cost_micros: sum.costMicros,
      duration_ms: Date.now() - startedMs,
      failed: sum.failed,
      finished,
    }));
  }

  async function pass(startedMs: number): Promise<void> {
    sum = { visitors: 0, watches: 0, changed: 0, failed: 0, modelCalls: 0, searches: 0, costMicros: 0 };
    nextPassMs = Number.POSITIVE_INFINITY;
    held = false;
    const recent = await options.db.recentVisitors(new Date(nowMs() - SEEN_WITHIN_DAYS * 24 * 60 * MINUTE).toISOString());
    const queue = [...recent.filter((id) => !tried.has(id)), ...recent.filter((id) => tried.has(id))];
    let active = 0;
    const worker = async (): Promise<void> => {
      for (let id = queue.shift(); id !== undefined && !stopped; id = queue.shift()) {
        for (const until = Date.now() + YIELD_MS; options.crowded?.() === true && !stopped && Date.now() < until; ) await pause(options.pollMs ?? POLL_MS);
        while (active > 0 && options.shaky?.() === true && !stopped) await pause(options.pollMs ?? POLL_MS);
        active += 1;
        try {
          await care(id);
        } catch {
          // 一位访客出错不影响下一位；过一会儿再试
          sum.failed += 1;
          retryAt(SOON_MINUTES);
        } finally {
          active -= 1;
        }
        if (options.count === undefined || counted.has(id)) continue;
        counted.add(id);
        await options.count(id);
      }
    };
    await Promise.all(Array.from({ length: options.concurrency ?? DEFAULT_CONCURRENCY }, worker));
    const finished = !stopped && nextPassMs === Number.POSITIVE_INFINITY;
    // 空跑一趟不用再记；但前一行还停在「没做完」，这一趟确认做完了，就补一行收尾
    if (sum.visitors + sum.failed === 0 && loggedFinished === finished) return;
    writeLine(startedMs, finished);
  }

  return {
    async tick() {
      const now = options.now();
      const slotMs = slotToday(now, rules.watch.checkAt);
      if (running || stopped || slotMs === null || now.getTime() < slotMs) return;
      if (day !== localDate(now)) {
        day = localDate(now);
        passes = 0;
        heldPasses = 0;
        tried.clear();
        counted.clear();
        loggedFinished = null;
        nextPassMs = 0;
      }
      if (now.getTime() < nextPassMs || passes >= MAX_PASSES) return;
      running = true;
      passes += 1;
      const startedMs = Date.now();
      try {
        await pass(startedMs);
        heldPasses = held ? heldPasses + 1 : 0;
        if (held) passes -= 1;
      } catch {
        // 名单没读到：也算一趟，数据库一直不通时不会整天重试
        nextPassMs = nowMs() + 5 * MINUTE;
        sum.failed += 1;
        writeLine(startedMs, false);
      } finally {
        running = false;
      }
    },
    spent({ visitorId, kind, costMicros }) {
      if (visitorId === null || !caring.has(visitorId)) return;
      if (kind === "model") sum.modelCalls += 1;
      else sum.searches += 1;
      sum.costMicros += costMicros;
    },
    stop() {
      stopped = true;
    },
  };
}
