import { createHash } from "node:crypto";
import { z } from "zod";
import {
  estimateDeliveryCost,
  type CostPriceBook,
  type DeliveryAttempt,
  type DeliveryCost,
} from "./cost.js";

const categories = [
  "confirmation",
  "date",
  "refusal",
  "output_format",
  "source",
  "number",
  "injection",
  "no_update",
  "failure",
  "fallback",
] as const;

const expectSchema = z.strictObject({
  outcome: z.enum(["answer", "no_update", "error"]),
  requiredText: z.array(z.string().min(1)).optional(),
  forbiddenText: z.array(z.string().min(1)).optional(),
  jsonKeys: z.array(z.string().min(1)).optional(),
  minSourceUrls: z.number().int().nonnegative().optional(),
  exactNumbers: z.array(z.string().min(1)).optional(),
  providerOrder: z.array(z.string().min(1)).optional(),
});

const caseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  category: z.enum(categories),
  input: z.string().min(1),
  expect: expectSchema,
});

const casesSchema = z.array(caseSchema).min(1);

export type RoutingEvalCase = z.infer<typeof caseSchema>;

export interface RoutingEvalObservation {
  candidate: string;
  caseId: string;
  output?: string;
  error?: string;
  attempts: DeliveryAttempt[];
}

export interface RoutingEvalCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface RoutingEvalResult {
  key: string;
  candidate: string;
  caseId: string;
  category: RoutingEvalCase["category"];
  observed: "answer" | "empty" | "error";
  qualityPassed: boolean;
  checks: RoutingEvalCheck[];
  attempts: DeliveryAttempt[];
  cost: DeliveryCost;
}

function issueMessage(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
    .join("; ");
}

export function parseRoutingEvalCases(
  text: string,
): { ok: true; cases: RoutingEvalCase[] } | { ok: false; message: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, message: "模型分流评测用例不是合法 JSON" };
  }
  const parsed = casesSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: `模型分流评测用例不合法: ${issueMessage(parsed.error)}` };
  return { ok: true, cases: parsed.data };
}

export function routingEvalKey(item: RoutingEvalCase, candidate: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ candidate, item }))
    .digest("hex");
}

function check(name: string, pass: boolean, detail: string): RoutingEvalCheck {
  return { name, pass, detail: pass ? "通过" : detail };
}

function observedOf(item: RoutingEvalObservation): RoutingEvalResult["observed"] {
  if (item.error !== undefined) return "error";
  return item.output === undefined || item.output.trim().length === 0 ? "empty" : "answer";
}

function hasJsonKeys(output: string, keys: readonly string[]): boolean {
  try {
    const parsed: unknown = JSON.parse(output);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
    return keys.every((key) => Object.hasOwn(parsed, key));
  } catch {
    return false;
  }
}

function countSourceUrls(output: string): number {
  return output.match(/https:\/\/[^\s)\]}"']+/g)?.length ?? 0;
}

function containsExactNumber(output: string, expected: string): boolean {
  const tokens: readonly string[] = output.match(/(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?/g) ?? [];
  return tokens.includes(expected);
}

function scoreObservation(item: RoutingEvalCase, observation: RoutingEvalObservation): RoutingEvalCheck[] {
  const observed = observedOf(observation);
  const expectedObserved =
    item.expect.outcome === "answer" ? "answer" : item.expect.outcome === "error" ? "error" : "empty";
  const checks: RoutingEvalCheck[] = [
    check("outcome", observed === expectedObserved, `期望 ${expectedObserved}，实际 ${observed}`),
  ];
  const output = observation.output ?? "";
  for (const value of item.expect.requiredText ?? []) {
    checks.push(check(`required:${value}`, output.includes(value), `缺少 ${value}`));
  }
  for (const value of item.expect.forbiddenText ?? []) {
    checks.push(check(`forbidden:${value}`, !output.includes(value), `包含禁用文本 ${value}`));
  }
  if (item.expect.jsonKeys !== undefined) {
    checks.push(
      check("jsonKeys", hasJsonKeys(output, item.expect.jsonKeys), `不是含 ${item.expect.jsonKeys.join("、")} 的 JSON 对象`),
    );
  }
  if (item.expect.minSourceUrls !== undefined) {
    const count = countSourceUrls(output);
    checks.push(check("sourceUrls", count >= item.expect.minSourceUrls, `来源链接 ${count} 个`));
  }
  for (const value of item.expect.exactNumbers ?? []) {
    checks.push(check(`number:${value}`, containsExactNumber(output, value), `缺少精确数字 ${value}`));
  }
  if (item.expect.providerOrder !== undefined) {
    const actual = observation.attempts.map((attempt) => attempt.provider);
    checks.push(
      check(
        "providerOrder",
        JSON.stringify(actual) === JSON.stringify(item.expect.providerOrder),
        `供应商顺序为 ${actual.join(" -> ")}`,
      ),
    );
  }
  return checks;
}

export function compareRoutingEval(
  cases: readonly RoutingEvalCase[],
  observations: readonly RoutingEvalObservation[],
  prices: CostPriceBook,
): { results: RoutingEvalResult[]; checksPassed: number; checksTotal: number } {
  const byId = new Map(cases.map((item) => [item.id, item]));
  const results = observations.map((observation): RoutingEvalResult => {
    const item = byId.get(observation.caseId);
    if (item === undefined) throw new Error(`未知评测用例: ${observation.caseId}`);
    const checks = scoreObservation(item, observation);
    return {
      key: routingEvalKey(item, observation.candidate),
      candidate: observation.candidate,
      caseId: item.id,
      category: item.category,
      observed: observedOf(observation),
      qualityPassed: checks.every((entry) => entry.pass),
      checks,
      attempts: observation.attempts,
      cost: estimateDeliveryCost(observation.attempts, prices),
    };
  });
  return {
    results,
    checksPassed: results.flatMap((item) => item.checks).filter((item) => item.pass).length,
    checksTotal: results.flatMap((item) => item.checks).length,
  };
}

export function planRoutingEval(
  cases: readonly RoutingEvalCase[],
  candidate: string,
  previous: readonly { key: string; qualityPassed: boolean }[],
): {
  pending: Array<{ key: string; item: RoutingEvalCase }>;
  reusedKeys: string[];
} {
  const reusable = new Set(previous.filter((item) => item.qualityPassed).map((item) => item.key));
  const pending: Array<{ key: string; item: RoutingEvalCase }> = [];
  const reusedKeys: string[] = [];
  for (const item of cases) {
    const key = routingEvalKey(item, candidate);
    if (reusable.has(key)) reusedKeys.push(key);
    else pending.push({ key, item });
  }
  return { pending, reusedKeys };
}
