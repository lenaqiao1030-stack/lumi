import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { holdClocks, useClockScope, type Pausable } from "../agent/time-limit.js";
import type { Turns } from "../assistant/turns.js";
import { markCallNotSent, markCallRejected } from "../billing/call-boundary.js";
import { ModelUnavailableError, PROVIDER_NO_QUOTA } from "../model/busy.js";
import { askedWaitMs } from "./retry-after.js";

/**
 * 发给供应商的请求都从这里过：同时几个、每分钟几次、搜索每秒几次，全站一起算。
 * 先后：用户在等的对话；用户刚点的第一次追踪、资料、清单；09:00 那一轮和早报。
 * 后两种占不满，总给对话留着位置。
 */

/** 0 对话，1 刚点的，2 每天的 */
type Rank = 0 | 1 | 2;
/** 1、2 级加起来最多占八成，2 级自己最多占一半 */
const ASKED_SHARE = 0.8;
const DAILY_SHARE = 0.5;
/** 到对方那边的时间有快有慢，窗口放宽一点 */
const MINUTE_MS = 61_000;
const SECOND_MS = 1_100;
/** 对话一共最多排这么久 */
const CHAT_WAIT_MS = 75_000;
/** 别的一次请求最多排这么久：预留 10 分钟过期，要赶在它前面 */
const CALL_WAIT_MS = 8 * 60_000;
/** 排了这么久才告诉用户前面有几位 */
const TELL_AFTER_MS = 5_000;
/** 对方没说等多久时，最多隔这么久再试一次 */
const MAX_GUESS_MS = 10_000;
const MAX_ASKED_MS = 60_000;
/** 被挡过以后先放一个去试；发出去这么久没被挡，就是好了 */
const PROBE_MS = 3_000;
/** 处理器忙的时候，同时最多查几件、隔多久再看一次还忙不忙 */
const CROWDED_ACTIVE = 2;
const CROWDED_POLL_MS = 1_000;
/** 每天的检查：处理器忙、或者有人在等回答，就先让着，最多让这么久 */
const DAILY_YIELD_MS = 60_000;
/** 每天的检查隔这么久才开始下一件：让完路以后，不会几件一起挤上来 */
const DAILY_APART_MS = 2_000;

const clocks = new AsyncLocalStorage<readonly Pausable[]>();
useClockScope({ get: () => clocks.getStore() ?? [], run: (list, fn) => clocks.run(list, fn) });

const errorBody = z.object({ error: z.object({ type: z.string() }) });

function typeOf(raw: ArrayBuffer): string | null {
  try {
    return errorBody.parse(JSON.parse(new TextDecoder().decode(raw))).error.type;
  } catch {
    return null;
  }
}

/** 一件事（一句对话、一次检查）：同一件事的几次请求共用一个位置 */
interface Turn {
  readonly rank: Rank;
  readonly order: number;
  readonly startedAt: number;
  waitedMs: number;
}

interface Waiter {
  turn: Turn;
  grant: (done: (limited: number | null) => void) => void;
}

interface GateOptions {
  /** 第几级和比它更靠后的，加起来最多占几个 */
  active: readonly [number, number, number];
  perWindow: readonly [number, number, number];
  windowMs: number;
  probeMs: number;
  crowded?: () => boolean;
  /** 有人正在等回答 */
  talking?: () => boolean;
}

function shares(total: number): readonly [number, number, number] {
  const part = (share: number): number => Math.max(1, Math.floor(total * share));
  return [total, part(ASKED_SHARE), part(DAILY_SHARE)];
}

function before(left: Turn, right: Turn): boolean {
  return left.rank !== right.rank ? left.rank < right.rank : left.order < right.order;
}

class Gate {
  private readonly waiting: Waiter[] = [];
  private sent: { at: number; rank: Rank }[] = [];
  private readonly active: [number, number, number] = [0, 0, 0];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private blockedUntil = 0;
  /** 刚被对方挡过：到点先放一个去试，过了再全放 */
  private careful = false;
  private probing = false;

  constructor(private readonly options: GateOptions) {}

  /** 前面还有几件同样的事 */
  ahead(turn: Turn): number | null {
    if (!this.waiting.some((item) => item.turn === turn)) return null;
    return new Set(this.waiting.filter((item) => item.turn.rank === turn.rank && before(item.turn, turn)).map((item) => item.turn)).size;
  }

