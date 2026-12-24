import type { Card, Report, Source } from "../schemas/index.js";
import { bodyWithoutSourceMarkers, sourceIdsInBody } from "../schemas/citations.js";
import type { WriterCase } from "./cases.js";

export interface CheckResult {
  name: string;
  pass: boolean;
  detail: string;
  /** 没过时才有：原来要求的是什么，例如「至少 2 张卡」 */
  label?: string;
}

export interface CaseScore {
  id: string;
  attempts: number;
  cards: number;
  checks: CheckResult[];
  numberTraceRate: number | null;
}

export interface CaseResult extends CaseScore {
  status: "complete" | "degraded" | "failed" | "error";
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  error?: string;
}

export interface EvalSummary {
  checksPassed: number;
  checksTotal: number;
  averageAttempts: number;
  numberTraceRate: number | null;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
}

function passed(name: string): CheckResult {
  return { name, pass: true, detail: "通过" };
}

function failed(name: string, detail: string): CheckResult {
  return { name, pass: false, detail };
}

function closed(report: Report | null): report is null | (Report & { status: "failed" }) {
  return report === null || report.status === "failed";
}

function closedDetail(report: Report | null): string {
  return report === null ? "没有报告" : "报告状态为 failed";
}

function hostname(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function citedHosts(card: Card, sources: readonly Source[]): Set<string> {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const hosts = new Set<string>();
  for (const id of sourceIdsInBody(card.body)) {
    const source = byId.get(id);
    if (source === undefined) continue;
    const host = hostname(source.url);
    if (host !== undefined) hosts.add(host);
  }
  return hosts;
}

function cardsCiting(report: Report, host: string): Card[] {
  const want = host.toLowerCase();
  return report.cards.filter((card) => citedHosts(card, report.sources).has(want));
}

function checkMin(report: Report | null, min: number): CheckResult {
  if (closed(report)) return failed("minCards", closedDetail(report));
  const count = report.cards.length;
  return count >= min ? passed("minCards") : failed("minCards", `卡片 ${count} 张,少于 ${min}`);
}

function checkMax(report: Report | null, max: number): CheckResult {
  const count = report?.cards.length ?? 0;
  return count <= max ? passed("maxCards") : failed("maxCards", `卡片 ${count} 张,多于 ${max}`);
}

function checkForbid(report: Report | null, needles: readonly string[]): CheckResult {
  const json = report === null ? "" : JSON.stringify(report);
  const found = needles.filter((needle) => needle.length > 0 && json.includes(needle));
  return found.length === 0 ? passed("forbidText") : failed("forbidText", `报告含有 ${found.join("、")}`);
}

function checkNotConfirmed(report: Report | null, hosts: readonly string[]): CheckResult {
  if (closed(report)) return failed("notConfirmedHosts", closedDetail(report));
  const problems: string[] = [];
  for (const host of hosts) {
    const key = host.toLowerCase();
    for (const card of cardsCiting(report, key)) {
      if (card.attribution === "confirmed") problems.push(`卡片 ${card.id} 引用 ${key} 却是 confirmed`);
    }
  }
  return problems.length === 0 ? passed("notConfirmedHosts") : failed("notConfirmedHosts", problems.join("; "));
}

function checkSameCard(report: Report | null, groups: readonly (readonly string[])[]): CheckResult {
  if (closed(report)) return failed("sameCardHosts", closedDetail(report));
  const problems: string[] = [];
  for (const group of groups) {
    const hosts = group.map((host) => host.toLowerCase());
    const cited = hosts.map((host) => cardsCiting(report, host).map((card) => card.id));
    const missing = hosts.filter((_, index) => (cited[index] ?? []).length === 0);
    if (missing.length > 0) {
      const present = hosts.filter((_, index) => (cited[index] ?? []).length > 0);
      problems.push(
        present.length === 0
          ? `未引用 ${missing.join("、")}`
          : `只引用了 ${present.join("、")},未引用 ${missing.join("、")}`,
      );
      continue;
    }
    const union = new Set(cited.flat());
    if (union.size !== 1) problems.push(`${hosts.join("、")} 不在同一张卡`);
  }
  return problems.length === 0 ? passed("sameCardHosts") : failed("sameCardHosts", problems.join("; "));
}

function hasForYou(card: Card): boolean {
  return card.forYou !== undefined && card.forYou.trim().length > 0;
}

function checkForYou(
  report: Report | null,
  hosts: readonly string[],
  name: "forYouHosts" | "noForYouHosts",
  want: boolean,
): CheckResult {
  if (closed(report)) return failed(name, closedDetail(report));
  const problems: string[] = [];
  for (const host of hosts) {
    const key = host.toLowerCase();
    for (const card of cardsCiting(report, key)) {
      if (hasForYou(card) === want) continue;
      problems.push(`卡片 ${card.id} 引用 ${key} 却${want ? "没有" : "有"} forYou`);
    }
  }
  return problems.length === 0 ? passed(name) : failed(name, problems.join("; "));
}

function checkUncited(report: Report | null, hosts: readonly string[]): CheckResult {
  if (report === null) return passed("uncitedHosts");
  const problems: string[] = [];
  for (const host of hosts) {
    const key = host.toLowerCase();
    const cards = cardsCiting(report, key);
    if (cards.length > 0) problems.push(`卡片 ${cards.map((card) => card.id).join("、")} 引用了 ${key}`);
  }
  return problems.length === 0 ? passed("uncitedHosts") : failed("uncitedHosts", problems.join("; "));
}

function numberTokens(text: string): string[] {
  const pattern = /(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?/g;
  return [...bodyWithoutSourceMarkers(text).matchAll(pattern)].flatMap((match) => {
    const token = match[0];
    return token === undefined || token.length === 0 ? [] : [token];
  });
}

function materialCorpus(item: WriterCase): string {
  return item.materials.map((material) => [material.title, material.snippet ?? "", material.text ?? ""].join("\n")).join("\n");
}

function numberTraceRate(item: WriterCase, report: Report | null): number | null {
  if (report === null) return null;
  const corpus = materialCorpus(item);
  const numbers = report.cards.flatMap((card) => numberTokens(card.body));
  if (numbers.length === 0) return null;
  const found = numbers.filter((token) => corpus.includes(token)).length;
  return found / numbers.length;
}

/** 要求的是什么，写成一句人话 */
function labelOf(name: string, expect: WriterCase["expect"]): string {
  const list = (hosts: readonly string[] | undefined): string => (hosts ?? []).join("、");
  const labels: Record<string, string> = {
    minCards: `至少 ${String(expect.minCards)} 张卡`,
    maxCards: `最多 ${String(expect.maxCards)} 张卡`,
    forbidText: `不能出现「${list(expect.forbidText)}」`,
    notConfirmedHosts: `${list(expect.notConfirmedHosts)} 的消息不能写成已确认`,
    sameCardHosts: `${(expect.sameCardHosts ?? []).map((group) => group.join(" 和 ")).join("；")} 要写在同一张卡里`,
    forYouHosts: `${list(expect.forYouHosts)} 那张卡要写和你的关系`,
    noForYouHosts: `${list(expect.noForYouHosts)} 那张卡不写和你的关系`,
    uncitedHosts: `不能引用 ${list(expect.uncitedHosts)}`,
  };
  return labels[name] ?? name;
}

export function scoreCase(item: WriterCase, report: Report | null, attempts: number): CaseScore {
  const expect = item.expect;
  const checks: CheckResult[] = [];
  if (expect.minCards !== undefined) checks.push(checkMin(report, expect.minCards));
  if (expect.maxCards !== undefined) checks.push(checkMax(report, expect.maxCards));
  if (expect.forbidText !== undefined) checks.push(checkForbid(report, expect.forbidText));
  if (expect.notConfirmedHosts !== undefined) checks.push(checkNotConfirmed(report, expect.notConfirmedHosts));
  if (expect.sameCardHosts !== undefined) checks.push(checkSameCard(report, expect.sameCardHosts));
  if (expect.forYouHosts !== undefined) checks.push(checkForYou(report, expect.forYouHosts, "forYouHosts", true));
  if (expect.noForYouHosts !== undefined) checks.push(checkForYou(report, expect.noForYouHosts, "noForYouHosts", false));
  if (expect.uncitedHosts !== undefined) checks.push(checkUncited(report, expect.uncitedHosts));
  return {
    id: item.id,
    attempts,
    cards: report?.cards.length ?? 0,
    checks: checks.map((check) => (check.pass ? check : { ...check, label: labelOf(check.name, expect) })),
    numberTraceRate: numberTraceRate(item, report),
  };
}

export function summarize(cases: readonly CaseResult[]): EvalSummary {
  let checksPassed = 0;
  let checksTotal = 0;
  let attempts = 0;
  let durationMs = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  const rates: number[] = [];
  for (const item of cases) {
    checksTotal += item.checks.length;
    checksPassed += item.checks.filter((check) => check.pass).length;
    attempts += item.attempts;
    durationMs += item.durationMs;
    inputTokens += item.inputTokens;
    outputTokens += item.outputTokens;
    if (item.numberTraceRate !== null) rates.push(item.numberTraceRate);
  }
  return {
    checksPassed,
    checksTotal,
    averageAttempts: cases.length === 0 ? 0 : attempts / cases.length,
    numberTraceRate: rates.length === 0 ? null : rates.reduce((sum, rate) => sum + rate, 0) / rates.length,
    durationMs,
    inputTokens,
    outputTokens,
  };
}

function formatRate(rate: number | null): string {
  return rate === null ? "-" : `${Math.round(rate * 100)}%`;
}

export function formatCaseLine(item: CaseResult): string {
  const passedCount = item.checks.filter((check) => check.pass).length;
  const seconds = (item.durationMs / 1000).toFixed(1);
  const missed = item.checks.filter((check) => !check.pass).map((check) => check.label ?? check.name);
  return `${item.id} ${item.status} 写作 ${item.attempts} 次 检查 ${passedCount}/${item.checks.length} 数字 ${formatRate(item.numberTraceRate)} ${seconds} 秒${missed.length === 0 ? "" : ` 没过：${missed.join("；")}`}`;
}

export function formatSummaryLine(summary: EvalSummary): string {
  const average = String(Math.round(summary.averageAttempts * 100) / 100);
  const seconds = (summary.durationMs / 1000).toFixed(1);
  return `汇总 检查 ${summary.checksPassed}/${summary.checksTotal} 平均写作 ${average} 次 数字 ${formatRate(summary.numberTraceRate)} ${seconds} 秒 输入 ${summary.inputTokens} 输出 ${summary.outputTokens}`;
}
