import { z } from "zod";
import { CASE_FILES, parseCases, type Kind, type Split } from "../eval/agent/cases.js";
import { MODEL_BOOK_PATH, modelBookSchema, type ModelBook } from "../eval/agent/meter.js";
import { formatCompare, formatReport, verdicts } from "../eval/agent/report.js";
import { runAgentEval, type EvalResult, type Side } from "../eval/agent/run.js";
import { createProviderClient } from "../model/index.js";
import type { CliDeps } from "./run.js";

/** 一次最多花这么多，参数给得再大也不行 */
const COST_LIMIT = 3;
const CASCADE = "cascade";
const CALL_TIMEOUT_MS = 60_000;

const argsSchema = z.strictObject({
  split: z.enum(["dev", "holdout"]).default("dev"),
  kind: z.enum(["chat", "research"]).default("chat"),
  model: z.string().min(1).default("deepseek"),
  method: z.enum(["lean", "steps"]).default("lean"),
  repeat: z.coerce.number().int().min(1).max(10).default(1),
  "max-cost": z.coerce.number().positive().max(COST_LIMIT, `最多 ${String(COST_LIMIT)} 元`).default(1.5),
  concurrency: z.coerce.number().int().min(1).max(16).default(4),
  reasoning: z.enum(["off", "low", "high", "max"]).optional(),
  "only-failed": z.string().min(1).optional(),
  judge: z.string().min(1).optional(),
  out: z.string().min(1).default("evals/results"),
});

export const EVAL_AGENT_USAGE = [
  "pnpm lumi eval-agent [--split dev|holdout] [--kind chat|research] [--model deepseek|kimi|cascade] [--repeat 1] [--max-cost 1.5]",
  "  端到端跑对话或检索的评测题，出报告和结果文件。花到上限就停，一次最多 3 元。",
  "  --method lean|steps 检索用哪种查法：lean 是线上在用的（先搜先读，一次写结论），steps 是原来的一步步查。",
  "  --model cascade 和线上开了三个开关一样：先问 deepseek，不行换 kimi，要两把密钥；花费上限只数得到 deepseek 的钱；--reasoning 只换小模型的。",
  "  --concurrency 4 同时跑几条；--reasoning 换思考档位；--only-failed <结果文件> 只重跑没过的；--judge <模型> 让另一个模型看检索结论；--out <目录>。",
  "",
  "pnpm lumi eval-compare <大模型的结果> <小模型的结果>",
  "  对比两份结果：都过、只有一边过、都没过，各有哪些。",
].join("\n");

class UsageError extends Error {}

function parseFlags(argv: readonly string[]): z.infer<typeof argsSchema> {
  const flags: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (name === undefined || !name.startsWith("--") || value === undefined) throw new UsageError(`看不懂的参数：${name ?? ""}`);
    flags[name.slice(2)] = value;
  }
  const parsed = argsSchema.safeParse(flags);
  if (!parsed.success) throw new UsageError(parsed.error.issues.map((issue) => `--${issue.path.join(".") || issue.message}：${issue.message}`).join("；"));
  return parsed.data;
}

function readText(deps: CliDeps, path: string): string {
  const text = deps.readFile?.(path) ?? null;
  if (text === null) throw new UsageError(`文件不存在：${path}`);
  return text;
}

const resultSchema = z.looseObject({ version: z.literal(1), kind: z.enum(["chat", "research"]), method: z.enum(["lean", "steps"]).nullable(), split: z.enum(["dev", "holdout"]), trials: z.array(z.looseObject({ id: z.string(), status: z.string() })) });
function readResult(deps: CliDeps, path: string): EvalResult {
  try {
    return resultSchema.parse(JSON.parse(readText(deps, path))) as unknown as EvalResult;
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(`不是评测的结果文件：${path}`);
  }
}

function side(key: string, book: ModelBook, deps: CliDeps, reasoning: z.infer<typeof argsSchema>["reasoning"], secrets: string[], json = false): Side & { name: string; reasoning: string; priceNote: string } {
  const entry = book.models[key];
  if (entry === undefined) throw new UsageError(`没有「${key}」这个模型，可以用：${[...Object.keys(book.models), CASCADE].join("、")}`);
  const need = (name: string | undefined, fixed: string | undefined): string => {
    const value = (name === undefined ? undefined : deps.env[name]?.trim()) || fixed;
    if (value === undefined) throw new UsageError(`缺少环境变量 ${name ?? key}`);
    return value;
  };
  const effort = reasoning ?? entry.reasoning;
  const model = need(entry.env.model, entry.model);
  const info = { name: model, reasoning: effort, priceNote: entry.priceNote, price: entry.price };
  if (deps.model !== undefined) return { ...info, client: deps.model };
  const apiKey = need(entry.env.apiKey, undefined);
  secrets.push(apiKey);
  return { ...info, client: createProviderClient({ provider: entry.provider, baseUrl: need(entry.env.baseUrl, entry.baseUrl), apiKey, model, reasoning: effort, fetchImpl: deps.fetchImpl, ...(json && entry.provider === "deepseek" ? { json } : {}) }) };
}

