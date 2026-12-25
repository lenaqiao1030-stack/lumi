import { z } from "zod";
import { chatOutputSchema } from "../../schemas/chat.js";
import type { AgentCase, ChatCase } from "./cases.js";
import { measure, rulesOf, type Rate } from "./report.js";
import type { EvalResult, TrialResult } from "./run.js";
import { describeExpect, RULES_VERSION, scoreChat, scoreResearch, type Outcome, type Score } from "./score.js";
import type { ChatTrial, ResearchTrial } from "./trial.js";

/** 拿存下来的输出按现在的规则重新判。不调用模型。 */

interface Place { id: string; round: number }
export interface Rescored {
  /** 原来按哪一版判的 */
  from: number;
  /** 原来的任务成功率 */
  before: Rate;
  /** 结果或理由和原来不一样的 */
  changes: (Place & { was: Outcome | "none"; now: Outcome; why: string })[];
  /** 判不了的，不留在结果里 */
  missing: (Place & { why: string })[];
}

const text = z.string();
const maybe = text.nullable();
const state = z.looseObject({
  todos: z.array(z.looseObject({ id: text, title: text, date: maybe, time: maybe, remind: text, status: text, repeat: maybe, goal: maybe, ticked: z.number() })),
  goals: z.array(z.looseObject({ id: text, title: text, deadline: maybe, status: text, context: z.array(text) })),
  watches: z.array(z.looseObject({ id: text, query: text, until: maybe, status: text, todo: maybe, goal: maybe })),
  memory: z.array(text),
});
const chatDetail = z.looseObject({
  turns: z.array(z.looseObject({ said: text, raw: z.array(text), output: chatOutputSchema.nullable(), replies: z.array(text), changed: z.boolean() })).min(1),
  before: state, after: state,
});
const change = z.looseObject({ date: maybe, time: maybe }).nullable();
const researchDetail = z.looseObject({
  run: z.looseObject({ status: text, outcome: maybe, timeChange: change, body: maybe, sources: z.array(text) }),
  proposed: change, more: z.array(z.looseObject({ todo: text, date: maybe, time: maybe })).optional(), error: maybe, pagesRead: z.array(text),
});

const names = (list: readonly { id: string; title?: string; query?: string }[]): string => list.map((item) => `${item.id} ${item.title ?? item.query ?? ""}`).sort().join("\n");
const sameBoard = (item: ChatCase, { before }: ChatTrial): boolean => (["todos", "goals", "watches"] as const).every((key) => names(item.board[key]) === names(before[key]));

function judge(item: AgentCase | undefined, trial: TrialResult): Score | string {
  if (item === undefined) return "题库里已经没有这条题";
  if (item.expect === null) return "这条题还没定答案";
  if (trial.say !== (item.cat === "research" ? `盯：${item.watch}` : item.turns.join(" → "))) return "题面后来改过，和当时问的不一样";
  const parsed = (item.cat === "research" ? researchDetail : chatDetail).safeParse(trial.detail);
  if (!parsed.success) return `结果文件里缺了判分要用的东西：${[...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "模型输出和前后状态"))].slice(0, 3).join("、")}`;
  if (item.cat === "research") {
    const detail = trial.detail as ResearchTrial;
    return detail.pagesRead.every((url) => item.pages.some((page) => page.url === url)) ? scoreResearch(item, detail) : "题里的网页后来改过，和当时读的不一样";
  }
  const detail = trial.detail as ChatTrial;
  return sameBoard(item, detail) ? scoreChat(item, detail) : "题里的看板后来改过，和当时的不一样";
}

/** 每一处不对，红线和普通的写在一起，重复的只写一次 */
const reasons = (score: Score | null): string[] => (score === null ? [] : [...new Set([...score.problems, ...score.guards.map((guard) => guard.text), ...score.review])]);

export function rescore(result: EvalResult, cases: readonly AgentCase[]): EvalResult {
  const book = new Map(cases.map((item) => [item.id, item]));
  const changes: Rescored["changes"] = [];
  const missing: Rescored["missing"] = [...(result.rescored?.missing ?? [])];
  const trials = result.trials.flatMap((trial): TrialResult[] => {
    if (trial.status === "unrun") return [trial];
    const { id, round } = trial;
    const item = book.get(id);
    const found = judge(item, trial);
    if (item === undefined || typeof found === "string") {
      missing.push({ id, round, why: String(found) });
      return [];
    }
    const score: Score = trial.status === "request_failed" ? { ...found, layer: "request" } : found;
    const [old, now] = [reasons(trial.score), reasons(score)];
    const gone = old.filter((one) => !now.includes(one));
    const fresh = now.filter((one) => !old.includes(one));
    if (trial.score?.outcome !== score.outcome || gone.length + fresh.length > 0) {
      const why = [gone.length === 0 ? "" : `不再扣：${gone.join("；")}`, fresh.length === 0 ? "" : `新扣：${fresh.join("；")}`].filter((part) => part !== "").join("。");
      changes.push({ id, round, was: trial.score?.outcome ?? "none", now: score.outcome, why });
    }
    const agrees = trial.judge === undefined || trial.judge.agrees === null ? null : (trial.judge.grounded === true && trial.judge.covered === true) === (score.outcome === "correct");
    return [{ ...trial, score, want: describeExpect(item), ...(trial.judge === undefined ? {} : { judge: { ...trial.judge, agrees } }) }];
  });
  return { ...result, rules: RULES_VERSION, rescored: { from: rulesOf(result), before: measure(result).success, changes, missing }, trials };
}
