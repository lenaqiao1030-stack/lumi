import { createTimeLimit, timedBy } from "../../agent/time-limit.js";
import type { Message, ModelClient, ModelResponse } from "../../agent/index.js";
import type { Rules } from "../../pa/rules.js";
import { z, type ZodError, type ZodType } from "zod";
import type { BuiltContext } from "./context.js";
import { clipChars, emitTrace, emptyUsage, type TraceSink, type Usage } from "./trace.js";

export type FailReason = "timeout" | "model_error" | "invalid_output" | "source_mismatch" | "aborted";

export type CallResult<T> =
  | { ok: true; value: T; usage: Usage; attempts: number; rawText: string }
  | { ok: false; reason: FailReason; detail: string; usage: Usage; attempts: number };

export interface CallDeps {
  model: ModelClient;
  rules: Rules;
  trace: TraceSink;
  signal?: AbortSignal;
  now: () => Date;
  auditTaskId?: string;
  /** 这次最多输出多少 token（思考算在内）；不传就用客户端自己的上限 */
  maxOutputTokens?: number;
}

const OUTPUT_LIMIT = 4000;
const FAILURE_OUTPUT_LIMIT = 500;
const ISSUE_LIMIT = 20;
const ISSUE_CHARS = 200;
const FORMAT_PREFIX =
  "输出格式:只输出一个 JSON 对象，不要输出 JSON 以外的文字。这个对象必须符合下面的 JSON Schema,字段名必须完全一致:\n";
/** 写到上限被截断：原样再问还是会写满，所以换个要求；写了一半的不带回去，省下那部分输入 */
const WRITE_SHORTER = "刚才写得太长，写到上限被截断了。这次写短一点：只留最要紧的几点，每段都压短，整份重写，只输出 JSON。";
const SCHEMA_REMINDER = "字段名和类型以系统提示里的 JSON Schema 为准。";

/** 同一种输出每次都一样，只生成一次 */
const knownInstructions = new WeakMap<ZodType, string>();

export function formatInstruction(schema: ZodType): string | null {
  const known = knownInstructions.get(schema);
  if (known !== undefined) return known;
  try {
    const text = `${FORMAT_PREFIX}${JSON.stringify(z.toJSONSchema(schema, { io: "output" }))}`;
    knownInstructions.set(schema, text);
    return text;
  } catch {
    return null;
  }
}

function systemWithFormat(system: string, instruction: string | null): string {
  if (instruction === null) return system;
  return `${system}\n\n${instruction}`;
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "模型请求失败";
}

function snapshot(usage: Usage): Usage {
  return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
}

function parseJson(text: string): unknown | undefined {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function extractJson(text: string): unknown | undefined {
  const whole = parseJson(text.trim());
  if (whole !== undefined) return whole;
  const fence = /```json\s*([\s\S]*?)```/.exec(text);
  const inner = fence?.[1];
  if (inner !== undefined) {
    const parsed = parseJson(inner.trim());
    if (parsed !== undefined) return parsed;
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) return parseJson(text.slice(start, end + 1));
  return undefined;
}

function zodLines(error: ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.map((part) => String(part)).join(".");
    const where = path.length > 0 ? path : "$";
    return `${where}: ${issue.message}`;
  });
}

function boundIssues(lines: readonly string[]): string[] {
  return lines.slice(0, ISSUE_LIMIT).map((line) => clipChars(line, ISSUE_CHARS));
}

function repairMessage(issues: readonly string[], instruction: string | null): string {
  const message = `上一次输出有以下问题,请整份重写,只输出 JSON:\n${issues.join("\n")}`;
  if (instruction === null) return message;
  return `${message}\n${SCHEMA_REMINDER}`;
}

function swallow(work: Promise<unknown>): void {
  work.catch(() => undefined);
}

async function take<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  swallow(work);
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
  }
  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function clockMs(now: () => Date): number {
  try {
    return now().getTime();
  } catch {
    return 0;
  }
}

