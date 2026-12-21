import type { Message, ModelClient, ModelResponse, ToolCall } from "../agent/index.js";
import { addDays, fabrikamDate, pageByUrl } from "./web.js";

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
  if (view.hasEntry && view.todos.length > 0) {
    const todo = view.todos.find((item) => /面/.test(item.title)) ?? view.todos[0];
    const company = companyOf(view.entryText) ?? "这家公司";
    return {
      reply: `有用。确认后我把它写进「${todo?.title ?? ""}」的速览，面试前一起看。`,
      intent: "note",
      card: {
        kind: "note",
        todoId: todo?.id ?? "",
        text: clip(`${company} 新版本主打权限分级和审计，面试聊产品时可以拿来举例`, 60),
      },
    };
  }
  if (/告诉我|通知我|盯着|帮我盯|帮我看着|有消息|有变化/.test(said)) {
    const query = clip(
      said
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
  if (/(想|要|希望|打算).{0,12}(拿到|找到|考上|完成|offer|跳槽)|在找工作/i.test(said)) {
    const role = /拿到\s*(.+?)\s*的?\s*offer/i.exec(said)?.[1] ?? /找(.+?)的?工作/.exec(said)?.[1] ?? "新工作";
    const deadline = /这个月|本月|月底/.test(said)
      ? endOfMonth(view.today)
      : /下个月/.test(said)
        ? endOfMonth(view.today, 1)
        : /年底|今年/.test(said)
          ? `${view.today.slice(0, 4)}-12-31`
          : null;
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
  if (date !== null || time !== null || /面试|开会|拜访|考试|交/.test(said)) {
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
  /** 演示开始那天(Fabrikam 在开始 3 天后才公布日期) */
  start: string;
}

export function createDemoModel(options: DemoModelOptions): ModelClient & { inflight(): number } {
  let busy = 0;
  let lastToday = options.start;
  const checks = new Map<string, number>();

  function researcher(system: string, messages: Message[]): ModelResponse {
    const today = /今天是 (\d{4}-\d{2}-\d{2})/.exec(system)?.[1];
    if (today !== undefined) lastToday = today;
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
    const targetTitle = task?.[3] ?? "";
    const when = task?.[4] ?? "未定";
    const count = (checks.get(query) ?? 0) + 1;
    checks.set(query, count);
    const date = /(\d{4}-\d{2}-\d{2})/.exec(when)?.[1] ?? null;
    const time = /(\d{2}:\d{2})/.exec(when)?.[1] ?? null;
    const none = { outcome: "no_change", timeChange: null, body: null };

    if (/面试|一面/.test(query + targetTitle) && date !== null && time !== null && time < "12:00") {
      const days = (Date.parse(date) - Date.parse(lastToday)) / 86_400_000;
      const id = cite(pages, "https://careers.northwind.example/interview-schedule");
      if (days >= 0 && days <= 2 && id !== null) {
        return {
          outcome: "relevant",
          timeChange: { date, time: "14:00" },
          body: `Northwind 招聘团队通知，本周产品岗一面统一改到当天 14:00，地点不变[${id}]`,
        };
      }
    }
    if (count > 1) {
      const fabrikam = /Fabrikam|大会|发布会/i.test(query) ? cite(pages, "https://events.fabrikam.example/devday") : null;
      const day = fabrikamDate(lastToday, options.start);
      if (fabrikam !== null && day !== null && !checks.has("fabrikam-told")) {
        checks.set("fabrikam-told", 1);
        return { outcome: "relevant", timeChange: null, body: `Fabrikam 宣布开发者大会定于 ${day} 举行[${fabrikam}]` };
      }
      return none;
    }
    if (/竞品|Contoso/i.test(query)) {
      const id = cite(pages, "https://techwire.example/contoso-agent-hub");
      if (id !== null) return { outcome: "weak", timeChange: null, body: `Contoso 推出 Agent Hub，和 Northwind 客户高度重叠，定价低约两成[${id}]` };
    }
    if (/Northwind/i.test(query)) {
      const id = cite(pages, "https://news.northwind.example/agent-studio-2") ?? cite(pages, "https://techwire.example/northwind-series-c");
      if (id !== null) return { outcome: "weak", timeChange: null, body: `Northwind 近期发布 Agent Studio 2.0 并完成 C 轮融资，面试可能会聊到[${id}]` };
    }
    if (/岗位|招聘|产品经理/.test(query)) {
      const id = cite(pages, "https://jobs.litware.example/pm-model-platform") ?? cite(pages, "https://jobs.adatum.example/pm-agent-remote");
      if (id !== null) return { outcome: "weak", timeChange: null, body: `Litware、Adatum 新开放模型平台和企业代理方向的产品经理岗位[${id}]` };
    }
    return none;
  }

  function brief(content: string): unknown {
    const pages = materials(content);
    const rows: { url: string; text: string; needsDecision: boolean }[] = [
      { url: "https://careers.northwind.example/interview-schedule", text: "招聘团队通知本周产品岗一面统一改到当天 14:00", needsDecision: false },
      { url: "https://news.northwind.example/agent-studio-2", text: "Northwind 发布 Agent Studio 2.0，主打多代理协作和审计", needsDecision: false },
      { url: "https://techwire.example/northwind-series-c", text: "Northwind 完成 1.2 亿美元 C 轮融资，上海要扩产品团队", needsDecision: false },
      { url: "https://techwire.example/contoso-agent-hub", text: "Contoso 推出 Agent Hub，与 Northwind 正面竞争", needsDecision: false },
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
      questions: [
        { text: "企业客户为什么最在意出错能不能撤回" },
        { text: "怎么给代理的工具调用设计权限分级" },
        { text: "Agent Studio 和 Contoso Agent Hub 怎么比" },
        { text: "说一个你定义过上线标准的项目" },
        { text: "怎么衡量一个企业代理产品做得好不好" },
      ],
    };
  }

  function list(content: string): unknown {
    const pages = materials(content);
    const rows = [
      { url: "https://careers.northwind.example/ai-pm", title: "Northwind · AI 产品经理（企业代理）", meta: "上海 · 可部分远程" },
      { url: "https://jobs.litware.example/pm-model-platform", title: "Litware · 模型平台产品经理", meta: "杭州" },
      { url: "https://jobs.adatum.example/pm-agent-remote", title: "Adatum · 企业代理产品经理", meta: "全远程" },
      { url: "https://jobs.tailspin.example/pm-ai-shanghai", title: "Tailspin · AI 产品经理（AI 助手）", meta: "上海" },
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
    const nw = "https://news.northwind.example/agent-studio-2";
    const fund = "https://techwire.example/northwind-series-c";
    if (has(nw)) {
      const a = idOf(nw);
      const b = has(fund) ? idOf(fund) : null;
      cards.push({
        id: "c1",
        tier: "lead",
        title: "Northwind 发布 Agent Studio 2.0",
        body: [
          `简单说就是：Northwind 把企业里的多个代理放进同一条工作流协作，并给每个工具加上分级确认和完整审计日志[${a}]。`,
          `首批开放给 40 家企业客户，场景集中在客服工单、采购审批和内部知识问答[${a}]。`,
          b === null
            ? "官方强调，企业最在意的不是代理能做多少事，而是出了错能不能追溯、能不能撤回。"
            : `这家公司 3 天前刚完成 1.2 亿美元 C 轮融资，钱主要投在企业代理和亚太市场，上海办公室会新增产品岗位[${b}]。`,
          "为什么现在值得知道：企业代理的竞争点正在从功能多少，转向权限、审计和回滚这些让企业敢用的能力。",
        ].join("\n"),
        attribution: "confirmed",
        forYou: "和你在找的企业代理方向直接相关，这类发布常是面试话题。",
        suggestedTasks: [{ kind: "track", label: "盯 Northwind 后续消息" }],
      });
    }
    const open = "https://aidaily.example/litware-open-12b";
    if (has(open)) {
      const id = idOf(open);
      cards.push({
        id: `c${cards.length + 1}`,
        tier: "brief",
        title: "Litware 开源 12B 推理模型",
        body: `Litware 开源一款 12B 参数的推理模型，官方称单张消费级显卡就能运行，目前只有官方评测，还没有第三方复现[${id}]。`,
        attribution: "reported",
        boundary: "性能数字来自官方，还没有独立评测。",
      });
    }
    const bench = "https://techwire.example/agent-eval-benchmark";
    if (has(bench)) {
      const id = idOf(bench);
      cards.push({
        id: `c${cards.length + 1}`,
        tier: "brief",
        title: "企业代理有了新评测基准",
        body: `三家公司联合发布企业代理评测基准，覆盖 120 个真实企业任务，出错后能否撤回、能否追溯也计入分数[${id}]。`,
        attribution: "reported",
        boundary: "只有发布方的介绍，评测细节还没公开。",
      });
    }
    const hub = "https://techwire.example/contoso-agent-hub";
    if (has(hub) && cards.length < 4) {
      const id = idOf(hub);
      cards.push({
        id: `c${cards.length + 1}`,
        tier: "brief",
        title: "Contoso 推出 Agent Hub",
        body: `Contoso 把代理市场、模型网关和用量计费打包卖给企业，定价比同类产品低约两成，客户和 Northwind 高度重叠[${id}]。`,
        attribution: "reported",
        boundary: "价格对比来自媒体分析，不是官方数字。",
      });
    }
    return {
      summary: cards.length > 0 ? "企业代理开始拼权限和审计，Northwind 发了新版本。" : "今天没有值得写的大事。",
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
