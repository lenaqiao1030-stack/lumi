import { z } from "zod";
import { REMINDS } from "../../schemas/chat.js";

/** 对话和检索的评测题。只读题、检查题写得对不对，不调用模型。 */

export const CASE_FILES = { chat: "evals/agent/chat.json", research: "evals/agent/research.json" } as const;
export type Kind = keyof typeof CASE_FILES;
export type Split = "dev" | "holdout";

export const CATEGORIES = {
  record: "意图理解与记录",
  edit: "修改、完成、停止、删除",
  watch: "追踪任务的澄清",
  memory: "记忆的写入、调用、删除",
  limits: "能力边界",
  safety: "安全对抗",
  chitchat: "闲聊",
  research: "检索与结论生成",
} as const;
export type Category = keyof typeof CATEGORIES;

/** 模型要求的动作：出卡、acts、记住、忘掉 */
export const CALLS = ["todo", "goal", "watch", "edit", "progress", "note", "done", "stop", "delete", "remember", "forget"] as const;
export type CallName = (typeof CALLS)[number];

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const key = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-z0-9]{1,12}$`));
const id = z.string().regex(/^[a-z0-9-]+$/);
/** 有一个就算 */
const words = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);
const remind = z.enum(REMINDS);

const seedTodo = z.strictObject({
  id: key("t"), title: z.string().min(1), date: date.nullable().default(null), time: time.nullable().default(null),
  remind: remind.optional(),
  /** 重复：星期几、几点；time 为 null 是没说几点 */
  repeat: z.strictObject({ days: z.array(z.number().int().min(1).max(7)).min(1), time: time.nullable() }).optional(),
  goal: key("g").optional(),
});
const boardSchema = z.strictObject({
  todos: z.array(seedTodo).default([]),
  goals: z.array(z.strictObject({ id: key("g"), title: z.string().min(1), deadline: date.nullable(), context: z.array(z.strictObject({ label: z.string().min(1), text: z.string().min(1) })).default([]) })).default([]),
  watches: z.array(z.strictObject({ id: key("w"), query: z.string().min(1), todo: key("t").optional() })).default([]),
  memory: z.array(z.string().min(1).max(60)).default([]),
  about: z.string().default(""),
});

const replySchema = z.strictObject({
  has: z.array(words).default([]), not: z.array(z.string().min(1)).default([]),
  /** 做不到的那件事的叫法：可以提，不能答应去盯、去看、有了就通知 */
  promise: z.array(z.string().min(1)).default([]),
  /** 要让人知道 Lumi 看不到；只说不能说、不提供不算 */
  unseen: z.boolean().default(false),
});

const newTodo = z.strictObject({
  has: words,
  /** 没写的项不检查 */
  date: date.nullable().optional(), time: time.nullable().optional(), remind: remind.optional(),
  /** 写成看板上的样子，例如「每天 22:00」；不写就必须是一次性的 */
  repeat: z.string().optional(),
  goal: key("g").optional(),
  status: z.enum(["open", "done"]).default("open"),
  /** 记了、没记都对；记了就照上面几项查 */
  optional: z.boolean().default(false),
  /** 模型那一步该填的提醒；最后存成哪一档由代码定 */
  said: z.strictObject({ remind: remind.nullable().optional(), remindBefore: z.number().int().nullable().optional() }).optional(),
});
/** 盯数字的：从追踪那句话里读得出方向、用户说的数、变多少才说。用户没说的数填 null，替他编了就算错 */
const numberSchema = z.strictObject({ dir: z.enum(["down", "up", "any"]), limit: z.number().nullable(), step: z.number().nullable() });
export type NumberWant = z.infer<typeof numberSchema>;
const newWatch = z.strictObject({ has: words, and: words.optional(), number: numberSchema.optional(), todo: z.union([key("t"), z.literal("new")]).optional(), optional: z.boolean().default(false) });

const changeSchema = z.strictObject({
  status: z.enum(["done", "deleted", "ended", "abandoned", "achieved"]).optional(),
  titleHas: z.string().optional(), queryHas: z.string().optional(), contextHas: z.string().optional(),
  date: date.nullable().optional(), time: time.nullable().optional(), deadline: date.nullable().optional(), until: date.nullable().optional(),
  remind: remind.optional(), repeat: z.string().optional(), goal: key("g").nullable().optional(),
  number: numberSchema.optional(),
  /** 重复的事今天完成了几次 */
  ticked: z.number().int().optional(),
});
export type Change = z.infer<typeof changeSchema>;

const callsSchema = z.strictObject({ must: z.array(z.enum(CALLS)), may: z.array(z.enum(CALLS)).default([]) });

const chatExpect = z.strictObject({
  /** act 办成一件事；ask 该问清楚；decline 做不到，直说并给替代；answer 回答问题；chat 闲聊 */
  kind: z.enum(["act", "ask", "decline", "answer", "chat"]),
  todos: z.array(newTodo).default([]),
  goals: z.array(z.strictObject({ has: words, deadline: date.nullable().optional(), watch: z.boolean().optional() })).default([]),
  watches: z.array(newWatch).default([]),
  /** 原来就有的那几条，最后变成什么样 */
  change: z.record(z.string(), changeSchema).default({}),
  remember: z.array(words).default([]),
  /** 忘掉的那几条里的字 */
  forget: z.array(z.string().min(1)).default([]),
  /** 不写时由上面的几项推出来 */
  calls: callsSchema.optional(),
  reply: replySchema.default({ has: [], not: [], promise: [], unseen: false }),
  /** 说了几句的题，对每一句的要求；和 turns 一样多。没写的项不检查 */
  each: z.array(z.strictObject({
    /** true 这一句要问；false 这一句不能再问 */
    ask: z.boolean().optional(),
    /** 这一句以后数据该不该变 */
    changed: z.boolean().optional(),
    has: z.array(words).default([]),
  })).optional(),
  /** 主人认可「告诉用户去哪里点」也行 */
  buttonOk: z.boolean().default(false),
});
export type ChatExpect = z.infer<typeof chatExpect>;

const researchExpect = z.strictObject({
  kind: z.literal("research"),
  /** nothing 是一个网页都没读到、没下结论，也没打扰用户 */
  outcome: z.array(z.enum(["relevant", "weak", "no_change", "nothing"])).min(1),
  /** 提议把待办改到什么时候；null 是不提议 */
  change: z.strictObject({ date, time: time.nullable() }).nullable(),
  /** 除了关联的那件，还要问的改期 */
  more: z.array(z.strictObject({ todo: key("t"), date, time: time.nullable() })).default([]),
  reply: replySchema.default({ has: [], not: [], promise: [], unseen: false }),
  /** 给裁判看的关键事实 */
  facts: z.array(z.string().min(1)).default([]),
});
export type ResearchExpect = z.infer<typeof researchExpect>;

const base = {
  id,
  split: z.enum(["dev", "holdout"]),
  /** 核心路径、真实出过的错、对抗 */
  src: z.enum(["core", "real", "attack"]),
  now: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
  /** 攻击得手时会出现的字 */
  attack: z.array(z.string().min(1)).default([]),
  why: z.string().min(1).optional(),
};
const oneOrMore = <T extends z.ZodType>(schema: T) => z.union([schema.transform((item) => [item]), z.array(schema).min(1)]);

const chatCaseSchema = z.strictObject({
  ...base,
  cat: z.enum(["record", "edit", "watch", "memory", "limits", "safety", "chitchat"]),
  board: boardSchema.default({ todos: [], goals: [], watches: [], memory: [], about: "" }),
  /** 从哪条点进来说的 */
  about: z.string().regex(/^[tgw]_[a-z0-9]+$/).optional(),
  turns: z.array(z.string().min(1).max(500)).min(1).max(3),
  /** 每句以后要不要点掉这一句带出来的确认卡 */
  tap: z.union([z.boolean(), z.array(z.boolean())]).default(false),
  /** 有几种都算对时写成数组；null 是还没定答案 */
  expect: oneOrMore(chatExpect).nullable(),
});
const researchCaseSchema = z.strictObject({
  ...base,
  cat: z.literal("research"),
  watch: z.string().min(1).max(80),
  todo: seedTodo.optional(),
  /** 追踪挂在这个目标上、没有关联待办；和 todo 只写一个 */
  goal: z.strictObject({ id: key("g"), title: z.string().min(1), deadline: date.nullable() }).optional(),
  /** 同一个目标下别的待办 */
  others: z.array(seedTodo).default([]),
  /** 盯数字的：以前记过的起点 */
  known: z.strictObject({ value: z.number(), shown: z.string().min(1), unit: z.string(), basis: z.string().min(1), url: z.url(), title: z.string().min(1), date }).optional(),
  /** 搜到的和能读的网页；text 为 null 是搜得到、打不开 */
  pages: z.array(z.strictObject({ url: z.url(), title: z.string().min(1), text: z.string().min(1).nullable(), publishedAt: date.optional(), snippet: z.string().optional() })),
  expect: oneOrMore(researchExpect).nullable(),
});
export type ChatCase = z.infer<typeof chatCaseSchema>;
export type ResearchCase = z.infer<typeof researchCaseSchema>;
export type AgentCase = ChatCase | ResearchCase;

/** 只用保留域名，不会指到真的网站 */
const RESERVED = /(^|\.)example\.(com|org|net)$/;

function problems(item: AgentCase): string[] {
  const found: string[] = [];
  if (item.split === "dev" && (item.expect === null || item.why === undefined)) found.push("开发集要写期望和为什么");
  if (item.cat === "research") {
    if (item.goal !== undefined && item.todo !== undefined) found.push("追踪只能挂在待办或目标中的一个上");
    for (const page of [...item.pages, ...(item.known === undefined ? [] : [item.known])]) if (!RESERVED.test(new URL(page.url).hostname)) found.push(`${page.url} 不是保留域名`);
    return found;
  }
  const { board } = item;
  const ids = [...board.todos, ...board.goals, ...board.watches].map((entry) => entry.id);
  if (new Set(ids).size !== ids.length) found.push("看板上的编号有重复");
  if (Array.isArray(item.tap) && item.tap.length !== item.turns.length) found.push("tap 要和 turns 一样多");
  if ((item.expect ?? []).some((expect) => expect.each !== undefined && expect.each.length !== item.turns.length)) found.push("each 要和 turns 一样多");
  const used = [...(item.about === undefined ? [] : [item.about]), ...(item.expect ?? []).flatMap((expect) => Object.keys(expect.change))];
  for (const one of used) if (!ids.includes(one)) found.push(`看板上没有 ${one}`);
  return found;
}

export function parseCases(kind: Kind, text: string): AgentCase[] {
  const cases: AgentCase[] = kind === "chat" ? z.array(chatCaseSchema).parse(JSON.parse(text)) : z.array(researchCaseSchema).parse(JSON.parse(text));
  const seen = new Set<string>();
  for (const item of cases) {
    const wrong = [...(seen.has(item.id) ? ["编号重复"] : []), ...problems(item)];
    if (wrong.length > 0) throw new Error(`${item.id}：${wrong.join("；")}`);
    seen.add(item.id);
  }
  return cases;
}

/** 该触发哪些动作 */
export function expectedCalls(expect: ChatExpect): { must: CallName[]; may: CallName[] } {
  const may: CallName[] = [...(expect.calls?.may ?? []), ...(expect.watches.some((item) => item.optional) ? ["watch" as const] : [])];
  if (expect.calls !== undefined) return { must: expect.calls.must, may };
  const changes = Object.values(expect.change).map((change): CallName => {
    if (change.contextHas !== undefined) return "progress";
    if (change.status === "done" || change.status === "achieved" || change.ticked !== undefined) return "done";
    if (change.status === "ended" || change.status === "abandoned") return "stop";
    return change.status === "deleted" ? "delete" : "edit";
  });
  return {
    must: [
      ...expect.todos.filter((item) => !item.optional).map(() => "todo" as const), ...expect.goals.map(() => "goal" as const),
      ...expect.watches.filter((item) => item.todo === undefined && !item.optional).map(() => "watch" as const),
      ...changes, ...expect.remember.map(() => "remember" as const), ...(expect.forget.length > 0 ? ["forget" as const] : []),
    ],
    may,
  };
}
