import {
  createJsonlSink,
  type EventSink,
  type Limits,
  type ModelClient,
} from "../agent/index.js";
import { prepareMaterials, writeReport } from "../daily/index.js";
import { renderIndexPage, renderReportPage } from "../page/index.js";
import { sourceIdsInBody, type Report, type Source } from "../schemas/index.js";
import type { SearchProvider } from "../tools/index.js";
import { formatEventLine } from "./output.js";
import { localDateString, researchDaily, type ResearchResult } from "./research.js";
import { defaultUrlNotes, type CliDeps } from "./run.js";

const PROFILE_CHARS = 1000;
const DEFAULT_PROFILE_PATH = "profile.md";
const RESEARCH_ERROR_NOTE = "研究过程出错,已用已有材料继续";

function redact(text: string, needles: readonly string[]): string {
  let out = text;
  for (const needle of needles) {
    if (needle.length === 0) continue;
    out = out.split(needle).join("***");
  }
  return out;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function redactHtml(html: string, secrets: readonly string[]): string {
  const needles: string[] = [];
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    if (!needles.includes(secret)) needles.push(secret);
    const escaped = escapeHtml(secret);
    if (escaped !== secret && !needles.includes(escaped)) needles.push(escaped);
  }
  return redact(html, needles);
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

function hiddenNeedles(secrets: readonly string[], profile: string | undefined): string[] {
  const needles: string[] = [];
  if (profile !== undefined) {
    const trimmed = profile.trim();
    if (trimmed.length > 0) {
      pushHidden(needles, profile);
      if (trimmed !== profile) pushHidden(needles, trimmed);
    }
  }
  for (const secret of secrets) pushHidden(needles, secret);
  return needles;
}

function noteResearchError(report: Report, research: ResearchResult, needles: readonly string[]): void {
  if (research.status !== "error") return;
  const notes = [RESEARCH_ERROR_NOTE];
  if (research.error !== undefined) notes.push(research.error);
  for (const note of notes) {
    const clean = redact(note, needles);
    if (clean.length > 0 && !report.meta.degradations.includes(clean)) report.meta.degradations.push(clean);
  }
  if (report.status === "complete") report.status = "degraded";
}

function sourceName(source: Source): string {
  return source.publisher ?? source.title;
}

function tierLabel(tier: Report["cards"][number]["tier"]): string {
  return tier === "lead" ? "头条" : "短讯";
}

function appendCard(lines: string[], report: Report): void {
  for (const card of report.cards) {
    const marker = card.confidence === "single_source" ? "(单一来源)" : "";
    lines.push(`【${tierLabel(card.tier)}】${card.title}${marker}`);
    lines.push(card.body);
    if (card.attribution !== "confirmed" && card.boundary !== undefined) {
      lines.push(`⚠ ${card.boundary}`);
    }
    if (card.forYou !== undefined) lines.push(`💡 ${card.forYou}`);
    for (const task of card.suggestedTasks ?? []) lines.push(`→ ${task.label}`);
    for (const id of sourceIdsInBody(card.body)) {
      const source = report.sources.find((item) => item.id === id);
      if (source !== undefined) lines.push(`[${id}] ${sourceName(source)} ${source.url}`);
    }
    lines.push("");
  }
}

const PAGE_NAME = /^(\d{4}-\d{2}-\d{2})-ai\.html$/;

function writePages(
  writeFile: (path: string, content: string) => void,
  listFiles: ((dir: string) => string[]) | undefined,
  report: Report,
  date: string,
  secrets: readonly string[],
): void {
  writeFile(`site/${date}-ai.html`, redactHtml(renderReportPage(report), secrets));
  const dates: string[] = [];
  for (const name of listFiles?.("site") ?? []) {
    const found = PAGE_NAME.exec(name)?.[1];
    if (found !== undefined) dates.push(found);
  }
  dates.push(date);
  writeFile("site/index.html", redactHtml(renderIndexPage(dates), secrets));
}

function formatReport(report: Report, date: string, runId: string): string {
  const lines = [report.summary, ""];
  appendCard(lines, report);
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
  userId: string;
}): Promise<number> {
  const { deps } = input;
  if (deps.writeFile === undefined) {
    deps.stderr("配置错误: 缺少文件写入\n");
    return 2;
  }
  for (const note of defaultUrlNotes(deps.env)) {
    deps.stderr(`${note}\n`);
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
    userId: input.userId,
    baseStats: {
      searches: research.searches,
      fetches: research.fetches,
      inputTokens: capture.inputTokens,
      outputTokens: capture.outputTokens,
      durationMs: 0,
    },
  });
  noteResearchError(written.report, research, needles);
  written.report.meta.stats.durationMs = Math.max(0, deps.now().getTime() - startedAt.getTime());
  deps.stderr(`${redact(`写作:共 ${written.attempts} 次`, needles)}\n`);

  const reportPath = `reports/${date}-ai.json`;
  deps.writeFile(reportPath, `${redact(JSON.stringify(written.report, null, 2), input.secrets)}\n`);
  writePages(deps.writeFile, deps.listFiles, written.report, date, input.secrets);
  deps.stdout(`${redact(formatReport(written.report, date, capture.id), needles)}\n`);
  deps.stdout(`${redact(`网页:site/${date}-ai.html`, needles)}\n`);
  return written.report.status === "failed" ? 1 : 0;
}