async function runCall<T>(
  role: "assistant" | "writer",
  task: string,
  ctx: BuiltContext,
  schema: ZodType<T>,
  deps: CallDeps,
  timeoutSec: number,
  checkTokens: boolean,
  salvage?: (text: string) => T,
): Promise<CallResult<T>> {
  const usage = emptyUsage();
  let attempts = 0;
  let timedOut = false;
  const limit = createTimeLimit(timeoutSec * 1000, (abort) => {
    timedOut = true;
    abort(new DOMException("已超时", "TimeoutError"));
  });
  const signals: AbortSignal[] = [limit.signal];
  if (deps.signal !== undefined) signals.push(deps.signal);
  const signal = AbortSignal.any(signals);
  const messages: Message[] = [{ role: "user", content: ctx.user }];
  const instruction = formatInstruction(schema);
  const system = systemWithFormat(ctx.system, instruction);
  const auditTaskId = deps.auditTaskId ?? crypto.randomUUID();

  let attemptStarted = clockMs(deps.now);
  const fail = (reason: FailReason, detail: string): CallResult<T> => {
    if (reason === "timeout" || reason === "model_error") {
      emitTrace(deps.trace, deps.now, {
        type: "model_call",
        role,
        task,
        attempt: attempts,
        durationMs: Math.max(0, clockMs(deps.now) - attemptStarted),
        usage: emptyUsage(),
        ok: false,
        output: clipChars(reason === "timeout" ? "已超时" : detail, FAILURE_OUTPUT_LIMIT),
      });
    }
    return {
      ok: false,
      reason,
      detail,
      usage: snapshot(usage),
      attempts,
    };
  };

  try {
    emitTrace(deps.trace, deps.now, {
      type: "context",
      role,
      task,
      blocks: ctx.blocks,
    });

    const retries = deps.rules.model.repairRetries;
    while (attempts <= retries) {
      if (deps.signal?.aborted) return fail("aborted", "已中止");
      if (timedOut) return fail("timeout", "已超时");
      attempts += 1;
      attemptStarted = clockMs(deps.now);
      let response: ModelResponse;
      try {
        response = await take(
          timedBy(limit, () => deps.model.complete({
            system,
            messages,
            tools: [],
            signal,
            auditTaskId,
            ...(deps.maxOutputTokens === undefined ? {} : { maxOutputTokens: deps.maxOutputTokens }),
          })),
          signal,
        );
      } catch (error) {
        if (deps.signal?.aborted) return fail("aborted", "已中止");
        if (timedOut || limit.signal.aborted) return fail("timeout", "已超时");
        return fail("model_error", describeError(error));
      }
      if (deps.signal?.aborted) return fail("aborted", "已中止");
      if (timedOut) return fail("timeout", "已超时");

      usage.inputTokens += response.usage.inputTokens;
      usage.outputTokens += response.usage.outputTokens;
      emitTrace(deps.trace, deps.now, {
        type: "model_call",
        role,
        task,
        attempt: attempts,
        durationMs: Math.max(0, clockMs(deps.now) - attemptStarted),
        usage: snapshot(response.usage),
        ok: true,
        output: clipChars(response.text, OUTPUT_LIMIT),
      });

      const extracted = extractJson(response.text);
      let issues: string[];
      let value: T | undefined;
      let parsedOk = false;
      if (extracted === undefined) {
        issues = ["$: 不是合法 JSON"];
      } else {
        const parsed = schema.safeParse(extracted);
        if (parsed.success) {
          parsedOk = true;
          value = parsed.data;
          issues = [];
        } else {
          issues = zodLines(parsed.error);
        }
      }
      const bounded = boundIssues(issues);
      emitTrace(deps.trace, deps.now, {
        type: "validation",
        task,
        attempt: attempts,
        ok: parsedOk,
        issues: bounded,
      });
      if (parsedOk && value !== undefined) {
        return {
          ok: true,
          value,
          usage: snapshot(usage),
          attempts,
          rawText: response.text,
        };
      }
      const cut = response.truncated === true;
      if (cut && salvage !== undefined) {
        return { ok: true, value: salvage(response.text), usage: snapshot(usage), attempts, rawText: response.text };
      }
      if (attempts > retries) return fail("invalid_output", bounded.join("\n"));
      if (checkTokens && usage.inputTokens + usage.outputTokens >= deps.rules.writer.maxTokens) {
        return fail("invalid_output", "token 已用完");
      }
      if (cut) {
        messages.push({ role: "user", content: WRITE_SHORTER });
        continue;
      }
      messages.push({ role: "assistant", content: response.text, toolCalls: [] });
      messages.push({ role: "user", content: repairMessage(bounded, instruction) });
    }
    return fail("invalid_output", "输出不合格");
  } catch (error) {
    if (deps.signal?.aborted) return fail("aborted", "已中止");
    if (timedOut) return fail("timeout", "已超时");
    return fail("model_error", describeError(error));
  } finally {
    limit.clear();
  }
}

export function runAssistant<T>(
  ctx: BuiltContext,
  schema: ZodType<T>,
  deps: CallDeps,
  /** 写到上限被截断时，用已经写出来的部分；不再重问 */
  salvage?: (text: string) => T,
): Promise<CallResult<T>> {
  return runCall("assistant", "assistant", ctx, schema, deps, deps.rules.assistant.timeoutSec, false, salvage);
}

export function runWriter<T>(
  task: string,
  ctx: BuiltContext,
  schema: ZodType<T>,
  deps: CallDeps,
): Promise<CallResult<T>> {
  return runCall("writer", task, ctx, schema, deps, deps.rules.writer.timeoutSec, true);
}
