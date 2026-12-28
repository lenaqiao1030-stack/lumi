import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { runChat } from "../assistant/chat.js";
import { withQuota } from "../assistant/quota.js";
import { runNumberCheck } from "../assistant/number-check.js";
import { createRecheckNotes, runRecheck } from "../assistant/recheck/index.js";
import { runCheck as runCheckJob, type CheckJobInput, type CheckRun } from "../assistant/check.js";
import {
  runBrief as runBriefJob,
  runList as runListJob,
  type BriefJobInput,
  type BriefRun,
  type ListJobInput,
  type ListRun,
} from "../assistant/material.js";
import { createJsonlTraceSink, emitTrace, redactSecrets } from "../assistant/harness/trace.js";
import { createKimiSearchProvider } from "../tools/index.js";
import { ModelConfigError } from "../model/index.js";
import type { ModelClient } from "../agent/index.js";
import type { SearchProvider } from "../tools/index.js";
import { owedNow } from "../pa/away.js";
import { owedToday, readCatchUpData } from "../pa/catch-up.js";
import { createAdjustableClock, createClockOffset, localDate } from "../pa/clock.js";
import {
  briefingSource,
  briefSource,
  createScanner,
  listSource,
  reminderSources,
  overdueSource,
  trimSource,
  watchSource,
  type TimerData,
} from "../pa/timers.js";
import { createUndoRegistry } from "../pa/undo.js";
import { createWorker, type BriefingJobResult } from "../pa/worker.js";
import {
  clockFileSchema,
  defaultSettings,
  goalsFileSchema,
  jobsFileSchema,
  materialsFileSchema,
  reportSchema,
  runsFileSchema,
  settingsFileSchema,
  suggestionsFileSchema,
  type Report,
  todosFileSchema,
  watchesFileSchema,
} from "../schemas/index.js";
import { createFileStore } from "../store/index.js";
import { createHandler } from "../server/handler.js";
import { parseRules } from "../pa/rules.js";
import { runDaily } from "./daily.js";
import { createModel, defaultUrlNotes, readConfig, readLimits, readUserId, type CliDeps } from "./run.js";

const REPORT_ID = /^\d{4}-\d{2}-\d{2}-ai$/;
const ERROR_CHARS = 500;
const JOB_TRACE = /^j_[a-z0-9]{12}$/;
const TIMER_SOURCES = [...reminderSources, watchSource, trimSource, overdueSource, briefSource, listSource];

function readInjectedRunList(deps: CliDeps): ((input: ListJobInput) => Promise<ListRun>) | undefined {
  if (!("runList" in deps)) return undefined;
  const value = (deps as { runList?: unknown }).runList;
  if (typeof value !== "function") return undefined;
  return value as (input: ListJobInput) => Promise<ListRun>;
}

function readInjectedRunBrief(deps: CliDeps): ((input: BriefJobInput) => Promise<BriefRun>) | undefined {
  if (!("runBrief" in deps)) return undefined;
  const value = (deps as { runBrief?: unknown }).runBrief;
  if (typeof value !== "function") return undefined;
  return value as (input: BriefJobInput) => Promise<BriefRun>;
}

type CheckProgressHooks = {
  onProgress?: (progress: { stage: "search" | "write" | "verify"; pagesRead: number }) => void;
  signal?: AbortSignal;
};

export function forwardRunCheck(
  injected: ((input: CheckJobInput, hooks?: CheckProgressHooks) => Promise<CheckRun>) | undefined,
  pipeline: (input: CheckJobInput, hooks?: CheckProgressHooks) => Promise<CheckRun>,
  input: CheckJobInput,
  hooks?: CheckProgressHooks,
): Promise<CheckRun> {
  if (injected !== undefined) return injected(input, hooks);
  return pipeline(input, hooks);
}

function readInjectedRunCheck(
  deps: CliDeps,
): ((input: CheckJobInput, hooks?: CheckProgressHooks) => Promise<CheckRun>) | undefined {
  if (!("runCheck" in deps)) return undefined;
  const value = (deps as { runCheck?: unknown }).runCheck;
  if (typeof value !== "function") return undefined;
  return value as (input: CheckJobInput, hooks?: CheckProgressHooks) => Promise<CheckRun>;
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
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

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "未知错误";
}

function readPort(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return 4173;
  const text = raw.trim();
  if (!/^[0-9]+$/.test(text)) return null;
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  return port;
}