  /** 排到了就返回「做完了」；limited 是对方嫌太快、要等多久 */
  enter(turn: Turn, maxWaitMs: number, signal: AbortSignal | null | undefined, stopped: (why: "full" | "aborted") => Error): Promise<(limited: number | null) => void> {
    return new Promise((resolve, reject) => {
      const started = performance.now();
      const resume = holdClocks();
      let limit: ReturnType<typeof setTimeout> | null = null;
      const leave = (): void => {
        const at = this.waiting.indexOf(waiter);
        if (at !== -1) this.waiting.splice(at, 1);
        if (limit !== null) clearTimeout(limit);
        signal?.removeEventListener("abort", abort);
        turn.waitedMs += performance.now() - started;
        resume();
      };
      const quit = (why: "full" | "aborted"): void => {
        leave();
        reject(stopped(why));
        this.pump();
      };
      const abort = (): void => quit("aborted");
      const waiter: Waiter = {
        turn,
        grant: (done) => {
          leave();
          resolve(done);
        },
      };
      this.waiting.push(waiter);
      if (signal?.aborted === true) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      if (Number.isFinite(maxWaitMs)) limit = setTimeout(() => quit("full"), Math.max(0, maxWaitMs));
      this.pump();
    });
  }

  /** 对方没说等多久：等到窗口里最早的那次出去 */
  nextWindowMs(): number {
    const first = this.sent[0];
    return first === undefined ? 0 : Math.max(0, first.at + this.options.windowMs - performance.now());
  }

  private below(rank: Rank): number {
    return this.active.slice(rank).reduce((sum, count) => sum + count, 0);
  }

  /** 这件事还要等多久才能发；null 是要等别人做完 */
  private delay({ rank, startedAt }: Turn, now: number): number | null {
    if (this.careful && this.probing) return null;
    if (rank === 2 && now - startedAt < DAILY_YIELD_MS && (this.options.talking?.() === true || this.options.crowded?.() === true)) return CROWDED_POLL_MS;
    let wait = Math.max(0, this.blockedUntil - now);
    for (const level of [0, 1, 2] as const) {
      if (level > rank) break;
      if (this.below(level) >= this.options.active[level]) return null;
      if (level === 1 && this.below(1) >= CROWDED_ACTIVE && this.options.crowded?.() === true) return CROWDED_POLL_MS;
      const counted = this.sent.filter((item) => item.rank >= level);
      const oldest = counted[counted.length - this.options.perWindow[level]];
      if (oldest !== undefined) wait = Math.max(wait, oldest.at + this.options.windowMs - now);
    }
    return wait;
  }

  private pump(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (;;) {
      const now = performance.now();
      this.sent = this.sent.filter((item) => item.at + this.options.windowMs > now);
      const next = this.waiting.reduce<Waiter | null>((best, item) => (best === null || before(item.turn, best.turn) ? item : best), null);
      if (next === null) return;
      const wait = this.delay(next.turn, now);
      if (wait === null) return;
      if (wait > 0) {
        this.timer = setTimeout(() => this.pump(), Math.ceil(wait));
        return;
      }
      this.start(next, now);
    }
  }

  private start(waiter: Waiter, now: number): void {
    const { rank } = waiter.turn;
    let probe = this.careful;
    const passed = (): void => {
      if (!probe) return;
      probe = false;
      this.probing = false;
      this.careful = false;
    };
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (probe) {
      this.probing = true;
      timer = setTimeout(() => {
        passed();
        this.pump();
      }, this.options.probeMs);
    }
    this.active[rank] += 1;
    this.sent.push({ at: now, rank });
    let done = false;
    waiter.grant((limited) => {
      if (done) return;
      done = true;
      this.active[rank] -= 1;
      if (timer !== null) clearTimeout(timer);
      if (limited !== null) {
        if (probe) this.probing = false;
        probe = false;
        this.careful = true;
        this.blockedUntil = Math.max(this.blockedUntil, performance.now() + limited);
      } else passed();
      this.pump();
    });
  }
}

export interface ProviderQueueOptions {
  concurrency: number;
  rpm: number;
  searchQps: number;
  log: (text: string) => void;
  /** 测试用 */
  chatWaitMs?: number;
  windowMs?: { model: number; search: number };
  tellAfterMs?: number;
  probeMs?: number;
  dailyApartMs?: number;
  /** 处理器忙不过来：先让说话的人，查资料少开几件 */
  crowded?: () => boolean;
}

export interface ProviderQueue {
  /** 包一层：排到了才发。对方嫌太快就按它说的等，再排 */
  fetch(kind: "model" | "search", impl: typeof fetch, behavior?: { retryRateLimited?: boolean }): typeof fetch;
  visitor(): Turns;
  /** 有人正在等回答 */
  talking(): boolean;
}

