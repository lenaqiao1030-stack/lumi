import type { ModelClient } from "../../agent/types.js";
import type { Lane } from "../../model/index.js";
import type { AgentCase, Category, Kind, Split } from "./cases.js";
import { createCascadeMeter, createCheapLane, type Cascade, type RouteRecord } from "./cascade.js";
import { judgeResearch, type JudgeRecord } from "./judge.js";
import { createLedger, createMeter, type CallRecord, type Ledger, type Meter, type Price } from "./meter.js";
import { describeExpect, RULES_VERSION, scoreChat, scoreResearch, type Score } from "./score.js";
import type { Rescored } from "./rescore.js";
import { EVAL_NUMBER_EVERY_DAYS, runChatTrial, runResearchTrial, type ChatTrial, type Method, type ResearchTrial } from "./trial.js";

/** 一批题怎么跑：并发、重复、花到上限就停。跑到哪算到哪，结果都留着。 */

export interface TrialResult {
  id: string;
  cat: Category;
  /** 第几遍，从 1 开始 */
  round: number;
  /** done 跑完了；request_failed 断线、超时、报错；unrun 到花费上限没跑成 */
  status: "done" | "request_failed" | "unrun";
  say: string;
  want: string;
  score: Score | null;
  detail: ChatTrial | ResearchTrial | null;
  calls: CallRecord[];
  ms: number;
  cost: number;
  searches: number;
  judge?: JudgeRecord;
  route?: RouteRecord;
}

export interface EvalResult {
  version: 1;
  /** 判分规则的版本；没写是第 1 版 */
  rules?: number;
  /** 重判过才有 */
  rescored?: Rescored;
  startedAt: string;
  model: { key: string; name: string; reasoning: string; priceNote: string };
  judge: { key: string; name: string } | null;
  kind: Kind;
  /** 检索用哪种查法；对话没有这一项 */
  method: Method | null;
  split: Split;
  /** 跑的时候 LUMI_NUMBER_EVERY_DAYS 是几；加这个开关以前的结果里没有 */
  numberEveryDays?: number;
  repeat: number;
  maxCost: number;
  spent: number;
  searchPrice: number;
  /** 花到上限，没跑完 */
  stopped: boolean;
  /** 还没定答案、没有跑的题 */
  unanswered: string[];
  /** 先问便宜的、不行换大模型的跑法；pauses 是便宜的连着连不上、停过几次 */
  cascade?: { cheap: string; main: string; pauses: number };
  trials: TrialResult[];
}

export interface Side { client: ModelClient; price: Price }

export interface EvalInput {
  cases: readonly AgentCase[];
  /** 先问便宜的那种跑法里，这是便宜的那个 */
  model: Side;
  cascade?: Cascade & { names: { cheap: string; main: string } };
  judge: Side | null;
  head: Pick<EvalResult, "startedAt" | "model" | "judge" | "kind" | "method" | "split" | "searchPrice">;
  repeat: number;
  maxCost: number;
  concurrency: number;
  timeoutMs: number;
  sleep: (ms: number) => Promise<void>;
  clean: (text: string) => string;
  signal: AbortSignal;
  onDone?: (trial: TrialResult) => void;
}

async function runOne(item: AgentCase, round: number, input: EvalInput, ledger: Ledger, lane: Lane): Promise<TrialResult> {
  const optionsFor = (side: Side) => ({ model: side.client, price: side.price, ledger, timeoutMs: input.timeoutMs, sleep: input.sleep, clean: input.clean });
  const meterFor = (side: Side): Meter => createMeter(optionsFor(side));
  const cascade = input.cascade === undefined ? null : createCascadeMeter(optionsFor(input.model), input.cascade, lane);
  const meter = cascade ?? meterFor(input.model);
  const head = { id: item.id, cat: item.cat, round, want: describeExpect(item), say: item.cat === "research" ? `盯：${item.watch}` : item.turns.join(" → ") };
  let answered: boolean;
  let score: Score;
  let detail: ChatTrial | ResearchTrial;
  let ms: number;
  let searches = 0;
  let judge: JudgeRecord | null = null;
  if (item.cat === "research") {
    const trial = await runResearchTrial(item, meter, input.signal, input.head.method ?? "lean");
    [detail, ms, searches] = [trial, trial.ms, trial.searches];
    answered = trial.run.status === "ok";
    score = scoreResearch(item, trial);
    if (answered && input.judge !== null) judge = await judgeResearch(item, trial, score.outcome === "correct", meterFor(input.judge));
  } else {
    const trial = await runChatTrial(item, meter, input.signal);
    detail = trial;
    ms = trial.turns.reduce((sum, turn) => sum + turn.ms, 0);
    answered = trial.turns.at(-1)?.output != null;
    score = scoreChat(item, trial);
  }
  const { calls } = meter;
  const status = answered ? "done" : meter.capped() || input.signal.aborted ? "unrun" : calls.at(-1)?.ok === false ? "request_failed" : "done";
  if (status === "request_failed") score = { ...score, layer: "request" };
  return { ...head, status, score: status === "unrun" ? null : score, detail, calls, ms, searches, cost: calls.reduce((sum, call) => sum + call.cost, 0), ...(judge === null ? {} : { judge }), ...(cascade === null ? {} : { route: cascade.route() }) };
}

export async function runAgentEval(input: EvalInput): Promise<EvalResult> {
  const ledger = createLedger(input.maxCost);
  const ready = input.cases.filter((item) => item.expect !== null);
  // 同一条的几遍排在一起：中途停下时，跑过的题是完整的
  const queue = ready.flatMap((item) => Array.from({ length: input.repeat }, (_, index) => ({ item, round: index + 1 })));
  const trials: TrialResult[] = [];
  let stopped = false;
  let pauses = 0;
  const cheapLane = createCheapLane(() => {
    pauses += 1;
  });
  let next = 0;
  const lane = async (): Promise<void> => {
    while (!stopped && !input.signal.aborted) {
      const job = queue[next];
      if (job === undefined) return;
      if (!ledger.room()) {
        stopped = true;
        return;
      }
      next += 1;
      const trial = await runOne(job.item, job.round, input, ledger, cheapLane);
      if (trial.status === "unrun") stopped = true;
      trials.push(trial);
      input.onDone?.(trial);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, input.concurrency) }, lane));
  for (const job of queue.slice(next)) {
    trials.push({ id: job.item.id, cat: job.item.cat, round: job.round, status: "unrun", say: "", want: "", score: null, detail: null, calls: [], ms: 0, cost: 0, searches: 0 });
  }
  const place = new Map(ready.map((item, index) => [item.id, index]));
  trials.sort((left, right) => (place.get(left.id) ?? 0) - (place.get(right.id) ?? 0) || left.round - right.round);
  return {
    version: 1, rules: RULES_VERSION, ...input.head, numberEveryDays: EVAL_NUMBER_EVERY_DAYS, repeat: input.repeat, maxCost: input.maxCost, spent: ledger.spent(),
    stopped: trials.some((trial) => trial.status === "unrun"), unanswered: input.cases.filter((item) => item.expect === null).map((item) => item.id), trials,
    ...(input.cascade === undefined ? {} : { cascade: { ...input.cascade.names, pauses } }),
  };
}