function readText(deps: CliDeps, path: string): string | null {
  if (deps.readFile !== undefined) return deps.readFile(path);
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

export async function runServe(deps: CliDeps): Promise<number> {
  const port = readPort(deps.env.LUMI_PORT);
  if (port === null) {
    deps.stderr("配置错误: LUMI_PORT 必须是 1024 到 65535 之间的整数\n");
    return 2;
  }
  const configured = readConfig(deps.env);
  const limits = readLimits(deps.env);
  if (!limits.ok) {
    deps.stderr(`${limits.message}\n`);
    return 2;
  }
  const user = readUserId(deps.env);
  if (!user.ok) {
    deps.stderr(`${user.message}\n`);
    return 2;
  }
  if (deps.listen === undefined) {
    deps.stderr("配置错误: 缺少监听实现\n");
    return 2;
  }

  let secrets: string[] = [];
  let model: ModelClient | undefined;
  let search: SearchProvider | undefined;
  if (!configured.ok) {
    deps.stderr(`${configured.message}\n`);
  } else {
    const { config } = configured;
    for (const note of defaultUrlNotes(deps.env)) {
      deps.stderr(`${note}\n`);
    }
    secrets = [config.LUMI_LLM_API_KEY, config.LUMI_SEARCH_API_KEY];
    try {
      model = deps.model ?? createModel(config, deps.fetchImpl);
      search =
        deps.searchProvider ??
        createKimiSearchProvider({
          baseUrl: config.LUMI_SEARCH_BASE_URL,
          apiKey: config.LUMI_SEARCH_API_KEY,
          fetchImpl: deps.fetchImpl,
        });
    } catch (error) {
      if (error instanceof ModelConfigError) {
        deps.stderr(`配置错误: ${redact(error.message, secrets)}\n`);
        return 2;
      }
      throw error;
    }
  }

  const store = deps.store ?? createFileStore("data");
  let rulesText: string | null;
  try {
    rulesText = readText(deps, "data/rules.json");
  } catch (error) {
    deps.stderr(`${redact(errorText(error), secrets)}\n`);
    return 1;
  }
  const parsedRules = parseRules(rulesText);
  if (parsedRules.invalidKeys.length > 0) {
    const names = parsedRules.invalidKeys.join("，");
    deps.stderr(`rules.json 里这些项不合法，已用默认值：${names}\n`);
  }
  let clockOffset: number;
  try {
    clockOffset = store.read("clock", clockFileSchema, { version: 1, offsetMs: 0 }).offsetMs;
  } catch (error) {
    deps.stderr(`${redact(errorText(error), secrets)}\n`);
    return 1;
  }
  const offset = createClockOffset(clockOffset);
  const clock = createAdjustableClock(deps.now, offset);
  const readTimerData = (): TimerData => {
    const own = <T extends { userId: string }>(items: readonly T[]): T[] => items.filter((item) => item.userId === user.userId);
    return {
      todos: own(store.read("todos", todosFileSchema, { version: 1, items: [] }).items),
      goals: own(store.read("goals", goalsFileSchema, { version: 1, items: [] }).items),
      watches: own(store.read("watches", watchesFileSchema, { version: 1, items: [] }).items),
      materials: own(store.read("materials", materialsFileSchema, { version: 1, items: [] }).items),
      settings: store.read("settings", settingsFileSchema, defaultSettings()),
    };
  };
  const recheck = deps.hosted?.recheck;
  const recheckNotes = createRecheckNotes(store);
  /** 追踪结束了，存下的网页原文也一起删掉 */
  const dropEndedNotes = (): void => {
    if (recheck === undefined) return;
    recheckNotes.keep(new Set(readTimerData().watches.filter((watch) => watch.status === "active").map((watch) => watch.id)));
  };
  const cursor = { ms: null as number | null };
  const csrfToken = deps.hosted?.csrfToken ?? randomBytes(16).toString("hex");

  const traces = new Map<string, string>();
  function persistTrace(path: string, content: string): void {
    if (deps.writeFile !== undefined) {
      deps.writeFile(path, content);
      return;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const chatModel = deps.modelForTask?.("complex_reasoning") ?? model;
  const researchModel = deps.modelForTask?.("research") ?? model;
  const writingModel = deps.modelForTask?.("final_writing") ?? model;
  const recheckModel = deps.modelForTask?.("structured_parse") ?? writingModel;
  const chatSearch = search;
  const quota = deps.hosted?.quota;
  const caps = deps.hosted?.outputTokens;
  const capsFor = (kind: "check" | "material") => (caps === undefined ? {} : { researchOutputTokens: caps.research, maxOutputTokens: caps[kind] });

  const turns = deps.hosted?.turns;
  /** 排到了才开始。这件事从来没做成过，就是用户刚点的第一次 */
  function inTurn<T>(jobId: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    const targetId = store.read("jobs", jobsFileSchema, { version: 1, items: [] }).items.find((job) => job.id === jobId)?.targetId ?? null;
    if (turns === undefined || targetId === null) return run();
    const again = store.read("runs", runsFileSchema, { version: 1, items: [] }).items.some((item) => item.watchId === targetId)
      || store.read("materials", materialsFileSchema, { version: 1, items: [] }).items.some((item) => item.todoId === targetId || item.goalId === targetId);
    return turns.work({ targetId, first: !again, signal }, run);
  }

  function appendTrace(jobId: string, line: string): void {
    if (!JOB_TRACE.test(jobId)) return;
    const path = `data/traces/${jobId}.jsonl`;
    const next = (traces.get(path) ?? "") + redactSecrets(line, secrets);
    traces.set(path, next);
    persistTrace(path, next);
  }

  function traceFor(jobId: string) {
    return createJsonlTraceSink((line) => {
      appendTrace(jobId, line);
    });
  }

  const injectedList = configured.ok ? readInjectedRunList(deps) : undefined;
  const runList =
    !configured.ok || researchModel === undefined || writingModel === undefined || chatSearch === undefined
      ? undefined
      : async (input: ListJobInput): Promise<ListRun> => {
          const execute =
            injectedList ??
            ((item: ListJobInput) => inTurn(item.jobId, deps.signal, () => withQuota(quota, { model: researchModel, writerModel: writingModel, search: chatSearch }, (clients) =>
              runListJob(item, {
                ...clients,
                evidenceStore: deps.evidenceStore,
                fetchImpl: deps.fetchImpl,
                resolveHost: deps.resolveHost,
                rules: parsedRules.rules,
                trace: traceFor(item.jobId),
                signal: deps.signal,
                now: () => clock.now(),
                secrets,
                contextCompaction: deps.researchContextCompaction,
                limits: deps.researchLimits,
                quota,
                ...capsFor("material"),
                onResearchContextStats: deps.onResearchContextStats,
                lean: deps.leanResearch,
                onResearchDone: deps.onResearchDone,
              }))));
          const result = await execute(input);
          if (!traces.has(`data/traces/${input.jobId}.jsonl`)) {
            emitTrace(traceFor(input.jobId), () => clock.now(), {
              type: "result",
              task: "list",
              ok: result.ok,
              reason: result.ok ? null : "list_failed",
              detail: result.ok ? null : result.error,
              durationMs: 0,
              usage: { inputTokens: result.tokens, outputTokens: 0 },
              pagesRead: 0,
            });
          }
          return result;
        };

  const injectedBrief = configured.ok ? readInjectedRunBrief(deps) : undefined;
  const runBrief =
    !configured.ok || researchModel === undefined || writingModel === undefined || chatSearch === undefined
      ? undefined
      : async (input: BriefJobInput): Promise<BriefRun> => {
          const execute =
            injectedBrief ??
            ((item: BriefJobInput) => inTurn(item.jobId, deps.signal, () => withQuota(quota, { model: researchModel, writerModel: writingModel, search: chatSearch }, (clients) =>
              runBriefJob(item, {
                ...clients,
                evidenceStore: deps.evidenceStore,
                fetchImpl: deps.fetchImpl,
                resolveHost: deps.resolveHost,
                rules: parsedRules.rules,
                trace: traceFor(item.jobId),
                signal: deps.signal,
                now: () => clock.now(),
                secrets,
                contextCompaction: deps.researchContextCompaction,
                limits: deps.researchLimits,
                quota,
                ...capsFor("material"),
                onResearchContextStats: deps.onResearchContextStats,
                lean: deps.leanResearch,
                onResearchDone: deps.onResearchDone,
              }))));
          const result = await execute(input);
          if (!traces.has(`data/traces/${input.jobId}.jsonl`)) {
            emitTrace(traceFor(input.jobId), () => clock.now(), {
              type: "result",
              task: "brief",
              ok: result.ok,
              reason: result.ok ? null : "brief_failed",
              detail: result.ok ? null : result.error,
              durationMs: 0,
              usage: { inputTokens: result.tokens, outputTokens: 0 },
              pagesRead: 0,
            });
          }
          return result;
        };

  const signalOf = (hooks?: CheckProgressHooks): AbortSignal => (hooks?.signal === undefined ? deps.signal : AbortSignal.any([deps.signal, hooks.signal]));
  const injectedCheck = configured.ok ? readInjectedRunCheck(deps) : undefined;
  const runCheck =
    !configured.ok || researchModel === undefined || writingModel === undefined || chatSearch === undefined
      ? undefined
      : async (input: CheckJobInput, hooks?: CheckProgressHooks): Promise<CheckRun> => {
          const result = await forwardRunCheck(
            injectedCheck,
            (item, next) => inTurn(item.jobId, signalOf(next), () => withQuota(quota, { model: researchModel, writerModel: writingModel, recheckModel, search: chatSearch }, (clients) => {
              const checkDeps = {
                ...clients,
                evidenceStore: deps.evidenceStore,
                fetchImpl: deps.fetchImpl,
                resolveHost: deps.resolveHost,
                rules: parsedRules.rules,
                trace: traceFor(item.jobId),
                signal: signalOf(next),
                now: () => clock.now(),
                secrets,
                onProgress: next?.onProgress,
                contextCompaction: deps.researchContextCompaction,
                limits: deps.researchLimits,
                quota,
                ...capsFor("check"),
                onResearchContextStats: deps.onResearchContextStats,
                lean: deps.leanResearch,
                onResearchDone: deps.onResearchDone,
              };
              // 盯数字的每次都重新搜当天的，不走「网页没变就不问」
              if (item.number !== undefined) {
                return runNumberCheck({ ...item, number: item.number }, checkDeps).then((run) => {
                  recheck?.onResult?.({ path: "full", ok: run.ok, unpaid: false });
                  return run;
                });
              }
              return recheck === undefined ? runCheckJob(item, checkDeps) : runRecheck(item, checkDeps, recheckNotes, recheck);
            })),
            input,
            hooks,
          );
          if (!traces.has(`data/traces/${input.jobId}.jsonl`)) {
            emitTrace(traceFor(input.jobId), () => clock.now(), {
              type: "result",
              task: "check",
              ok: result.ok,
              reason: result.ok ? null : "check_failed",
              detail: result.ok ? null : result.error,
              durationMs: 0,
              usage: { inputTokens: result.tokens, outputTokens: 0 },
              pagesRead: 0,
            });
          }
          return result;
        };

  const runBriefingJob = async (): Promise<BriefingJobResult> => {
    if (deps.runBriefing !== undefined) return deps.runBriefing();
    if (writingModel === undefined || chatSearch === undefined) return { reportId: null, error: "未配置晨会任务" };
    const now = clock.now();
    try {
      await runDaily({
        deps: { ...deps, now: () => clock.now() },
        model: writingModel,
        search: chatSearch,
        limits: limits.limits,
        secrets,
        userId: user.userId,
      });
    } catch (error) {
      return { reportId: null, error: clip(redact(errorText(error), secrets), ERROR_CHARS) };
    }
    const reportId = `${localDate(now)}-ai`;
    if (!REPORT_ID.test(reportId)) return { reportId: null, error: "晨会日期不合法" };
    const text = readText(deps, `reports/${reportId}.json`);
    if (text === null) return { reportId: null, error: "没有读到晨会报告" };
    try {
      const parsed = reportSchema.safeParse(JSON.parse(text));
      if (!parsed.success) return { reportId: null, error: "晨会报告未通过校验" };
    } catch (error) {
      return { reportId: null, error: clip(redact(errorText(error), secrets), ERROR_CHARS) };
    }
    return { reportId };
  };

  const undo = deps.undo ?? createUndoRegistry();
  const readReport = (reportId: string): Report | null => {
    if (!REPORT_ID.test(reportId)) return null;
    const text = readText(deps, `reports/${reportId}.json`);
    if (text === null) return null;
    try {
      const parsed = reportSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };
  const worker = createWorker({
    store,
    clock,
    userId: user.userId,
    evidenceUserId: deps.evidenceUserId,
    random: Math.random,
    rules: parsedRules.rules,
    redactSecrets: secrets,
    stderr: (text) => {
      deps.stderr(text);
    },
    runBriefingJob,
    runChat:
      chatModel === undefined
        ? undefined
        : (input) => {
            const key = input.auditTaskId ?? input.jobId;
            deps.hosted?.onChat(key, "started");
            const answer = () => runChat(input, {
              model: chatModel,
              rules: parsedRules.rules,
              trace: traceFor(input.jobId),
              now: () => clock.now(),
              quota: deps.hosted?.quota,
              ...(caps === undefined ? {} : { maxOutputTokens: caps.chat }),
            });
            const ask = async (): Promise<Awaited<ReturnType<typeof answer>> | { ok: false; error: string; tokens: number; unsaved: true }> =>
              (await deps.hosted?.saveFirst?.()) === false
                ? { ok: false, error: "别处同时也在说，没有问", tokens: 0, unsaved: true }
                : turns === undefined ? answer() : turns.chat(answer);
            return ask().finally(() => deps.hosted?.onChat(key, "finished"));
          },
    runCheck,
    runBrief,
    runList,
    readReport,
    undo,
    clockDrive: {
      realNow: deps.now,
      offset,
      rules: parsedRules.rules,
      sources: TIMER_SOURCES,
      readData: readTimerData,
      setLastScanMs(ms) {
        cursor.ms = ms;
      },
    },
  });
  const askedKeys = new Set<string>();
  /** 真实版:人不在时到点的提醒、该问的事,打开时补上,之后每次扫描再看一遍。同一件只排一次 */
  const askOwed = (): void => {
    if (deps.hosted === undefined) return;
    const suggestions = store.read("suggestions", suggestionsFileSchema, { version: 1, items: [] }).items;
    for (const { key, point } of owedNow({ ...readTimerData(), suggestions }, user.userId, clock.now(), parsedRules.rules)) {
      if (askedKeys.has(key)) continue;
      askedKeys.add(key);
      worker.enqueueTimer(point);
    }
  };
  const scanner = createScanner({
    // 真实版的早报由服务统一生成；过期、好久没动走 askOwed，不等 09:00；追踪和备资料走 catchUp，两个实例不会重复做
    sources: [...TIMER_SOURCES, briefingSource].filter((source) =>
      deps.hosted === undefined || (source !== briefingSource && source !== overdueSource && source !== trimSource && (deps.hosted.onStart === undefined || (source !== watchSource && source !== briefSource)))),
    readData: readTimerData,
    rules: parsedRules.rules,
    nowMs: () => clock.now().getTime(),
    enqueue: (point) => {
      worker.enqueueTimer(point);
    },
    kick: () => {
      askOwed();
      worker.kick();
      dropEndedNotes();
    },
    cursor,
  });
  const handler = createHandler({
    store,
    clock,
    userId: user.userId,
    port,
    csrfToken,
    hosted: deps.hosted !== undefined,
    guideStart: deps.hosted !== undefined,
    newsForYou: deps.hosted !== undefined,
    newsWriting: deps.hosted?.newsWriting,
    newsHiddenFrom: deps.hosted?.newsHiddenFrom,
    newsOff: deps.hosted?.newsOff,
    modelNames: deps.hosted?.modelNames,
    tooManyFailures: deps.hosted?.tooManyFailures,
    feedback: deps.hosted?.feedback,
    turns,
    rules: parsedRules.rules,
    worker,
    undoState: {
      isActive(undoId, now) {
        return undo.isActive(undoId, now.getTime());
      },
    },
    briefingJobState: () => worker.briefingJobState(),
    readReport,
    readAsset: deps.readAsset,
  });

  let server: { close(): Promise<void> };
  try {
    server = await deps.listen({ host: "127.0.0.1", port, handler });
  } catch (error) {
    deps.stderr(`${redact(errorText(error), secrets)}\n`);
    return 1;
  }
  deps.stdout(`Lumi 已启动:http://127.0.0.1:${port}(按 Ctrl+C 停止)\n`);
  dropEndedNotes();
  worker.start();
  askOwed();
  worker.kick();
  deps.hosted?.onStart?.((lifted = []) => {
    const points = owedToday(readCatchUpData(store, user.userId), clock.now(), parsedRules.rules);
    // 追踪欠不欠，上面已经算过；资料和清单当天停过就不再算欠，在这里接着做
    for (const targetId of lifted) {
      if (targetId.startsWith("w_") || points.some((point) => point.targetId === targetId)) continue;
      points.push({ kind: targetId.startsWith("g_") ? "list" : "brief", targetId, scheduledFor: clock.now().toISOString() });
    }
    for (const point of points) worker.enqueueTimer(point);
    worker.kick();
    return points.length;
  }, () => worker.leave());
  scanner.start();
  try {
    await waitForAbort(deps.signal);
  } finally {
    scanner.stop();
    worker.stop();
    // 收起会话时还没等到的，当场说清楚；别的实例打开时就不用再等
    if (deps.hosted !== undefined) worker.settleInterrupted();
    dropEndedNotes();
    await server.close();
  }
  return 0;
}
