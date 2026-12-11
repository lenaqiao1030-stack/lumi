import { readFileSync } from "node:fs";
import type { Limits, ModelClient } from "../agent/index.js";
import type { CliDeps } from "../cli/run.js";
import {
  briefingsFileSchema,
  eventsFileSchema,
  reportSchema,
  type Briefing,
  type Event,
  type EventsFile,
} from "../schemas/index.js";
import type { Store } from "../store/index.js";
import type { SearchProvider } from "../tools/index.js";
import { localDate } from "./clock.js";
import { newBriefingId } from "./ids.js";
import { enqueue, markDone, markFailed, type EnqueueInput } from "./inbox.js";

const ERROR_CHARS = 500;
const REPORT_ID = /^\d{4}-\d{2}-\d{2}-ai$/;

const DAILY_LIMITS: Limits = {
  maxTurns: 8,
  maxToolCalls: 16,
  maxTotalTokens: 200_000,
  maxDurationMs: 300_000,
};

export interface BriefingJobResult {
  reportId: string | null;
  error?: string;
}

export interface BriefingJobState {
  running: boolean;
  startedAt: string | null;
}

export interface WorkerRules {
  decide: { dailyMax: number };
  undo: { seconds: number };
}

export interface WorkerContext {
  store: Store;
  clock: { now(): Date };
  userId: string;
  random: () => number;
  redactSecrets?: readonly string[];
  stderr?: (text: string) => void;
  /** P-04 把规则交给工作循环。本文件只接收,具体使用在后续 spec。 */
  rules?: WorkerRules;
  runBriefingJob?: () => Promise<BriefingJobResult>;
  runDaily?: (input: {
    deps: CliDeps;
    model: ModelClient;
    search: SearchProvider;
    limits: Limits;
    secrets: readonly string[];
    userId: string;
  }) => Promise<number>;
}

export interface Worker {
  runOnce(): Promise<boolean>;
  kick(): void;
  waitFor(eventId: string, timeoutMs: number): Promise<void>;
  start(): void;
  stop(): void;
  briefingJobState(): BriefingJobState;
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "未知错误";
}

function clip(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    out = out.split(secret).join("***");
  }
  return out;
}

function emptyEvents(): EventsFile {
  return { version: 1, items: [] };
}

