import type { ModelClient } from "../agent/index.js";
import { writeReport } from "../daily/index.js";
import { WRITER_CASES_PATH, parseWriterCases, type WriterCase } from "./cases.js";
import { formatCaseLine, formatSummaryLine, scoreCase, summarize, type CaseResult } from "./score.js";

export interface EvalIo {
  readFile: (path: string) => string | null;
  writeFile: (path: string, content: string) => void;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  now: () => Date;
  model: ModelClient;
  signal: AbortSignal;
  userId: string;
  modelName: string;
  secrets: readonly string[];
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** 结果文件名用本地时间,与日报的日期写法一致。 */
export function evalResultPath(now: Date): string {
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return `evals/results/${date}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "模型调用失败";
}

function pushHidden(needles: string[], value: string): void {
  if (value.length === 0) return;
  let current = value;
  for (let level = 0; level < 3; level += 1) {
    if (!needles.includes(current)) needles.push(current);
    const encoded = JSON.stringify(current).slice(1, -1);
    if (encoded === current) return;
    current = encoded;
  }
}

function redact(text: string, secrets: readonly string[]): string {
  const needles: string[] = [];
  for (const secret of secrets) pushHidden(needles, secret);
  let out = text;
  for (const needle of needles) out = out.split(needle).join("***");
  return out;
}

function observe(model: ModelClient): { client: ModelClient; thrown: () => unknown } {
  let caught: unknown;
  let failed = false;
  return {
    client: {
      async complete(request) {
        try {
          return await model.complete(request);
        } catch (error) {
          failed = true;
          caught = error;
          throw error;
        }
      },
    },
    thrown: () => (failed ? caught : undefined),
  };
}

function withRun(
  scored: ReturnType<typeof scoreCase>,
  fields: {
    status: CaseResult["status"];
    durationMs: number;
    inputTokens: number;
    outputTokens: number;
    error?: string;
  },
): CaseResult {
  const result: CaseResult = {
    id: scored.id,
    status: fields.status,
    attempts: scored.attempts,
    durationMs: fields.durationMs,
    inputTokens: fields.inputTokens,
    outputTokens: fields.outputTokens,
    cards: scored.cards,
    checks: scored.checks,
    numberTraceRate: scored.numberTraceRate,
  };
  if (fields.error !== undefined) result.error = fields.error;
  return result;
}

async function runOne(io: EvalIo, item: WriterCase): Promise<CaseResult> {
  const watch = observe(io.model);
  const started = io.now();
  try {
    const written = await writeReport({
      model: watch.client,
      materials: item.materials,
      date: item.date,
      ...(item.profile === undefined ? {} : { profile: item.profile }),
      signal: io.signal,
      userId: io.userId,
      baseStats: { searches: 0, fetches: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 },
    });
    const durationMs = Math.max(0, io.now().getTime() - started.getTime());
    const thrown = watch.thrown();
    return withRun(scoreCase(item, written.report, written.attempts), {
      status: thrown === undefined ? written.report.status : "error",
      durationMs,
      inputTokens: written.report.meta.stats.inputTokens,
      outputTokens: written.report.meta.stats.outputTokens,
      ...(thrown === undefined ? {} : { error: errorText(thrown) }),
    });
  } catch (error) {
    const durationMs = Math.max(0, io.now().getTime() - started.getTime());
    return withRun(scoreCase(item, null, 0), {
      status: "error",
      durationMs,
      inputTokens: 0,
      outputTokens: 0,
      error: errorText(error),
    });
  }
}

export async function runWriterEval(io: EvalIo): Promise<number> {
  const raw = io.readFile(WRITER_CASES_PATH);
  if (raw === null) {
    io.stderr(`用例文件不存在: ${WRITER_CASES_PATH}\n`);
    return 2;
  }
  const parsed = parseWriterCases(raw);
  if (!parsed.ok) {
    io.stderr(`${parsed.message}\n`);
    return 2;
  }

  const startedAt = io.now();
  const cases: CaseResult[] = [];
  for (const item of parsed.cases) {
    const result = await runOne(io, item);
    cases.push(result);
    io.stdout(`${redact(formatCaseLine(result), io.secrets)}\n`);
  }
  const summary = summarize(cases);
  io.stdout(`${redact(formatSummaryLine(summary), io.secrets)}\n`);
  const body = {
    startedAt: startedAt.toISOString(),
    model: io.modelName,
    cases,
    summary,
  };
  io.writeFile(evalResultPath(startedAt), `${redact(JSON.stringify(body, null, 2), io.secrets)}\n`);
  return cases.length > 0 && cases.every((item) => item.status === "error") ? 1 : 0;
}
