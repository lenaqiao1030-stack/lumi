import { randomUUID } from "node:crypto";
import { summarizeToolInput, type AgentEvent } from "./events.js";
import { describeError, runPostToolUse, runPreToolUse } from "./hooks.js";
import { resolveRunLimits, type Limits, type LimitsInput } from "./limits.js";
import type { EventSink } from "./sinks.js";
import { createTimeLimit, timedBy, type TimeLimit } from "./time-limit.js";
import type {
  Hooks,
  Message,
  ModelClient,
  ModelResponse,
  RunResult,
  RunStatus,
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolOutput,
  Trust,
} from "./types.js";

type ToolMessage = Extract<Message, { role: "tool" }>;

type ParsedInput = { ok: true; data: unknown } | { ok: false; message: string };

type StopReason = "timeout" | "aborted";

interface Clock {
  now(): Date;
}

interface RunState {
  runId: string;
  signal: AbortSignal;
  limits: Limits;
  maxTurns: number;
  clock: Clock;
  startedAt: number;
  limit: TimeLimit;
  stop: { reason?: StopReason };
  abort(reason: StopReason, cause: unknown): void;
}

interface RunOptions {
  model: ModelClient;
  system: string;
  tools: ToolDefinition[];
  hooks?: Hooks;
  input: string;
  maxTurns: number;
  limits?: LimitsInput;
  signal?: AbortSignal;
  sink?: EventSink;
  clock?: Clock;
  newRunId?: () => string;
  wrapUp?: { instruction: string };
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Emitted = DistributiveOmit<AgentEvent, "runId" | "seq" | "ts">;

interface EventRecorder {
  emit(event: Emitted): void;
}

function validationMessage(error: { issues: ReadonlyArray<{ message: string }> }): string {
  const messages = error.issues
    .map((issue) => issue.message)
    .filter((message) => message.length > 0);
  if (messages.length > 0) {
    return messages.join("\n");
  }
  return "input failed schema validation";
}

function parseInput(tool: ToolDefinition, input: unknown): ParsedInput {
  try {
    const parsed = tool.inputSchema.safeParse(input);
    if (parsed.success) {
      return { ok: true, data: parsed.data };
    }
    return { ok: false, message: validationMessage(parsed.error) };
  } catch (error) {
    return { ok: false, message: describeError(error) };
  }
}

function errorToolMessage(call: ToolCall, content: string): ToolMessage {
  return {
    role: "tool",
    callId: call.id,
    name: call.name,
    content,
    trust: "untrusted",
    isError: true,
  };
}

function trustOf(output: ToolOutput): Trust {
  if (output.trust === "trusted" || output.trust === "untrusted") {
    return output.trust;
  }
  return "untrusted";
}

function toToolMessage(call: ToolCall, output: ToolOutput): ToolMessage {
  return {
    role: "tool",
    callId: call.id,
    name: call.name,
    content: output.content,
    trust: trustOf(output),
    isError: output.isError === true,
  };
}

function indexTools(tools: readonly ToolDefinition[]): Map<string, ToolDefinition> {
  const registry = new Map<string, ToolDefinition>();
  for (const tool of tools) {
    if (!registry.has(tool.name)) {
      registry.set(tool.name, tool);
    }
  }
  return registry;
}

function linkAbort(parent: AbortSignal, child: AbortController): () => void {
  if (parent.aborted) {
    child.abort(parent.reason);
    return () => undefined;
  }
  const onAbort = (): void => {
    child.abort(parent.reason);
  };
  parent.addEventListener("abort", onAbort);
  return () => {
    parent.removeEventListener("abort", onAbort);
  };
}

function linkExternal(signal: AbortSignal | undefined, onAbort: (cause: unknown) => void): () => void {
  if (signal === undefined) {
    return () => undefined;
  }
  const notify = (): void => {
    onAbort(signal.reason);
  };
  if (signal.aborted) {
    notify();
    return () => undefined;
  }
  signal.addEventListener("abort", notify);
  return () => {
    signal.removeEventListener("abort", notify);
  };
}

// work 稍后拒绝时不能变成未处理拒绝;调用方仍通过返回的 Promise 拿到同一次失败。
function withSignal<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  void work.catch(() => undefined);
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error("aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(signal.reason ?? new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function errorOutput(error: unknown): ToolOutput {
  return {
    content: describeError(error),
    trust: "untrusted",
    isError: true,
  };
}

function byteLength(content: string): number {
  return Buffer.byteLength(content, "utf8");
}

function createRecorder(runId: string, clock: Clock, sink: EventSink | undefined): EventRecorder {
  let seq = 0;
  return {
    emit(event) {
      if (sink === undefined) {
        return;
      }
      seq += 1;
      sink.emit({ runId, seq, ts: clock.now().toISOString(), ...event } as AgentEvent);
    },
  };
}

function emitToolFinished(
  recorder: EventRecorder,
  call: ToolCall,
  content: string,
  trust: Trust,
  ok: boolean,
  startedAt: number,
  clock: Clock,
): void {
  recorder.emit({
    type: "tool_call_finished",
    callId: call.id,
    name: call.name,
    ok,
    durationMs: clock.now().getTime() - startedAt,
    trust,
    outputBytes: byteLength(content),
  });
}

async function executeWithTimeout(
  tool: ToolDefinition,
  input: unknown,
  ctx: ToolContext,
  controller: AbortController,
): Promise<ToolOutput> {
  if (ctx.signal.aborted) {
    return errorOutput(ctx.signal.reason ?? new Error("aborted"));
  }
  const limit = createTimeLimit(tool.timeoutMs, () => {
    controller.abort(new Error(`tool "${tool.name}" exceeded timeoutMs ${tool.timeoutMs}`));
  });
  try {
    return await withSignal(ctx.signal, timedBy(limit, () => tool.execute(input, ctx)));
  } catch (error) {
    return errorOutput(error);
  } finally {
    limit.clear();
  }
}

async function performCall(
  call: ToolCall,
  registry: ReadonlyMap<string, ToolDefinition>,
  hooks: Hooks | undefined,
  run: { runId: string; signal: AbortSignal },
  messages: Message[],
  recorder: EventRecorder,
  clock: Clock,
): Promise<void> {
  const startedAt = clock.now().getTime();
  const tool = registry.get(call.name);
  if (tool === undefined) {
    messages.push(errorToolMessage(call, `Unknown tool: ${call.name}`));
    // 未知工具没有 sideEffect,不发 started / finished,只记 denied。
    recorder.emit({
      type: "tool_call_denied",
      callId: call.id,
      name: call.name,
      reason: "unknown_tool",
    });
    return;
  }

  let opened = false;
  let terminal = false;
  const finish = (content: string, trust: Trust, ok: boolean): void => {
    if (terminal) {
      return;
    }
    terminal = true;
    emitToolFinished(recorder, call, content, trust, ok, startedAt, clock);
  };
  const deny = (reason: string): void => {
    if (terminal) {
      return;
    }
    terminal = true;
    recorder.emit({
      type: "tool_call_denied",
      callId: call.id,
      name: call.name,
      reason,
    });
  };

  try {
    opened = true;
    recorder.emit({
      type: "tool_call_started",
      callId: call.id,
      name: call.name,
      sideEffect: tool.sideEffect,
      inputSummary: summarizeToolInput(call.input),
    });

    const parsed = parseInput(tool, call.input);
    if (!parsed.ok) {
      messages.push(errorToolMessage(call, parsed.message));
      finish(parsed.message, "untrusted", false);
      return;
    }

    const controller = new AbortController();
    const unlink = linkAbort(run.signal, controller);
    const ctx: ToolContext = { runId: run.runId, signal: controller.signal };
    try {
      const decision = await runPreToolUse(hooks, call, tool, ctx);
      if (decision.decision === "deny") {
        messages.push(errorToolMessage(call, decision.reason));
        deny(decision.reason);
        return;
      }

      let input = parsed.data;
      if (decision.input !== undefined) {
        const rewritten = parseInput(tool, decision.input);
        if (!rewritten.ok) {
          messages.push(errorToolMessage(call, rewritten.message));
          finish(rewritten.message, "untrusted", false);
          return;
        }
        input = rewritten.data;
      }

      const output = await executeWithTimeout(tool, input, ctx, controller);
      await runPostToolUse(hooks, call, output, ctx);
      const message = toToolMessage(call, output);
      messages.push(message);
      finish(message.content, message.trust, !message.isError);
    } finally {
      unlink();
    }
  } catch (error) {
    if (opened && !terminal) {
      try {
        finish(describeError(error), "untrusted", false);
      } catch {
        // 收尾事件本身失败时保留原始异常,交给运行级降级。
      }
    }
    throw error;
  }
}

function assistantMessage(response: ModelResponse): Extract<Message, { role: "assistant" }> {
  const message: Extract<Message, { role: "assistant" }> = {
    role: "assistant",
    content: response.text,
    toolCalls: response.toolCalls.map((call) => ({
      id: call.id,
      name: call.name,
      input: call.input,
    })),
  };
  // 只有非空思考内容进入消息。事件不读取 reasoning,因此不会出现在事件、摘要或日志里。
  if (typeof response.reasoning === "string" && response.reasoning.length > 0) {
    message.reasoning = response.reasoning;
  }
  return message;
}

function endRun(
  status: RunStatus,
  messages: Message[],
  turns: number,
  extra?: { finalText?: string; error?: string; wrappedUp?: true },
): RunResult {
  const result: RunResult = { status, messages, turns };
  if (extra?.finalText !== undefined) {
    result.finalText = extra.finalText;
  }
  if (extra?.error !== undefined) {
    result.error = extra.error;
  }
  if (extra?.wrappedUp === true) {
    result.wrappedUp = true;
  }
  return result;
}

const UNEXECUTED_TOOL_CONTENT = "未执行:已达到工具调用上限";

type LimitReason = "max_turns" | "max_tool_calls";

function unexecutedCalls(messages: readonly Message[]): ToolCall[] {
  let assistant: Extract<Message, { role: "assistant" }> | undefined;
  const answered = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant") {
      assistant = message;
    } else if (message.role === "tool") {
      answered.add(message.callId);
    }
  }
  if (assistant === undefined) {
    return [];
  }
  return assistant.toolCalls.filter((call) => !answered.has(call.id));
}

