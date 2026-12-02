import { createJsonlSink, type EventSink, type Limits, type ModelClient } from "../agent/index.js";
import { prepareMaterials, writeReport } from "../daily/index.js";
import type { Report, Source } from "../schemas/index.js";
import type { SearchProvider } from "../tools/index.js";
import { formatEventLine } from "./output.js";
import { localDateString, researchDaily } from "./research.js";
import type { CliDeps } from "./run.js";

const PROFILE_CHARS = 1000;
const DEFAULT_PROFILE_PATH = "profile.md";

function redact(text: string, needles: readonly string[]): string {
  let out = text;
  for (const needle of needles) {
    if (needle.length === 0) continue;
    out = out.split(needle).join("***");
  }
  return out;
}

function profilePath(env: Record<string, string | undefined>): string {
  const configured = env.LUMI_PROFILE_FILE;
  if (configured === undefined || configured.trim() === "") return DEFAULT_PROFILE_PATH;
  return configured;
}

function firstChars(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  return chars.slice(0, max).join("");
}

function loadProfile(deps: CliDeps): string | undefined {
  if (deps.readFile === undefined) return undefined;
  const text = deps.readFile(profilePath(deps.env));
  if (text === null) return undefined;
  return firstChars(text, PROFILE_CHARS);
}

function hiddenNeedles(secrets: readonly string[], profile: string | undefined): string[] {
  const needles: string[] = [];
  if (profile !== undefined) {
    const trimmed = profile.trim();
    if (trimmed.length > 0) {
      needles.push(profile);
      if (trimmed !== profile) needles.push(trimmed);
    }
  }
  needles.push(...secrets);
  return needles;
}

function sourceName(source: Source): string {
  return source.publisher ?? source.title;
}

function appendCard(lines: string[], report: Report, relevanceLabel: string): void {
  for (const card of report.cards) {
    const marker = card.confidence === "single_source" ? "(单一来源)" : "";
    lines.push(`${card.title}${marker}`);
    if (card.highlight !== undefined) {
      const compare = card.highlight.compareTo === undefined ? "" : ` ${card.highlight.compareTo}`;
      lines.push(`${card.highlight.value} ${card.highlight.label}${compare}`);
    }
    for (const point of card.keyPoints) lines.push(point.text);
    lines.push(`${relevanceLabel}${card.relevance}`);
    for (const id of card.sourceIds) {
      const source = report.sources.find((item) => item.id === id);
      if (source !== undefined) lines.push(`来源:${sourceName(source)} ${source.url}`);
    }
    lines.push("");
  }
}

function formatReport(report: Report, date: string, runId: string): string {
  const lines = [report.summary, ""];
  const relevanceLabel = report.meta.personalized ? "与你相关:" : "为什么重要:";
  appendCard(lines, report, relevanceLabel);
  if (report.status === "degraded" || report.status === "failed") {
    for (const item of report.meta.degradations) lines.push(item);
    if (report.meta.degradations.length > 0) lines.push("");
  }
  lines.push(`报告:reports/${date}-ai.json`);
  lines.push(`trace:runs/${runId}.jsonl`);
  return lines.join("\n");
}

interface RunCapture {
  id: string;
  inputTokens: number;
  outputTokens: number;
}

function createResearchSink(
  deps: CliDeps,
  needles: readonly string[],
  capture: RunCapture,
): EventSink {
  const trace = createJsonlSink((line) => {
    deps.writeTrace(capture.id, redact(line, needles));
  });
  return {
    emit(event) {
      capture.id = event.runId;
      if (event.type === "run_finished") {
        capture.inputTokens = event.usage.inputTokens;
        capture.outputTokens = event.usage.outputTokens;
      }
      trace.emit(event);
      const progress = formatEventLine(event);
      if (progress !== undefined) deps.stderr(`${redact(progress, needles)}\n`);
    },
  };
}

export async function runDaily(input: {
  deps: CliDeps;
  model: ModelClient;
  search: SearchProvider;
  limits: Limits;
  secrets: readonly string[];
}): Promise<number> {
  const { deps } = input;
  if (deps.writeFile === undefined) {
    deps.stderr("配置错误: 缺少文件写入\n");
    return 2;
  }

  const startedAt = deps.now();
  const date = localDateString(startedAt);
  const profile = loadProfile(deps);
  const needles = hiddenNeedles(input.secrets, profile);
  const capture: RunCapture = { id: "", inputTokens: 0, outputTokens: 0 };
  const research = await researchDaily({
    model: input.model,
    search: input.search,
    fetchImpl: deps.fetchImpl,
    resolveHost: deps.resolveHost,
    now: () => startedAt,
    limits: input.limits,
    signal: deps.signal,
    sink: createResearchSink(deps, needles, capture),
  });

  deps.stderr(`${redact("写作中…", needles)}\n`);
  const written = await writeReport({
    model: input.model,
    materials: prepareMaterials(research.materials),
    date,
    ...(profile === undefined ? {} : { profile }),
    signal: deps.signal,
    baseStats: {
      searches: research.searches,
      fetches: research.fetches,
      inputTokens: capture.inputTokens,
      outputTokens: capture.outputTokens,
      durationMs: 0,
    },
  });
  written.report.meta.stats.durationMs = Math.max(0, deps.now().getTime() - startedAt.getTime());
  deps.stderr(`${redact(`写作:共 ${written.attempts} 次`, needles)}\n`);

  const reportPath = `reports/${date}-ai.json`;
  deps.writeFile(reportPath, `${redact(JSON.stringify(written.report, null, 2), input.secrets)}\n`);
  deps.stdout(`${redact(formatReport(written.report, date, capture.id), needles)}\n`);
  return written.report.status === "failed" ? 1 : 0;
}
