import { randomUUID } from "node:crypto";
import { describeError, runPostToolUse, runPreToolUse } from "./hooks.js";
import type {
  Hooks,
  Message,
  ModelClient,
  ModelResponse,
  RunResult,
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolOutput,
  Trust,
} from "./types.js";

type ToolMessage = Extract<Message, { role: "tool" }>;

type ParsedInput = { ok: true; data: unknown } | { ok: false; message: string };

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

async function executeWithTimeout(
  tool: ToolDefinition,
  input: unknown,
  ctx: ToolContext,
  controller: AbortController,
): Promise<ToolOutput> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      tool.execute(input, ctx),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`tool "${tool.name}" exceeded timeoutMs ${tool.timeoutMs}`);
          controller.abort(error);
          reject(error);
        }, tool.timeoutMs);
      }),
    ]);
  } catch (error) {
    return {
      content: describeError(error),
      trust: "untrusted",
      isError: true,
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function performCall(
  call: ToolCall,
  registry: ReadonlyMap<string, ToolDefinition>,
  hooks: Hooks | undefined,
  run: { runId: string; signal: AbortSignal },
  messages: Message[],
): Promise<void> {
  const tool = registry.get(call.name);
  if (tool === undefined) {
    messages.push(errorToolMessage(call, `Unknown tool: ${call.name}`));
    return;
  }

  const parsed = parseInput(tool, call.input);
  if (!parsed.ok) {
    messages.push(errorToolMessage(call, parsed.message));
    return;
  }

  const controller = new AbortController();
  const unlink = linkAbort(run.signal, controller);
  const ctx: ToolContext = { runId: run.runId, signal: controller.signal };
  try {
    const decision = await runPreToolUse(hooks, call, tool, ctx);
    if (decision.decision === "deny") {
      messages.push(errorToolMessage(call, decision.reason));
      return;
    }

    let input = parsed.data;
    if (decision.input !== undefined) {
      const rewritten = parseInput(tool, decision.input);
      if (!rewritten.ok) {
        messages.push(errorToolMessage(call, rewritten.message));
        return;
      }
      input = rewritten.data;
    }

    const output = await executeWithTimeout(tool, input, ctx, controller);
    await runPostToolUse(hooks, call, output, ctx);
    messages.push(toToolMessage(call, output));
  } finally {
    unlink();
  }
}

function assistantMessage(response: ModelResponse): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    content: response.text,
    toolCalls: response.toolCalls.map((call) => ({
      id: call.id,
      name: call.name,
      input: call.input,
    })),
  };
}

export function runAgent(opts: {
  model: ModelClient;
  system: string;
  tools: ToolDefinition[];
  hooks?: Hooks;
  input: string;
  maxTurns: number;
}): Promise<RunResult> {
  const messages: Message[] = [{ role: "user", content: opts.input }];
  const registry = indexTools(opts.tools);
  const runController = new AbortController();
  const run = { runId: randomUUID(), signal: runController.signal };

  return runLoop(opts, messages, registry, run);
}

async function runLoop(
  opts: {
    model: ModelClient;
    system: string;
    tools: ToolDefinition[];
    hooks?: Hooks;
    maxTurns: number;
  },
  messages: Message[],
  registry: ReadonlyMap<string, ToolDefinition>,
  run: { runId: string; signal: AbortSignal },
): Promise<RunResult> {
  let turns = 0;

  while (turns < opts.maxTurns) {
    turns += 1;
    let response: ModelResponse;
    try {
      response = await opts.model.complete({
        system: opts.system,
        messages,
        tools: opts.tools,
        signal: run.signal,
      });
    } catch (error) {
      return {
        status: "error",
        messages,
        turns,
        error: describeError(error),
      };
    }

    messages.push(assistantMessage(response));
    if (response.toolCalls.length === 0) {
      return {
        status: "completed",
        messages,
        finalText: response.text,
        turns,
      };
    }

    for (const call of response.toolCalls) {
      await performCall(call, registry, opts.hooks, run, messages);
    }
  }

  return { status: "max_turns", messages, turns };
}