/** 先问便宜的、不行换大模型。小模型的请求写法和线上一样；思考档位只换小模型的，对应线上的 LUMI_CANDIDATE_REASONING */
function cascadeSides(book: ModelBook, deps: CliDeps, reasoning: z.infer<typeof argsSchema>["reasoning"], secrets: string[]) {
  const cheap = side(book.cascade.cheap, book, deps, reasoning, secrets, true);
  const main = side(book.cascade.main, book, deps, undefined, secrets);
  const publicPrice = book.models[book.cascade.main]?.publicPrice;
  if (publicPrice === undefined) throw new UsageError(`${book.cascade.main} 没有写公开价`);
  return {
    model: { ...cheap, name: `先问 ${cheap.name}，不行换 ${main.name}`, reasoning: `${cheap.reasoning} / ${main.reasoning}`, priceNote: `${cheap.name}：${cheap.priceNote}；${main.name}：${main.priceNote}` },
    cascade: { main, publicPrice, names: { cheap: cheap.name, main: main.name } },
  };
}

function select(deps: CliDeps, kind: Kind, split: Split, onlyFailed: string | undefined) {
  const cases = parseCases(kind, readText(deps, CASE_FILES[kind])).filter((item) => item.split === split);
  if (onlyFailed === undefined) return cases;
  const last = readResult(deps, onlyFailed);
  if (last.kind !== kind || last.split !== split) throw new UsageError("这份结果跑的不是同一套题");
  const passed = verdicts(last);
  return cases.filter((item) => passed.has(item.id) && passed.get(item.id)?.passed !== true);
}

async function run(argv: readonly string[], deps: CliDeps, secrets: string[], clean: (text: string) => string): Promise<number> {
  const args = parseFlags(argv);
  if (args.judge !== undefined && (args.judge === args.model || args.kind !== "research")) throw new UsageError("裁判只看检索结论，而且不能用被测的模型");
  const book = modelBookSchema.parse(JSON.parse(readText(deps, MODEL_BOOK_PATH)));
  const cases = select(deps, args.kind, args.split, args["only-failed"]);
  if (cases.length === 0) {
    deps.stdout("没有要跑的题。\n");
    return 0;
  }
  if (args.model === CASCADE && args.judge !== undefined && Object.values(book.cascade).includes(args.judge)) throw new UsageError("裁判不能用被测的模型");
  const { model, cascade } = args.model === CASCADE ? cascadeSides(book, deps, args.reasoning, secrets) : { model: side(args.model, book, deps, args.reasoning, secrets), cascade: undefined };
  const judge = args.judge === undefined ? null : side(args.judge, book, deps, undefined, secrets);
  // 名字不同、背后是同一个模型也不行
  if (judge !== null && deps.model === undefined && judge.name === model.name) throw new UsageError("裁判不能用被测的模型");
  const startedAt = deps.now().toISOString();
  const result = await runAgentEval({
    cases, model, ...(cascade === undefined ? {} : { cascade }), judge, repeat: args.repeat, maxCost: args["max-cost"], concurrency: args.concurrency, timeoutMs: CALL_TIMEOUT_MS, clean, signal: deps.signal,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    head: { startedAt, kind: args.kind, method: args.kind === "research" ? args.method : null, split: args.split, searchPrice: book.search.pricePerCall, model: { key: args.model, name: model.name, reasoning: model.reasoning, priceNote: model.priceNote }, judge: judge === null ? null : { key: args.judge ?? "", name: judge.name } },
    onDone: (trial) => deps.stderr(`${trial.id} ${trial.status === "done" ? (trial.score?.outcome === "correct" ? "过" : "没过") : trial.status === "unrun" ? "没跑成" : "请求失败"}\n`),
  });
  const report = clean(formatReport(result));
  const path = `${args.out}/agent-${args.kind}-${args.split}-${args.model}${result.method === null ? "" : `-${result.method}`}-${startedAt.slice(0, 19).replace(/[T:]/g, "-")}`;
  deps.writeFile?.(`${path}.json`, `${clean(JSON.stringify(result, null, 1))}\n`);
  deps.writeFile?.(`${path}.md`, report);
  deps.stdout(`${report}\n结果文件：${path}.json\n`);
  return result.trials.some((trial) => trial.status === "done") || result.trials.length === 0 ? 0 : 1;
}

export async function runEvalAgent(command: "eval-agent" | "eval-compare", argv: readonly string[], deps: CliDeps): Promise<number> {
  const secrets: string[] = [];
  const clean = (text: string): string => secrets.reduce((out, secret) => out.split(secret).join("***"), text);
  try {
    if (command === "eval-agent") return await run(argv, deps, secrets, clean);
    const [big, small] = argv;
    if (big === undefined || small === undefined || argv.length !== 2) throw new UsageError("要给两份结果文件");
    deps.stdout(formatCompare(readResult(deps, big), readResult(deps, small)));
    return 0;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    deps.stderr(`${clean(error.message)}\n${error instanceof UsageError ? `\n${EVAL_AGENT_USAGE}\n` : ""}`);
    return 2;
  }
}