/** 用了多久，不算排队的时间 */
function outOfTime(state: RunState): boolean {
  return state.clock.now().getTime() - state.startedAt - state.limit.heldMs() >= state.limits.maxDurationMs;
}

function haltReason(state: RunState): StopReason | undefined {
  if (state.stop.reason !== undefined) {
    return state.stop.reason;
  }
  if (state.signal.aborted) {
    state.stop.reason = "aborted";
    return "aborted";
  }
  if (outOfTime(state)) {
    state.abort("timeout", new Error("run exceeded maxDurationMs"));
    return "timeout";
  }
  return undefined;
}

export function runAgent(opts: RunOptions): Promise<RunResult> {
  const resolved = resolveRunLimits(opts.maxTurns, opts.limits);
  const messages: Message[] = [{ role: "user", content: opts.input }];
  const registry = indexTools(opts.tools);
  const clock = opts.clock ?? { now: () => new Date() };
  const runController = new AbortController();
  const stop: { reason?: StopReason } = {};
  // 不 unref:只挂在 AbortSignal 上、没有其他句柄时,unref 会让进程在超时触发前退出。
  const limit = createTimeLimit(resolved.limits.maxDurationMs, () => {
    state.abort("timeout", new Error("run exceeded maxDurationMs"));
  });
  const state: RunState = {
    limit,
    runId: opts.newRunId?.() ?? randomUUID(),
    signal: runController.signal,
    limits: resolved.limits,
    maxTurns: resolved.maxTurns,
    clock,
    startedAt: clock.now().getTime(),
    stop,
    abort(reason, cause) {
      if (stop.reason !== undefined) {
        return;
      }
      stop.reason = reason;
      runController.abort(cause);
    },
  };
  const recorder = createRecorder(state.runId, clock, opts.sink);
  const unlinkExternal = linkExternal(opts.signal, (cause) => {
    state.abort("aborted", cause);
  });

  return timedBy(limit, () => runLoop(opts, messages, registry, state, recorder)).finally(() => {
    limit.clear();
    unlinkExternal();
  });
}