export function createWorker(ctx: WorkerContext): Worker {
  const secrets = ctx.redactSecrets ?? [];
  let jobState: BriefingJobState = { running: false, startedAt: null };
  let started = false;
  let pumping = false;
  let kickAgain = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  function readEvents(): EventsFile {
    return ctx.store.read("events", eventsFileSchema, emptyEvents());
  }

  function writeEvents(file: EventsFile): void {
    ctx.store.write("events", eventsFileSchema, file);
  }

  function clean(text: string): string {
    return clip(redact(text, secrets), ERROR_CHARS);
  }

  function randomShifted(attempt: number): () => number {
    return () => {
      const raw = ctx.random();
      const base = Number.isFinite(raw) ? raw : 0;
      const shifted = base + attempt / 36;
      return shifted - Math.floor(shifted);
    };
  }

  function appendEvent(input: EnqueueInput): void {
    const now = ctx.clock.now();
    let file = readEvents();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const result = enqueue(file, input, now, randomShifted(attempt));
      const clash = file.items.some((item) => item.id === result.event.id);
      if (!clash && result.created) {
        writeEvents(result.file);
        return;
      }
      file = readEvents();
    }
  }

  function nextOwn(file: EventsFile): Event | null {
    const pending = file.items.filter((item) => item.status === "pending" && item.userId === ctx.userId);
    pending.sort((left, right) => {
      if (left.createdAt < right.createdAt) return -1;
      if (left.createdAt > right.createdAt) return 1;
      if (left.id < right.id) return -1;
      if (left.id > right.id) return 1;
      return 0;
    });
    return pending[0] ?? null;
  }

  function fail(eventId: string, message: string): void {
    const file = readEvents();
    const current = file.items.find((item) => item.id === eventId);
    if (current === undefined || current.status !== "pending") return;
    writeEvents(markFailed(file, eventId, ctx.clock.now(), clean(message)));
  }

  function succeed(eventId: string): void {
    const file = readEvents();
    writeEvents(markDone(file, eventId, ctx.clock.now()));
  }

  function reportFromDisk(date: string): BriefingJobResult {
    const reportId = `${date}-ai`;
    if (!REPORT_ID.test(reportId)) return { reportId: null, error: "晨会日期不合法" };
    let text: string;
    try {
      text = readFileSync(`reports/${reportId}.json`, "utf8");
    } catch (error) {
      if (isEnoent(error)) return { reportId: null, error: "没有读到晨会报告" };
      return { reportId: null, error: errorText(error) };
    }
    try {
      const parsed = reportSchema.safeParse(JSON.parse(text));
      if (!parsed.success) return { reportId: null, error: "晨会报告未通过校验" };
    } catch (error) {
      return { reportId: null, error: errorText(error) };
    }
    return { reportId };
  }

  function startDaily(): Promise<BriefingJobResult> {
    const now = ctx.clock.now();
    const runDaily = ctx.runDaily;
    if (runDaily === undefined) return Promise.resolve({ reportId: null, error: "未配置晨会任务" });
    const deps: CliDeps = {
      env: {},
      stdout: () => {},
      stderr: () => {},
      writeTrace: () => {},
      fetchImpl: globalThis.fetch.bind(globalThis),
      resolveHost: async () => [],
      signal: new AbortController().signal,
      now: () => ctx.clock.now(),
    };
    const model: ModelClient = {
      async complete() {
        return { text: "", toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } };
      },
    };
    const search: SearchProvider = {
      async search() {
        return [];
      },
    };
    const pending = runDaily({
      deps,
      model,
      search,
      limits: DAILY_LIMITS,
      secrets,
      userId: ctx.userId,
    });
    return pending.then(
      () => reportFromDisk(localDate(now)),
      (error: unknown) => ({ reportId: null, error: errorText(error) }),
    );
  }

  function startJob(): Promise<BriefingJobResult> {
    if (ctx.runDaily !== undefined) return startDaily();
    if (ctx.runBriefingJob !== undefined) return ctx.runBriefingJob();
    return Promise.resolve({ reportId: null, error: "未配置晨会任务" });
  }

  function commitJobDone(result: BriefingJobResult): void {
    const reportId =
      typeof result.reportId === "string" && result.reportId.length >= 1 && result.reportId.length <= 20
        ? result.reportId
        : null;
    const error = result.error === undefined ? undefined : clean(result.error);
    const payload =
      error !== undefined && error.length > 0
        ? { job: "briefing" as const, reportId, error }
        : { job: "briefing" as const, reportId };
    appendEvent({ userId: ctx.userId, type: "job_done", payload });
  }

  function reportWatchError(error: unknown): void {
    const message = clean(errorText(error));
    const line = JSON.stringify({
      level: "error",
      run_id: null,
      component: "pa.worker",
      msg: "晨会 job_done 入队失败",
      error: message,
    });
    try {
      ctx.stderr?.(`${line}\n`);
    } catch {
      // 日志输出失败时不再抛,避免变成未处理拒绝。
    }
  }

  function watch(job: Promise<BriefingJobResult>): void {
    let chain = job.then(
      (result) => result,
      (error: unknown) => ({ reportId: null, error: errorText(error) }),
    );
    // 注入的长任务晚两个微任务再入队,本轮 runOnce 不会把它立刻消费掉。
    // runDaily 自己已经多一层 then,不再额外等待。
    const hops = ctx.runDaily === undefined ? 2 : 0;
    for (let hop = 0; hop < hops; hop += 1) {
      chain = chain.then((result) => result);
    }
    void chain
      .then((result) => {
        jobState = { running: false, startedAt: null };
        try {
          commitJobDone(result);
        } catch (error) {
          jobState = { running: false, startedAt: null };
          reportWatchError(error);
        }
        kick();
      })
      .catch((error: unknown) => {
        jobState = { running: false, startedAt: null };
        reportWatchError(error);
      });
  }

  function writeBriefing(reportId: string | null): void {
    const now = ctx.clock.now();
    const date = localDate(now);
    const existing = ctx.store.read("briefings", briefingsFileSchema, { version: 1, items: [] });
    const record: Briefing = {
      id: freshBriefingId(date, existing.items.map((item) => item.id)),
      userId: ctx.userId,
      date,
      reportId,
      digestNoticeIds: [],
      askNoticeIds: [],
      createdAt: now.toISOString(),
    };
    ctx.store.write("briefings", briefingsFileSchema, {
      version: 1,
      items: [...existing.items, record],
    });
  }

  function freshBriefingId(date: string, taken: readonly string[]): string {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const id = newBriefingId(date, randomShifted(attempt));
      if (!taken.includes(id)) return id;
    }
    return newBriefingId(date, randomShifted(8));
  }

  function handle(event: Event): void {
    if (event.type === "generate_briefing") {
      if (jobState.running) {
        succeed(event.id);
        return;
      }
      // 同步抛错也算长任务失败:收成失败结果后照常标 done 并走 watch,从而入队 job_done。
      let job: Promise<BriefingJobResult>;
      try {
        job = startJob();
      } catch (error) {
        job = Promise.resolve({ reportId: null, error: errorText(error) });
      }
      jobState = { running: true, startedAt: ctx.clock.now().toISOString() };
      succeed(event.id);
      watch(job);
      return;
    }
    if (event.type === "job_done" && event.payload.job === "briefing") {
      writeBriefing(event.payload.reportId);
      succeed(event.id);
      return;
    }
    fail(event.id, `暂不支持的事件类型:${event.type}`);
  }

  async function runOnce(): Promise<boolean> {
    const event = nextOwn(readEvents());
    if (event === null) return false;
    try {
      handle(event);
    } catch (error) {
      fail(event.id, errorText(error));
    }
    return true;
  }

  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
      while (started && kickAgain) {
        kickAgain = false;
        while (started) {
          const did = await runOnce();
          if (!did) break;
        }
      }
    } finally {
      pumping = false;
      if (started && kickAgain) void pump();
    }
  }

  function kick(): void {
    if (!started) return;
    kickAgain = true;
    void pump();
  }

  function waitFor(eventId: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve) => {
      const check = (): void => {
        const event = readEvents().items.find((item) => item.id === eventId);
        if (event !== undefined && event.status !== "pending") {
          resolve();
          return;
        }
        const left = deadline - Date.now();
        if (left <= 0) {
          resolve();
          return;
        }
        setTimeout(check, Math.min(20, left));
      };
      check();
    });
  }

  function start(): void {
    if (started) return;
    started = true;
    timer = setInterval(() => {
      kick();
    }, 1000);
    timer.unref();
    kick();
  }

  function stop(): void {
    started = false;
    kickAgain = false;
    if (timer !== null) clearInterval(timer);
    timer = null;
  }

  return {
    runOnce,
    kick,
    waitFor,
    start,
    stop,
    briefingJobState: () => ({ ...jobState }),
  };
}
