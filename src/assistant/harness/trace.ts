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
      detail: string | null;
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

const DETAIL_CHARS = 500;
const REDACTED = "***";

export function cleanDetail(text: string): string {
  const flat = text.replace(/[\r\n]/g, " ").trim();
  const clipped = clipChars(flat, DETAIL_CHARS);
  return clipped.length === 0 ? "无详情" : clipped;
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    out = out.split(secret).join(REDACTED);
  }
  return out;
}

interface CharSpan {
  start: number;
  end: number;
}

function charsStartWith(chars: readonly string[], index: number, needle: readonly string[]): boolean {
  if (index + needle.length > chars.length) return false;
  for (let offset = 0; offset < needle.length; offset += 1) {
    if (chars[index + offset] !== needle[offset]) return false;
  }
  return true;
}

function redactMarked(text: string, secrets: readonly string[]): { chars: string[]; spans: CharSpan[] } {
  let chars = Array.from(text);
  let spans: CharSpan[] = [];
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    const needle = Array.from(secret);
    const next: string[] = [];
    const fresh: CharSpan[] = [];
    const indexMap = new Array<number>(chars.length + 1);
    let index = 0;
    while (index < chars.length) {
      indexMap[index] = next.length;
      const existing = spans.find((span) => span.start === index);
      if (existing !== undefined) {
        for (let cursor = index; cursor < existing.end; cursor += 1) {
          indexMap[cursor] = next.length;
          next.push(chars[cursor] ?? "");
        }
        index = existing.end;
        continue;
      }
      if (charsStartWith(chars, index, needle)) {
        const start = next.length;
        next.push("*", "*", "*");
        fresh.push({ start, end: start + REDACTED.length });
        for (let cursor = index; cursor < index + needle.length; cursor += 1) {
          indexMap[cursor] = start;
        }
        index += needle.length;
        continue;
      }
      next.push(chars[index] ?? "");
      index += 1;
    }
    indexMap[chars.length] = next.length;
    spans = spans
      .map((span) => ({ start: indexMap[span.start] ?? 0, end: indexMap[span.end] ?? next.length }))
      .concat(fresh);
    chars = next;
  }
  return { chars, spans };
}

function clipRedacted(chars: readonly string[], spans: readonly CharSpan[]): string {
  if (chars.length <= DETAIL_CHARS) return chars.join("");
  const split = spans.find((span) => span.start < DETAIL_CHARS && span.end > DETAIL_CHARS);
  if (split === undefined) return chars.slice(0, DETAIL_CHARS).join("");
  let keep = DETAIL_CHARS - REDACTED.length;
  const earlier = spans.find((span) => span.start < keep && span.end > keep);
  if (earlier !== undefined) keep = earlier.start;
  const prefix = chars.slice(0, keep).join("");
  return prefix.length === 0 ? REDACTED : `${prefix}${REDACTED}`;
}

export function redactedDetail(text: string, secrets: readonly string[]): string {
  const flat = text.replace(/[\r\n]/g, " ").trim();
  if (Array.from(flat).length === 0) return "无详情";
  const marked = redactMarked(flat, secrets);
  if (marked.chars.join("") === flat) return cleanDetail(text);
  const clipped = clipRedacted(marked.chars, marked.spans);
  return clipped.length === 0 ? "无详情" : clipped;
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
