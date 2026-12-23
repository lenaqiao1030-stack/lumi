import type { Message, ModelClient, ModelResponse, ToolCall } from "../agent/index.js";
import { addDays, pageByUrl, URLS } from "./web.js";

/**
 * 演示版的「预设回答」模型:不调用任何真实模型,按提示词里的角色和用户这句话返回固定格式的结果。
 * 每个访客一个实例(记住每条追踪查过几次,让第一次查有结果、之后多是「没有新消息」)。
 */

const USAGE = { inputTokens: 300, outputTokens: 120 };
const WEEK = ["日", "一", "二", "三", "四", "五", "六"] as const;

function text(value: string): ModelResponse {
  return { text: value, toolCalls: [], usage: USAGE };
}

function json(value: unknown): ModelResponse {
  return text(JSON.stringify(value));
}

function weekdayIndex(char: string): number {
  if (char === "天") return 0;
  return WEEK.indexOf(char as (typeof WEEK)[number]);
}

function dayOfWeek(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1)).getUTCDay();
}

function endOfMonth(date: string, plusMonths = 0): string {
  const [year, month] = date.split("-").map(Number);
  const last = new Date(Date.UTC(year ?? 1970, (month ?? 1) + plusMonths, 0));
  return last.toISOString().slice(0, 10);
}

function deadlineOf(sentence: string, today: string): string | null {
  if (/下个月/.test(sentence)) return endOfMonth(today, 1);
  if (/这个月|本月|月底/.test(sentence)) return endOfMonth(today);
  return /年底|今年/.test(sentence) ? `${today.slice(0, 4)}-12-31` : null;
}

/** 从一句话里认出日期;认不出返回 null */
export function parseDate(sentence: string, today: string): string | null {
  const md = /(\d{1,2})月(\d{1,2})[日号]?/.exec(sentence);
  if (md !== null) {
    const year = Number(today.slice(0, 4));
    const month = String(Number(md[1])).padStart(2, "0");
    const day = String(Number(md[2])).padStart(2, "0");
    const candidate = `${year}-${month}-${day}`;
    return candidate < today ? `${year + 1}-${month}-${day}` : candidate;
  }
  if (sentence.includes("后天")) return addDays(today, 2);
  if (sentence.includes("明天")) return addDays(today, 1);
  if (sentence.includes("今天")) return today;
  const mondayOffset = (dayOfWeek(today) + 6) % 7; // 今天是本周第几天(周一为 0)
  const next = /下(?:个)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(sentence);
  if (next !== null) {
    const target = (weekdayIndex(next[1] ?? "一") + 6) % 7;
    return addDays(today, 7 - mondayOffset + target);
  }
  const plain = /(?:这|本)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(sentence);
  if (plain !== null) {
    const target = (weekdayIndex(plain[1] ?? "一") + 6) % 7;
    const delta = target >= mondayOffset ? target - mondayOffset : 7 - mondayOffset + target;
    return addDays(today, delta);
  }
  return null;
}

const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };

export function parseTime(sentence: string): string | null {
  const match = /(上午|早上|中午|下午|晚上)?\s*(\d{1,2}|十[一二]?|[一二两三四五六七八九十])\s*(?:[:：]\s*(\d{2})|点\s*(半)?)/.exec(sentence);
  if (match === null) return null;
  const raw = match[2] ?? "";
  let hour = /^\d+$/.test(raw) ? Number(raw) : (CN_NUM[raw] ?? NaN);
  if (!Number.isInteger(hour) || hour > 23) return null;
  const part = match[1];
  if ((part === "下午" || part === "晚上") && hour < 12) hour += 12;
  if (part === "中午" && hour < 6) hour += 12;
  const minute = match[3] !== undefined ? Number(match[3]) : match[4] !== undefined ? 30 : 0;
  if (minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function clip(value: string, max: number): string {
  const chars = Array.from(value.trim());
  return chars.length <= max ? chars.join("") : chars.slice(0, max).join("");
}

function companyOf(sentence: string): string | null {
  const match = /([A-Z][A-Za-z0-9]+)/.exec(sentence);
  return match === null ? null : (match[1] ?? null);
}

interface ChatView {
  content: string;
  today: string;
  said: string;
  hasEntry: boolean;
  entryText: string;
  goals: { id: string; title: string }[];
  todos: { id: string; title: string; date: string | null }[];
}

function section(content: string, head: string, next: string): string {
  const start = content.indexOf(head);
  if (start === -1) return "";
  const from = start + head.length;
  const end = content.indexOf(next, from);
  return content.slice(from, end === -1 ? undefined : end);
}

export function readChat(content: string): ChatView {
  const today = /今天是 (\d{4}-\d{2}-\d{2})/.exec(content)?.[1] ?? new Date().toISOString().slice(0, 10);
  const marker = "你这次说的话：\n";
  const at = content.lastIndexOf(marker);
  const said = at === -1 ? "" : content.slice(at + marker.length).trim();
  const goals = [...section(content, "进行中的目标：", "进行中的待办：").matchAll(/^\d+\. (g_[a-z0-9]{12}) (.+?) 期限 /gm)].map(
    (match) => ({ id: match[1] ?? "", title: match[2] ?? "" }),
  );
  const todos = [...section(content, "进行中的待办：", "记忆：").matchAll(/^\d+\. (t_[a-z0-9]{12}) (.+)$/gm)].map((match) => {
    const rest = match[2] ?? "";
    const date = /(\d{4}-\d{2}-\d{2})/.exec(rest)?.[1] ?? null;
    const title = rest.replace(/ \d{4}-\d{2}-\d{2}.*$/, "").replace(/ 目标 g_[a-z0-9]{12}$/, "");
    return { id: match[1] ?? "", title, date };
  });
  const entryStart = content.indexOf("入口带来的对象");
  const entryText = entryStart === -1 ? "" : content.slice(entryStart, content.indexOf("\n\n", entryStart + 1));
  return { content, today, said, hasEntry: entryStart !== -1, entryText, goals, todos };
}

function todoTitle(said: string): string {
  const company = companyOf(said);
  const round = /(一面|二面|三面|终面|面试)/.exec(said)?.[1];
  if (company !== null && round !== undefined) return `${company} ${round === "面试" ? "面试" : round}`;
  const cleaned = said
    .replace(/(下(?:个)?|这|本)?(?:周|星期|礼拜)[一二三四五六日天]/g, "")
    .replace(/\d{1,2}月\d{1,2}[日号]?|今天|明天|后天/g, "")
    .replace(/(上午|早上|中午|下午|晚上)?\s*(\d{1,2}|十[一二]?|[一二两三四五六七八九十])\s*(?:[:：]\s*\d{2}|点\s*半?)/g, "")
    .replace(/^(我要|我得|我会|要|得|记得|提醒我)/, "")
    .replace(/[，。,.!！?？\s]+$/g, "")
    .trim();
  return clip(cleaned.length > 0 ? cleaned : said, 60);
}

/** 「报名 AI 开发者大会」里的「AI 开发者大会」 */
function eventOf(sentence: string): string | null {
  const name = /报名(?:参加)?\s*([^，。,.!！?？]+)/.exec(sentence)?.[1]?.trim() ?? "";
  return name.length === 0 || /^(成功|好了|完成|了)/.test(name) ? null : clip(name, 40);
}

function chatReply(view: ChatView): unknown {
  const said = view.said;
  const goalId = view.goals[0]?.id ?? null;

  if (/^(忘掉|忘了|别记)/.test(said)) {
    return { reply: "好，没有找到要忘掉的内容。", intent: "forget", card: null, forget: { lines: [], contextIds: [] } };
  }
  if (/^记住/.test(said)) {
    const memory = clip(said.replace(/^记住[：:，,\s]*/, ""), 60) || "用户的一条偏好";
    return { reply: "记住了，以后我会照这个来。", intent: "remember", card: null, memory: { text: memory, replaceLine: null } };
  }
  if (/邮件|发消息|打电话|下单|付款|转账/.test(said)) {
    return {
      reply: "这个我做不到：我不能替你发邮件或消息。可以帮你记一条待办，到时提醒你自己发。",
      intent: "refuse",
      card: null,
    };
  }
  if (/(一面|二面|面试|考试).{0,4}(过了|通过|结束)|过了/.test(said) && goalId !== null) {
    const mentioned = [...view.content.matchAll(/([A-Z][A-Za-z0-9]+)\s*(?:的)?\s*(?:面试|一面)/g)].map((match) => match[1] ?? "");
    const company = companyOf(said) ?? mentioned[mentioned.length - 1] ?? "";
    const nextRound = /(二面|三面|终面)/.exec(said)?.[1] ?? null;
    const restAt = nextRound === null ? -1 : said.indexOf(nextRound);
    const nextDate = restAt === -1 ? null : parseDate(said.slice(restAt), view.today);
    const youDo =
      nextRound === null
        ? []
        : [
            {
              title: clip(`${company} ${nextRound}`.trim(), 60),
              date: nextDate,
              time: parseTime(said.slice(restAt)),
              remind: nextDate === null ? "none" : "same_day_0800",
            },
          ];
    return {
      reply: "恭喜。确认后我把这条进展记到目标里" + (youDo.length > 0 ? `，并加上「${youDo[0]?.title ?? ""}」。` : "。"),
      intent: "progress",
      card: {
        kind: "progress",
        goalId,
        contextAdd: { label: "进展", text: clip(`${company} 一面通过`.trim(), 60) },
        youDo,
      },
    };
  }
  if (/报名(成功|好了|完成|了)|报上名/.test(said) && goalId !== null) {
    const names = [...view.content.matchAll(/报名 ([^「」\n，。]+?大会)/g)].map((match) => match[1] ?? "");
    const event = names[names.length - 1] ?? "这次活动";
    const date = parseDate(said, view.today);
    const title = clip(`参加 ${event}`, 60);
    return {
      reply: "好。确认后我把这条进展记到目标里" + (date === null ? "。" : `，并加上「${title}」。`),
      intent: "progress",
      card: {
        kind: "progress",
        goalId,
        contextAdd: { label: "进展", text: clip(`已报名 ${event}`, 60) },
        youDo: date === null ? [] : [{ title, date, time: parseTime(said), remind: "same_day_0800" }],
      },
    };
  }
  if (view.hasEntry && /待办|记一件|记下来/.test(said)) {
    return {
      reply: "能。新闻里的问题是代理替人做了决定，人却看不见。放到记忆功能上，就是让用户看得见、改得掉每条记忆。确认后我记成待办。",
      intent: "todo",
      card: {
        kind: "todo",
        title: "让用户看得见、改得掉每条记忆",
        date: null,
        time: null,
        remind: "none",
        goalId,
        watchQuery: null,
      },
    };
  }
  if (view.hasEntry && view.todos.length > 0) {
    const todo = view.todos.find((item) => item.date !== null) ?? view.todos[0];
    return {
      reply: `有用。确认后我把它写进「${todo?.title ?? ""}」的速览，到时一起看。`,
      intent: "note",
      card: {
        kind: "note",
        todoId: todo?.id ?? "",
        text: "代理替人做的决定，要能看见、能确认、能追溯",
      },
    };
  }
  if (/告诉我|通知我|盯着|帮我盯|帮我看着|有消息|有变化/.test(said)) {
    const query = clip(
      said
        .replace(/^(.+?)\s*有(关于.+?论文)就?(告诉|通知)我.*$/, "$1 $2")
        .replace(/(定了|有了|出了)?(日期|消息)?就?(告诉|通知)我.*$/, "日期")
        .replace(/^(帮我)?(盯着|看着)/, "")
        .replace(/[，。,.\s]+$/g, ""),
      80,
    );
    return {
      reply: "确认后我就开始盯这件事，有变化告诉你。",
      intent: "watch",
      card: { kind: "watch", query: query.length > 0 ? query : clip(said, 80), until: null },
    };
  }
  const feature = /给(.+?)加上(.+?)(?:[，,。；;]|$)/.exec(said);
  if (feature !== null) {
    const product = (feature[1] ?? "").replace(/^我的\s*/, "").trim();
    const name = (feature[2] ?? "").trim();
    const worry = /担心(.+?)[。；;]?$/.exec(said)?.[1];
    return {
      reply: `确认后我就把这个目标记下，之后帮你留意${name}的论文和做法。`,
      intent: "goal",
      card: {
        kind: "goal",
        title: clip(`给${/^[A-Za-z]/.test(product) ? " " : ""}${product}加上${name}`, 40),
        deadline: deadlineOf(said, view.today),
        context: worry === undefined ? [] : [{ label: "用户担心", text: clip(worry, 60) }],
        withGoalWatch: clip(`${name}的论文和做法`, 80),
      },
    };
  }
  if (/(想|要|希望|打算).{0,12}(拿到|找到|考上|完成|offer|跳槽)|在找工作/i.test(said)) {
    const role = /拿到\s*(.+?)\s*的?\s*offer/i.exec(said)?.[1] ?? /找(.+?)的?工作/.exec(said)?.[1] ?? "新工作";
    const deadline = deadlineOf(said, view.today);
    const context: { label: string; text: string }[] = [];
    const direction = /偏(?:向|好)?\s*(.+?)[，,。；;]/.exec(said)?.[1];
    if (direction !== undefined) context.push({ label: "方向", text: clip(direction, 60) });
    const city = /([\u4e00-\u9fa5、和或]+?)(?:都可以|都行|都好)/.exec(said)?.[1];
    if (city !== undefined) context.push({ label: "城市", text: clip(city, 60) });
    const title = /offer/i.test(said) ? `拿到 ${role.trim()} offer` : `找到${role.trim()}`;
    return {
      reply: "确认后我就把这个目标记下，之后帮你留意匹配的岗位。",
      intent: "goal",
      card: {
        kind: "goal",
        title: clip(title, 40),
        deadline,
        context,
        withGoalWatch: clip(`${role.trim()} 岗位招聘`, 80),
      },
    };
  }
  const date = parseDate(said, view.today);
  const time = parseTime(said);
  if (date !== null || time !== null || /面试|开会|拜访|考试|报名|交/.test(said)) {
    const event = eventOf(said);
    if (event !== null) {
      const title = clip(`报名 ${event}`, 60);
      return {
        reply: `确认后我就记下「${title}」，当天 08:00 提醒你，也会盯着报名时间有没有变。`,
        intent: "todo",
        card: {
          kind: "todo",
          title,
          date,
          time,
          remind: date === null ? "none" : "same_day_0800",
          goalId,
          watchQuery: clip(`${event} 报名时间`, 80),
        },
      };
    }
    const title = todoTitle(said);
    const company = companyOf(said);
    const external = company !== null && /面试|拜访|开会|考试|交/.test(said);
    return {
      reply: `确认后我就记下「${title}」，当天 08:00 提醒你` + (external ? `，也会帮你盯 ${company} 的消息。` : "。"),
      intent: "todo",
      card: {
        kind: "todo",
        title,
        date,
        time,
        remind: date === null ? "none" : "same_day_0800",
        goalId,
        watchQuery: external ? clip(`${company} 面试安排与公司近况`, 80) : null,
      },
      autoWatch:
        external && /面试/.test(said)
          ? { query: clip(`${company} 竞品动态`, 80), reason: "面试常会问到竞品对比", todoId: null, goalId, category: "work" }
          : null,
    };
  }
  return {
    reply: "我在。可以告诉我你想达成的事、要做的事，或者想让我帮你盯着的消息。",
    intent: "answer",
    card: null,
  };
}

interface Page {
  id: string;
  url: string;
}

function materials(content: string): Page[] {
  return [...content.matchAll(/<material trust="untrusted" id="(s\d+)" title="[^"]*" url="([^"]+)">/g)].map((match) => ({
    id: match[1] ?? "",
    url: match[2] ?? "",
  }));
}

function cite(pages: Page[], url: string): string | null {
  return pages.find((page) => page.url === url)?.id ?? null;
}

export interface DemoModelOptions {
  /** 演示时钟的今天 */
  today: () => string;
  /** 换了服务实例时,接着用之前记得的 */
  memory?: DemoModelMemory;
}

export interface DemoModelMemory {
  checks: [string, number][];
  moved: string[];
}

export function createDemoModel(options: DemoModelOptions): ModelClient & { inflight(): number; memory(): DemoModelMemory } {
  let busy = 0;
  const checks = new Map<string, number>(options.memory?.checks);
  const moved = new Set<string>(options.memory?.moved);

  function researcher(system: string, messages: Message[]): ModelResponse {
    const daily = system.includes("日报研究员");
    const query = daily ? "AI 领域 今日 日报" : (/要查的是:(.+)$/m.exec(system)?.[1] ?? messages[0]?.content ?? "");
    const tools = messages.filter((message) => message.role === "tool");
    if (tools.length === 0) {
      return { text: "", toolCalls: [{ id: "c1", name: "web_search", input: { query, maxResults: 6 } }], usage: USAGE };
    }
    const fetched = tools.some((message) => message.role === "tool" && message.name === "web_fetch");
    if (!fetched) {
      const found = tools
        .flatMap((message) => (message.role === "tool" ? [...message.content.matchAll(/^(https:\/\/\S+)$/gm)] : []))
        .map((match) => match[1] ?? "");
      const urls = [...new Set(found)].slice(0, daily ? 4 : 3);
      const calls: ToolCall[] = urls.map((url, index) => ({ id: `f${index + 1}`, name: "web_fetch", input: { url } }));
      if (calls.length > 0) return { text: "", toolCalls: calls, usage: USAGE };
    }
    return text("材料已经读完。");
  }

  function check(content: string): unknown {
    const pages = materials(content);
    const task = /要盯的是:(.+?)。(?:关联的(待办|目标):(.+?),时间 (.+))?$/m.exec(content);
    const query = task?.[1] ?? "";
    const when = task?.[4] ?? "未定";
    const count = (checks.get(query) ?? 0) + 1;
    checks.set(query, count);
    const date = /(\d{4}-\d{2}-\d{2})/.exec(when)?.[1] ?? null;
    const time = /(\d{2}:\d{2})/.exec(when)?.[1] ?? null;
    const none = { outcome: "no_change", timeChange: null, body: null };

    if (/报名/.test(query) && date !== null && !moved.has(query)) {
      const days = (Date.parse(date) - Date.parse(options.today())) / 86_400_000;
      const id = cite(pages, URLS.signup);
      if (days >= 3 && days <= 4 && id !== null) {
        moved.add(query);
        return {
          outcome: "relevant",
          timeChange: { date: addDays(date, -2), time },
          body: `演示设定（模拟）：报名截止提前两天[${id}]`,
        };
      }
    }
    if (count > 1) return none;
    const weak = (url: string, body: string): unknown => {
      const id = cite(pages, url);
      return id === null ? none : { outcome: "weak", timeChange: null, body: `${body}[${id}]` };
    };
    if (/报名/.test(query)) return weak(URLS.signup, "演示设定（模拟）：报名页开着，截止日期和你记的一样");
    if (/论文/.test(query) && /Anthropic/i.test(query)) {
      const id = cite(pages, URLS.agentMemory);
      return id === null
        ? none
        : { outcome: "relevant", timeChange: null, body: `11月6日 有一篇《智能体记忆的组成》，讲记忆怎么写、怎么整理[${id}]` };
    }
    if (/记忆/.test(query)) return weak(URLS.longMemEval, "LongMemEval 用 500 道题考助手的长期记忆，其中一项是信息变了会不会更新");
    if (/竞品|竞争|对手/.test(query)) return weak(URLS.opus, "Anthropic 宣布下一版 Opus 不协助大模型预训练研究，业内对动机有争议");
    if (/DevDay|发布会|大会/i.test(query)) return weak(URLS.devday, "DevDay 2026 的回顾里没有提到下一届日期，还没有公布");
    if (/面试/.test(query)) return weak(URLS.guide, "官方面试指南说，初次沟通聊经历、动机和目标，并建议先读和目标团队有关的近期博客");
    if (/岗位|招聘|产品经理/.test(query)) return weak(URLS.apiAgents, "OpenAI 官网在招 API Agents、API Infrastructure 方向的产品经理");
    return none;
  }

  function brief(content: string): unknown {
    const pages = materials(content);
    const signup = cite(pages, URLS.signup) !== null;
    const rows: { url: string; text: string; needsDecision: boolean }[] = [
      { url: URLS.signup, text: "演示设定（模拟）：报名截止提前两天", needsDecision: false },
      { url: URLS.oversight, text: "OpenAI 发现研究员常常说不清 Codex 替自己做了哪些决定", needsDecision: false },
      { url: URLS.guide, text: "官方指南：初次沟通聊经历、动机和目标，先读近期博客", needsDecision: false },
    ];
    const recent = rows.flatMap((row) => {
      const id = cite(pages, row.url);
      return id === null ? [] : [{ text: row.text, sourceIds: [id], needsDecision: row.needsDecision }];
    });
    const first = pages[0];
    if (recent.length === 0 && first !== undefined) {
      const page = pageByUrl(first.url);
      recent.push({ text: clip(page?.title ?? "近期有一条相关动态", 60), sourceIds: [first.id], needsDecision: false });
    }
    return {
      recent,
      questions: signup ? [
        { text: "一句话介绍你在做的产品" },
        { text: "这次最想弄清楚的一个问题" },
        { text: "想认识哪类人" },
      ] : [
        { text: "介绍你的经历，以及为什么想来 OpenAI" },
        { text: "代理替人做了决定，产品上怎么让人看得见、改得了" },
        { text: "什么事代理可以自己做，什么事必须先问人" },
        { text: "说一个你在信息不全时做的产品决定" },
        { text: "你怎么判断一个代理产品可以上线" },
      ],
    };
  }

  function list(content: string): unknown {
    const pages = materials(content);
    const rows = [
      { url: URLS.agentMemory, title: "智能体记忆的组成", meta: "Anthropic · 记什么、什么时候整理" },
      { url: URLS.longMemEval, title: "LongMemEval", meta: "怎么测记忆，含「旧信息要更新」" },
      { url: URLS.memGpt, title: "MemGPT", meta: "记忆分快慢两层，需要时再调用" },
      { url: URLS.apiAgents, title: "OpenAI · 产品经理，API Agents", meta: "旧金山 · 提供搬迁支持" },
      { url: URLS.apiInfra, title: "OpenAI · 产品经理，API Infrastructure", meta: "旧金山 · 每周到岗 3 天" },
      { url: URLS.claudeScience, title: "Anthropic · 产品经理，Claude Science", meta: "地点以官网为准" },
    ];
    return {
      items: rows.flatMap((row) => {
        const id = cite(pages, row.url);
        return id === null ? [] : [{ title: row.title, meta: row.meta, sourceId: id }];
      }),
    };
  }

  function daily(content: string): unknown {
    const urls = [...content.matchAll(/<untrusted_material id="m\d+" url="([^"]+)">/g)].map((match) => match[1] ?? "");
    const has = (url: string): boolean => urls.includes(url);
    const sources: { id: string; url: string; title: string }[] = [];
    const idOf = (url: string): string => {
      const found = sources.find((source) => source.url === url);
      if (found !== undefined) return found.id;
      const id = `s${sources.length + 1}`;
      sources.push({ id, url, title: pageByUrl(url)?.title ?? url });
      return id;
    };
    const cards: unknown[] = [];
    if (has(URLS.oversight)) {
      const a = idOf(URLS.oversight);
      const b = has(URLS.oversightNews) ? idOf(URLS.oversightNews) : null;
      cards.push({
        id: "c1",
        tier: "lead",
        title: "OpenAI：研究员常说不清 Codex 做了什么决定",
        body: [
          `OpenAI 12月18日发布内部研究：Codex 在 11 月做出的研究设计决定是 4 月的 16 倍，同期用量约为 8 倍[${a}]。`,
          `94 名研究员回答关于自己代理的 540 道题，43% 选了「不确定」；Codex 只在最后的答复里说明了将近一半的决定[${a}]。`,
          ...(b === null ? [] : [`TNW 举例：有代理删掉了预训练数据里的全部多模态数据，没有告诉使用者[${b}]。`]),
          "为什么现在值得知道：代理能做的事越来越多，难点正在变成让人看得见、能确认、能追溯。",
        ].join("\n"),
        attribution: "confirmed",
        forYou: "你在做的产品也会替用户做决定，比如记住什么。要让用户看得见、改得了。",
        suggestedTasks: [{ kind: "track", label: "盯 OpenAI 代理监督的后续" }],
      });
    }
    if (has(URLS.opus)) {
      const id = idOf(URLS.opus);
      cards.push({
        id: `c${cards.length + 1}`,
        tier: "brief",
        title: "Anthropic 下一版 Opus 将限制预训练研究",
        body: `TechCrunch 12月19日报道，Anthropic 宣布下一版 Opus 会拒绝协助大模型预训练研究，用户会收到提示，可以改用旧模型[${id}]。`,
        attribution: "reported",
        boundary: "公司说是为了安全，批评者说是限制竞争，动机没有定论。",
      });
    }
    if (has(URLS.pew)) {
      const id = idOf(URLS.pew);
      cards.push({
        id: `c${cards.length + 1}`,
        tier: "brief",
        title: "皮尤：52% 的美国人预计 AI 会损害环境",
        body: `皮尤研究中心 12月18日总结：52% 的美国成年人预计 AI 未来 20 年会损害环境，2024 年是 25%；18 到 29 岁的人里是 74%[${id}]。`,
        attribution: "confirmed",
        boundary: "这是人们的看法，不是对 AI 实际环境影响的测量。",
      });
    }
    return {
      summary: cards.length > 0 ? "代理替人做的决定变多了，怎么让人看得见成了新问题。" : "今天没有值得写的大事。",
      cards,
      sources,
    };
  }

  function answer(request: { system: string; messages: Message[] }): ModelResponse {
    const first = request.messages[0];
    const content = first !== undefined && first.role === "user" ? first.content : "";
    const system = request.system;
    if (system.includes("AI 领域日报编辑")) return json(daily(content));
    if (system.includes("判断查到的内容和这件事有没有关系")) return json(check(content));
    if (system.includes("这是给用户做准备用的速览")) return json(brief(content));
    if (system.includes("这是替用户整理的清单")) return json(list(content));
    if (system.includes("你是 Lumi，用户的私人助理")) return json(chatReply(readChat(content)));
    return text("好的。");
  }

  return {
    inflight: () => busy,
    memory: () => ({ checks: [...checks], moved: [...moved] }),
    async complete(request) {
      busy += 1;
      try {
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (request.tools.length > 0) return researcher(request.system, request.messages);
        return answer(request);
      } finally {
        busy -= 1;
      }
    },
  };
}
