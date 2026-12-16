import { z } from "zod";
import { buildContext } from "../assistant/harness/context.js";
import { runResearchPipeline, type Stage } from "../assistant/harness/pipeline.js";
import { createJsonlTraceSink, redactSecrets, redactedDetail } from "../assistant/harness/trace.js";
import type { ModelClient } from "../agent/index.js";
import { localDate } from "../pa/clock.js";
import { parseRules, type Rules } from "../pa/rules.js";
import type { SearchProvider } from "../tools/index.js";
import { defaultUrlNotes, type CliDeps } from "./run.js";

const RULES_PATH = "data/rules.json";
const WRITER_PROMPT = "你是 Lumi 的写作员,只依据材料写一句话总结查到了什么,每个事实后标来源 [sN]";

const probeSchema = z.strictObject({
  body: z.string().min(1).max(120),
});

const FAILURE_TEXT = {
  timeout: "这次超时了,没有完成。",
  model_error: "模型请求失败了。",
  invalid_output: "输出不合格,这次失败了。",
  source_mismatch: "来源核对失败,引用对不上读过的网页。",
  aborted: "这次已被中止。",
  research_failed: "检索失败了,没有查完。",
} as const;

function redact(text: string, secrets: readonly string[]): string {
  return redactSecrets(text, secrets);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function probeRunId(now: Date): string {
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `probe-${date}-${time}`;
}

function loadRules(deps: CliDeps): Rules {
  const text = deps.readFile === undefined ? null : deps.readFile(RULES_PATH);
  return parseRules(text).rules;
}

function progressLine(stage: Stage, pagesRead: number): string {
  if (stage === "search") return `检索:已读 ${pagesRead} 个网页`;
  if (stage === "write") return "写作";
  return "核对来源";
}

function writeOut(deps: CliDeps, secrets: readonly string[], text: string): void {
  deps.stdout(`${redact(text, secrets)}\n`);
}

export async function runProbe(input: {
  deps: CliDeps;
  model: ModelClient;
  search: SearchProvider;
  query: string;
  secrets: readonly string[];
}): Promise<number> {
  const { deps, secrets } = input;
  for (const note of defaultUrlNotes(deps.env)) {
    deps.stderr(`${note}\n`);
  }
  const rules = loadRules(deps);
  const started = deps.now();
  const runId = probeRunId(started);
  const sink = createJsonlTraceSink((line) => {
    deps.writeTrace(runId, redact(line, secrets));
  });
  const result = await runResearchPipeline(
    {
      request: { query: input.query, today: localDate(started) },
      task: "probe",
      writerContext: (pages) =>
        buildContext({
          role: "writer",
          rolePrompt: WRITER_PROMPT,
          aboutYou: null,
          memory: [],
          entry: null,
          goalContext: [],
          history: [],
          research: pages,
          task: input.query,
          now: deps.now(),
          rules,
        }),
      schema: probeSchema,
      factFields: (value) => ({ facts: [value.body], others: [] }),
    },
    {
      model: input.model,
      search: input.search,
      fetchImpl: deps.fetchImpl,
      resolveHost: deps.resolveHost,
      rules,
      trace: sink,
      signal: deps.signal,
      now: deps.now,
      secrets,
      onProgress: (progress) => {
        writeOut(deps, secrets, progressLine(progress.stage, progress.pagesRead));
      },
    },
  );

  const traceLine = `trace:runs/${runId}.jsonl`;
  if (!result.ok) {
    writeOut(deps, secrets, FAILURE_TEXT[result.reason]);
    writeOut(deps, secrets, `原因:${redactedDetail(result.detail, secrets)}`);
    writeOut(deps, secrets, traceLine);
    return 1;
  }

  const lines = [result.value.body, ""];
  for (const source of result.sources) {
    lines.push(`${source.id} ${source.title} ${source.url}`);
  }
  const seconds = Math.max(0, deps.now().getTime() - started.getTime()) / 1000;
  lines.push(
    "",
    `耗时 ${seconds.toFixed(1)} 秒`,
    `token 合计 输入 ${result.usage.inputTokens} 输出 ${result.usage.outputTokens}`,
    `已读网页 ${result.research.pages.length}`,
    traceLine,
  );
  writeOut(deps, secrets, lines.join("\n"));
  return 0;
}
