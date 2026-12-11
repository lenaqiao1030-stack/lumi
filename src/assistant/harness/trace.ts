import type { AgentEvent } from "../../agent/index.js";
import type { BlockName } from "./context.js";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export type TraceBody =
  | { type: "agent"; event: AgentEvent }
  | {
      type: "context";
      role: "assistant" | "writer";
      task: string;
      blocks: { name: BlockName; chars: number }[];
    }
  | {
      type: "model_call";
      role: "assistant" | "writer";
      task: string;
      attempt: number;
      durationMs: number;
      usage: Usage;
      ok: boolean;
      output: string;
    }
  | { type: "validation"; task: string; attempt: number; ok: boolean; issues: string[] }
  | { type: "source_check"; task: string; ok: boolean; unknownIds: string[]; unsourced: number[] }
  | {
      type: "result";
      task: string;
      ok: boolean;
      reason: string | null;
      durationMs: number;
      usage: Usage;
      pagesRead: number;
    };

export type TraceRecord = TraceBody & { ts: string };

export type TraceSink = (record: TraceRecord) => void;

export function emptyUsage(): Usage {
  return { inputTokens: 0, outputTokens: 0 };
}

export function addUsage(left: Usage, right: Usage): Usage {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
  };
}

export function clipChars(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return chars.slice(0, max).join("");
}

export function emitTrace(sink: TraceSink, now: () => Date, record: TraceBody): void {
  let stamped: TraceRecord;
  try {
    stamped = { ...record, ts: now().toISOString() };
  } catch {
    return;
  }
  try {
    sink(stamped);
  } catch {
    // 调用方写入失败时,这次调用仍要返回结果。
  }
}

export function createJsonlTraceSink(write: (line: string) => void): TraceSink {
  return (record) => {
    try {
      write(`${JSON.stringify(record)}\n`);
    } catch {
      // 单行写失败不中断调用。
    }
  };
}
