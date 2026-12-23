import type { Goal, Material, Run, Suggestion, Todo, Watch } from "../schemas/index.js";
import { demoReport } from "./news.js";
import type { DemoData } from "./state.js";
import { addDays, pageByUrl, URLS } from "./web.js";

/**
 * 演示开场就有的内容:周一早上 8 点,Lumi 已经替你跑了三天。
 * 日期固定,早报里的真实新闻才和「今天」对得上。人物、大会、分享和评审数据都是模拟的。
 */

/** 周一 */
export const STORY_DAY = "2026-12-21";
export const QUERY = {
  signup: "AI 开发者大会 报名页",
  talk: "线上分享的活动页",
  rivals: "竞品更新：AI 助手的记忆功能",
  cited: "评审引用的数据",
} as const;
export const IDS = {
  goal: "g_memory000001",
  signup: "t_signup000001",
  review: "t_review000001",
  talk: "t_sharing00001",
  interview: "t_interview001",
  draft: "t_draft0000001",
  cited: "w_cited0000001",
  list: "m_list00000001",
  survey: "m_survey000001",
} as const;
export const SEED_RULES = JSON.stringify({ watch: { checkAt: "20:00" }, overdue: { at: "08:00" } });

const USER = "me";
const DAY = 86_400_000;

/** 上海时间,全年 +08:00 */
function at(date: string, time: string): string {
  return new Date(`${date}T${time}:00+08:00`).toISOString();
}

function source(url: string, id = "s1"): { id: string; url: string; title: string } {
  return { id, url, title: pageByUrl(url)?.title ?? url };
}