export function createProviderQueue(options: ProviderQueueOptions): ProviderQueue {
  const chatWaitMs = options.chatWaitMs ?? CHAT_WAIT_MS;
  const tellAfterMs = options.tellAfterMs ?? TELL_AFTER_MS;
  const probeMs = options.probeMs ?? PROBE_MS;
  const slots = shares(options.concurrency);
  const model = new Gate({ active: slots, perWindow: shares(options.rpm), windowMs: options.windowMs?.model ?? MINUTE_MS, probeMs });
  const search = new Gate({ active: [Infinity, Infinity, Infinity], perWindow: [options.searchQps, options.searchQps, options.searchQps], windowMs: options.windowMs?.search ?? SECOND_MS, probeMs });
  let talks = 0;
  // 查资料要问好几次：先开始的先做完，不让一百件一起做到一半
  const starts = new Gate({ active: [Infinity, slots[1], slots[2]], perWindow: [Infinity, Infinity, 1], windowMs: options.dailyApartMs ?? DAILY_APART_MS, probeMs, crowded: options.crowded, talking: () => talks > 0 });
  const current = new AsyncLocalStorage<Turn>();
  let order = 0;
  const turnOf = (rank: Rank): Turn => ({ rank, order: ++order, startedAt: performance.now(), waitedMs: 0 });

  /** 一次也没发，或发了被挡回来：都不花钱 */
  const stop = (refused: boolean, error: Error): Error => (refused ? markCallRejected(error) : markCallNotSent(error));

  function queued(kind: "model" | "search", impl: typeof fetch, behavior: { retryRateLimited?: boolean } = {}): typeof fetch {
    const gate = kind === "model" ? model : search;
    return async (input, init) => {
      const turn = current.getStore() ?? turnOf(2);
      const from = turn.rank === 0 ? 0 : turn.waitedMs;
      const max = turn.rank === 0 ? chatWaitMs : CALL_WAIT_MS;
      const signal = init?.signal;
      for (let refused = false; ; refused = true) {
        const done = await gate.enter(turn, max - (turn.waitedMs - from), signal, (why) => {
          if (why === "aborted") return stop(refused, new DOMException("排队的时候停止", signal?.reason instanceof Error ? signal.reason.name : "AbortError"));
          options.log(JSON.stringify({ event: "provider_queue_full", kind, rank: turn.rank, waited_ms: Math.round(turn.waitedMs), refused }));
          return stop(refused, new ModelUnavailableError("busy", "排了很久还没排到"));
        });
        let limited: number | null = null;
        try {
          const response = await impl(input, init);
          // 读完才算做完；已经回了错误、只是原因没读完，照样是没有答
          const raw = await response.arrayBuffer().catch((error: unknown) => {
            if (response.ok) throw error;
            return new ArrayBuffer(0);
          });
          const type = response.ok ? null : typeOf(raw);
          const tooFast = response.status === 429 && (kind === "search" ? type !== PROVIDER_NO_QUOTA : type === "rate_limit_reached_error");
          if (!tooFast) return new Response(raw, { status: response.status, headers: response.headers });
          limited = Math.min(MAX_ASKED_MS, askedWaitMs(response.headers) ?? Math.max(1_000, Math.min(MAX_GUESS_MS, gate.nextWindowMs())));
          options.log(JSON.stringify({ event: "provider_rate_limited", kind, wait_ms: Math.round(limited) }));
          if (behavior.retryRateLimited === false) return new Response(raw, { status: response.status, headers: response.headers });
        } finally {
          done(limited);
        }
      }
    };
  }

  return {
    fetch: queued,
    talking: () => talks > 0,
    visitor() {
      const lining = new Set<string>();
      let chat: Turn | null = null;
      return {
        async chat(run) {
          const turn = turnOf(0);
          chat = turn;
          talks += 1;
          try {
            return await current.run(turn, run);
          } finally {
            talks -= 1;
            if (chat === turn) chat = null;
          }
        },
        async work(job, run) {
          const turn = turnOf(job.first ? 1 : 2);
          lining.add(job.targetId);
          let done: (limited: null) => void;
          try {
            done = await starts.enter(turn, Infinity, job.signal, () => new Error("还没排到就停下了"));
          } finally {
            lining.delete(job.targetId);
          }
          try {
            return await current.run(turn, run);
          } finally {
            done(null);
          }
        },
        chatAhead: () => (chat === null || performance.now() - chat.startedAt < tellAfterMs ? null : model.ahead(chat)),
        lining: () => lining,
      };
    },
  };
}