async function runLoop(
  opts: RunOptions,
  messages: Message[],
  registry: ReadonlyMap<string, ToolDefinition>,
  state: RunState,
  recorder: EventRecorder,
): Promise<RunResult> {
  let turns = 0;
  let toolCalls = 0;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const run = { runId: state.runId, signal: state.signal };
  let closed = false;

  const close = (result: RunResult): RunResult => {
    if (closed) {
      return result;
    }
    closed = true;
    recorder.emit({
      type: "run_finished",
      status: result.status,
      turns: result.turns,
      toolCalls,
      usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
      durationMs: state.clock.now().getTime() - state.startedAt,
    });
    return result;
  };

  // 收尾不放宽预算:已经取消、超时,或累计 token 超过上限时,保持原来的结束状态,也不改消息。
  const wrapUpBlocked = (): boolean => {
    if (state.stop.reason !== undefined || state.signal.aborted) {
      return true;
    }
    if (outOfTime(state)) {
      return true;
    }
    return usage.inputTokens + usage.outputTokens > state.limits.maxTotalTokens;
  };

  const stopAtLimit = async (reason: LimitReason): Promise<RunResult> => {
    const instruction = opts.wrapUp?.instruction;
    if (instruction === undefined || wrapUpBlocked()) {
      return close(endRun(reason, messages, turns));
    }

    for (const call of unexecutedCalls(messages)) {
      messages.push({
        role: "tool",
        callId: call.id,
        name: call.name,
        content: UNEXECUTED_TOOL_CONTENT,
        trust: "trusted",
        isError: true,
      });
    }
    messages.push({ role: "user", content: instruction });
    recorder.emit({ type: "wrap_up_started", reason });

    let response: ModelResponse;
    try {
      const pending = opts.model.complete({
        system: opts.system,
        messages,
        tools: [],
        signal: state.signal,
        auditTaskId: state.runId,
      });
      response = await withSignal(state.signal, pending);
    } catch {
      return close(endRun(reason, messages, turns));
    }

    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    messages.push(assistantMessage(response));
    recorder.emit({
      type: "assistant_message",
      textLength: response.text.length,
      toolCallCount: response.toolCalls.length,
      usage: {
        inputTokens: response.usage.inputTokens,
        outputTokens: response.usage.outputTokens,
      },
    });
    if (response.text.length > 0) {
      return close(
        endRun(reason, messages, turns, { finalText: response.text, wrappedUp: true }),
      );
    }
    return close(endRun(reason, messages, turns));
  };

  try {
    recorder.emit({
      type: "run_started",
      limits: { ...state.limits, maxTurns: state.maxTurns },
    });
    while (turns < state.maxTurns) {
      const halted = haltReason(state);
      if (halted !== undefined) {
        return close(endRun(halted, messages, turns));
      }
      // 单次模型调用自身可能超出预算,这是已知限制。只在下一次调用前检查,且按「超过」处理:累计大于上限才停。
      if (usage.inputTokens + usage.outputTokens > state.limits.maxTotalTokens) {
        return close(endRun("budget_exhausted", messages, turns));
      }

      turns += 1;
      recorder.emit({ type: "turn_started", turn: turns });
      let response: ModelResponse;
      try {
        const pending = opts.model.complete({
          system: opts.system,
          messages,
          tools: opts.tools,
          signal: state.signal,
          auditTaskId: state.runId,
        });
        response = await withSignal(state.signal, pending);
      } catch (error) {
        const haltedAfter = haltReason(state);
        if (haltedAfter !== undefined) {
          return close(endRun(haltedAfter, messages, turns));
        }
        return close(endRun("error", messages, turns, { error: describeError(error) }));
      }

      usage.inputTokens += response.usage.inputTokens;
      usage.outputTokens += response.usage.outputTokens;
      messages.push(assistantMessage(response));
      recorder.emit({
        type: "assistant_message",
        textLength: response.text.length,
        toolCallCount: response.toolCalls.length,
        usage: {
          inputTokens: response.usage.inputTokens,
          outputTokens: response.usage.outputTokens,
        },
      });
      if (response.toolCalls.length === 0) {
        return close(endRun("completed", messages, turns, { finalText: response.text }));
      }

      for (const call of response.toolCalls) {
        const haltedBefore = haltReason(state);
        if (haltedBefore !== undefined) {
          return close(endRun(haltedBefore, messages, turns));
        }
        if (toolCalls >= state.limits.maxToolCalls) {
          return stopAtLimit("max_tool_calls");
        }
        toolCalls += 1;
        await performCall(call, registry, opts.hooks, run, messages, recorder, state.clock);
        const haltedAfter = haltReason(state);
        if (haltedAfter !== undefined) {
          return close(endRun(haltedAfter, messages, turns));
        }
      }
    }

    return stopAtLimit("max_turns");
  } catch (error) {
    return close(endRun("error", messages, turns, { error: describeError(error) }));
  }
}
