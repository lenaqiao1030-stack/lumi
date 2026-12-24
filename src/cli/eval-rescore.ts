import { basename, resolve } from "node:path";
import { z } from "zod";
import { CASE_FILES, parseCases } from "../eval/agent/cases.js";
import { formatReport } from "../eval/agent/report.js";
import { rescore } from "../eval/agent/rescore.js";
import { RULES_VERSION } from "../eval/agent/score.js";
import type { EvalResult } from "../eval/agent/run.js";
import type { CliDeps } from "./run.js";

export const EVAL_RESCORE_USAGE = [
  "pnpm lumi eval-rescore <结果文件> [--out evals/results]",
  "  不调用模型，拿存下来的输出按现在的规则重新判，出新报告，列出和原来判得不一样的。原来的文件不动。",
].join("\n");

const resultSchema = z.looseObject({
  version: z.literal(1), rules: z.number().int().optional(), kind: z.enum(["chat", "research"]), method: z.enum(["lean", "steps"]).nullable(), split: z.enum(["dev", "holdout"]),
  startedAt: z.string(), repeat: z.number(), spent: z.number(), maxCost: z.number(), searchPrice: z.number(), unanswered: z.array(z.string()),
  model: z.looseObject({ name: z.string(), reasoning: z.string(), priceNote: z.string() }), judge: z.looseObject({ name: z.string() }).nullable(),
  cascade: z.looseObject({ cheap: z.string(), main: z.string(), pauses: z.number() }).optional(),
  trials: z.array(z.looseObject({
    id: z.string(), cat: z.string(), round: z.number(), status: z.enum(["done", "request_failed", "unrun"]), say: z.string(), ms: z.number(), cost: z.number(), searches: z.number(), calls: z.array(z.looseObject({ ok: z.boolean() })),
    route: z.looseObject({ asked: z.number(), escalated: z.array(z.string()), publicCost: z.number() }).optional(),
    score: z.looseObject({ outcome: z.string(), problems: z.array(z.string()), guards: z.array(z.looseObject({ kind: z.string(), text: z.string() })), review: z.array(z.string()) }).nullable(),
  })),
});

export function runEvalRescore(argv: readonly string[], deps: CliDeps): number {
  const fail = (message: string): number => {
    deps.stderr(`${message}\n\n${EVAL_RESCORE_USAGE}\n`);
    return 2;
  };
  const [path, flag, out = "evals/results"] = argv;
  if (path === undefined || path.startsWith("--") || (flag !== undefined && (flag !== "--out" || argv.length !== 3))) return fail("要给一份结果文件");
  const saved = deps.readFile?.(path) ?? null;
  if (saved === null) return fail(`文件不存在：${path}`);
  let old: EvalResult;
  try {
    old = resultSchema.parse(JSON.parse(saved)) as unknown as EvalResult;
  } catch {
    return fail(`不是评测的结果文件：${path}`);
  }
  const book = deps.readFile?.(CASE_FILES[old.kind]) ?? null;
  if (book === null) return fail(`文件不存在：${CASE_FILES[old.kind]}`);
  const result = rescore(old, parseCases(old.kind, book));
  const report = formatReport(result);
  const target = `${out}/${basename(path, ".json").replace(/-rules\d+$/, "")}-rules${String(RULES_VERSION)}`;
  if (resolve(`${target}.json`) === resolve(path)) return fail("新报告会盖掉这份结果，换一个 --out");
  deps.writeFile?.(`${target}.json`, `${JSON.stringify(result, null, 1)}\n`);
  deps.writeFile?.(`${target}.md`, report);
  deps.stdout(`${report}\n结果文件：${target}.json\n`);
  return 0;
}