export function seedDemo(realNow: Date): DemoData {
  const day = (offset: number): string => addDays(STORY_DAY, offset);
  const opened = new Date(at(STORY_DAY, "08:00")).getTime() + 30_000;
  const made = at(day(-4), "10:00");
  const today = at(STORY_DAY, "08:00");

  const todo = (id: string, title: string, date: string, time: string | null, goalId: string | null, order: number): Todo => ({
    id, userId: USER, title, kind: "once", date, time, remind: "none", repeat: null, repeatLog: null, goalId, order,
    status: "open", doneAt: null, deletedAt: null, lastTouchedAt: made, trimAsked: false, sourceMessageId: null, createdAt: made,
  });
  const goal: Goal = {
    id: IDS.goal, userId: USER, title: "给 AI 助手加上记忆功能", deadline: null, status: "active",
    context: [{ id: "k_worry0000001", label: "用户担心", text: "它记错了改不掉", sourceMessageId: null, updatedAt: made }],
    endedAt: null, sourceMessageId: null, createdAt: made,
  };
  const watch = (id: string, query: string, link: { todoId?: string; goalId?: string }): Watch => ({
    id, userId: USER, query, source: link.todoId === undefined ? "explicit" : "with_todo", todoId: link.todoId ?? null, goalId: link.goalId ?? null,
    reason: null, until: null, nextCheckAt: at(STORY_DAY, "20:00"), status: "active", endReason: null, endedAt: null, createdAt: made,
  });
  const watches = [
    watch("w_signup000001", QUERY.signup, { todoId: IDS.signup }),
    watch("w_sharing00001", QUERY.talk, { todoId: IDS.talk }),
    watch("w_rivals000001", QUERY.rivals, { goalId: IDS.goal }),
    watch(IDS.cited, QUERY.cited, { goalId: IDS.goal }),
  ];

  // 过去三天,每天 20:00 各查一次;周日那次发现两件事
  const runs: Run[] = [-3, -2, -1].flatMap((offset) =>
    watches.map((item, index): Run => {
      const when = at(day(offset), "20:00");
      const base = { id: `r_past${String(-offset)}${String(index)}000000`, userId: USER, watchId: item.id, scheduledFor: when, status: "ok" as const, retryOf: null, jobId: null, createdAt: when };
      if (offset === -1 && index === 0) {
        return { ...base, outcome: "relevant", timeChange: { date: day(2), time: null }, body: "演示设定（模拟）：报名截止提前两天[s1]", sources: [source(URLS.signup)] };
      }
      if (offset === -1 && index === 1) {
        return { ...base, outcome: "relevant", timeChange: { date: day(3), time: "14:00" }, body: "演示设定（模拟）：分享改到周四 14:00，会后有回放[s1]", sources: [source(URLS.talk)] };
      }
      return { ...base, outcome: "no_change", timeChange: null, body: null, sources: [] };
    }),
  );

  const card = (id: string, fields: Partial<Suggestion> & Pick<Suggestion, "kind" | "headline">): Suggestion => ({
    id, userId: USER, todoId: null, goalId: null, materialId: null, runId: null, proposedDate: null, proposedTime: null,
    status: "shown", queuedFor: null, resolution: null, createdAt: at(day(-1), "20:00"), shownAt: today, resolvedAt: null, ...fields,
  });
  const suggestions = [
    card("s_signup000001", { kind: "time_change", todoId: IDS.signup, runId: "r_past10000000", headline: "报名截止提前两天", proposedDate: day(2) }),
    card("s_sharing00001", { kind: "time_change", todoId: IDS.talk, runId: "r_past11000000", headline: "线上分享改了时间，会后有回放", proposedDate: day(3), proposedTime: "14:00" }),
    card("s_interview001", { kind: "overdue", todoId: IDS.interview, headline: "整理用户访谈", proposedDate: STORY_DAY, createdAt: today }),
    card("s_list00000001", { kind: "ready", goalId: IDS.goal, materialId: IDS.list, headline: "清单整理好了" }),
  ];

  const brief = (id: string, todoId: string, title: string, text: string, url: string, questions: string[] = []): Material => ({
    id, userId: USER, todoId, goalId: null, type: "brief", title,
    content: { type: "brief", recent: [{ text, sourceIds: ["s1"], needsDecision: false }], questions: questions.map((item) => ({ text: item })) },
    sources: [source(url)], updatedAt: at(day(-1), "20:00"), createdAt: at(day(-3), "20:00"),
  });
  const materials: Material[] = [
    {
      id: IDS.list, userId: USER, todoId: null, goalId: IDS.goal, type: "list", title: "记忆纠错清单",
      content: {
        type: "list",
        items: [
          { title: "记什么、什么时候整理", meta: "Anthropic · 智能体记忆的组成", sourceId: "s1" },
          { title: "信息变了，旧记忆要跟着更新", meta: "LongMemEval · 五项考题之一", sourceId: "s2" },
          { title: "删一条之前，看还有没有别的依据", meta: "论文 · 比较了三个开源记忆系统", sourceId: "s3" },
        ],
      },
      sources: [source(URLS.agentMemory), source(URLS.longMemEval, "s2"), source(URLS.revocation, "s3")],
      updatedAt: at(day(-1), "20:00"), createdAt: at(day(-1), "20:00"),
    },
    brief("m_signup000001", IDS.signup, "AI 开发者大会", "演示设定（模拟）：报名截止提前两天", URLS.signup),
    brief("m_sharing00001", IDS.talk, "线上分享", "演示设定（模拟）：会后有回放", URLS.talk),
    brief(IDS.survey, IDS.review, "评审要引用的数据", "演示设定（模拟）：62% 的用户说，记错了不知道去哪改", URLS.survey, ["记错了，用户从哪里改", "哪些事要先问过用户再记"]),
  ];

  return {
    start: STORY_DAY,
    data: {
      goals: { version: 1, items: [goal] },
      todos: {
        version: 1,
        items: [
          todo(IDS.signup, "报名 AI 开发者大会", day(4), null, null, 1),
          todo(IDS.review, "记忆方案评审", day(3), "14:00", IDS.goal, 2),
          todo(IDS.talk, "看线上分享", day(2), null, null, 3),
          todo(IDS.interview, "整理用户访谈", day(-1), null, IDS.goal, 4),
          todo(IDS.draft, "写方案初稿", STORY_DAY, null, null, 5),
        ],
      },
      watches: { version: 1, items: watches },
      runs: { version: 1, items: runs },
      materials: { version: 1, items: materials },
      suggestions: { version: 1, items: suggestions },
      briefings: {
        version: 1,
        items: [{ id: `b_${STORY_DAY}_demo`, userId: USER, date: STORY_DAY, reportId: `${STORY_DAY}-ai`, digestNoticeIds: [], askNoticeIds: [], createdAt: today }],
      },
      clock: { version: 1, offsetMs: opened - realNow.getTime() },
    },
    reports: [demoReport(STORY_DAY)],
    checks: watches.map((item) => [item.query, 3]),
    moved: [QUERY.signup],
    story: { topics: ["智能体", "记忆"], source: "open", asked: [] },
  };
}

/** 从演示时钟的现在,跳到评审那天 15:30 要走多少毫秒;已经过了就是 0 */
export function untilAfterReview(now: Date): number {
  const target = new Date(at(addDays(STORY_DAY, 3), "15:30")).getTime();
  const left = target - now.getTime();
  return left > 0 && left < DAY ? left : 0;
}
