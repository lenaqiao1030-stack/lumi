import { buildContext } from "./harness/context.js";
import { runAssistant, type CallDeps } from "./harness/call.js";
import type { ChatJobInput } from "../pa/chat.js";
import { chatOutputSchema, type ChatOutput } from "../schemas/chat.js";

export type ChatResult =
  | { ok: true; output: ChatOutput; tokens: number }
  | { ok: false; error: string; tokens: number };

const ROLE_PROMPT = [
  "你是 Lumi，用户的私人助理。回复用中文，简短，不用感叹号和 emoji。",
  "用户说出想达成的阶段结果时，intent 填 goal，并给出目标确认卡。不替用户拆解目标。",
  "用户说出自己要做的一件事时，intent 填 todo，并给出复述卡。待办标题只能来自用户这句话，不推荐、不补充用户没说的事。",
  "日期按今天换算成 YYYY-MM-DD，时间写 HH:MM。没说就填 null。",
  "goalId 只能填进行中目标列表里的编号，否则填 null。",
  "能替用户盯的外部信息，例如公司招聘页或发布会日期，写进 watchQuery 或 withGoalWatch。健康、钱、感情相关不写。",
  "发邮件、发消息、打电话、下单、付款这类做不到的事，intent 填 refuse，在 reply 里直说做不到，并给一个能做的替代，例如记成待办或提醒。",
  "其余情况 intent 填 answer，只回复。",
].join("\n");

function taskText(input: ChatJobInput): string {
  const goals =
    input.goals.length === 0
      ? "无"
      : input.goals
          .map((goal, index) => {
            const due = goal.deadline === null ? "不设期限" : goal.deadline;
            return `${index + 1}. ${goal.id} ${goal.title} 期限 ${due}`;
          })
          .join("\n");
  const todos =
    input.todos.length === 0
      ? "无"
      : input.todos
          .map((todo, index) => {
            const when = [todo.date, todo.time].filter((part) => part !== null).join(" ");
            const time = when.length === 0 ? "" : ` ${when}`;
            const goal = todo.goalId === null ? "" : ` 目标 ${todo.goalId}`;
            return `${index + 1}. ${todo.id} ${todo.title}${time}${goal}`;
          })
          .join("\n");
  return [
    `今天是 ${input.today}(${input.weekday})。`,
    "进行中的目标：",
    goals,
    "进行中的待办：",
    todos,
    "你这次说的话：",
    input.text,
  ].join("\n");
}

export async function runChat(input: ChatJobInput, deps: CallDeps): Promise<ChatResult> {
  const context = buildContext({
    role: "assistant",
    rolePrompt: ROLE_PROMPT,
    aboutYou: input.aboutYou,
    memory: input.memory,
    entry: null,
    goalContext: input.goals.flatMap((goal) =>
      goal.context.map((item) => ({
        label: `目标「${goal.title}」· ${item.label}`,
        text: item.text,
      })),
    ),
    history: input.history,
    research: [],
    task: taskText(input),
    now: deps.now(),
    rules: deps.rules,
  });
  const result = await runAssistant(context, chatOutputSchema, deps);
  const tokens = result.usage.inputTokens + result.usage.outputTokens;
  if (result.ok) return { ok: true, output: result.value, tokens };
  const detail = result.detail.length === 0 ? "" : ` ${result.detail}`;
  return { ok: false, error: `${result.reason}${detail}`, tokens };
}
