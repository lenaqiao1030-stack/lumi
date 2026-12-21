import type { SearchHit, SearchProvider } from "../tools/index.js";

/**
 * 演示版用的虚构网页。公司名都是常见的占位名(Northwind、Contoso 等),网址一律用保留域名 .example,
 * 事件、数字都是编的。只在演示站用,不进任何真实流程。
 */
export interface DemoPage {
  url: string;
  title: string;
  snippet: string;
  /** 正文段落;可以按当前日期变化 */
  body: (today: string, start: string) => string[];
  /** 发布于今天之前几天 */
  ageDays: number;
  topics: readonly Topic[];
}

export type Topic = "northwind" | "interview" | "competitor" | "fabrikam" | "jobs" | "daily";

export const DEMO_IP = "93.184.215.14";

export const PAGES: readonly DemoPage[] = [
  {
    url: "https://news.northwind.example/agent-studio-2",
    title: "Northwind 发布 Agent Studio 2.0，面向企业的代理编排平台",
    snippet: "新版本支持多代理协作、权限分级和审计日志，首批开放给 40 家企业客户。",
    body: () => [
      "Northwind 今天发布 Agent Studio 2.0。新版本把多个代理放进同一条工作流里协作，并加入按工具分级的权限确认和完整的审计日志。",
      "官方介绍，首批开放给 40 家企业客户，主要场景是客服工单、采购审批和内部知识问答。",
      "Northwind 产品负责人表示，企业客户最关心的不是代理能做多少事，而是出了错能不能追溯、能不能撤回。",
    ],
    ageDays: 0,
    topics: ["northwind", "daily", "interview"],
  },
  {
    url: "https://techwire.example/northwind-series-c",
    title: "Northwind 完成 C 轮融资，计划扩充企业代理团队",
    snippet: "本轮融资 1.2 亿美元，资金主要用于企业代理产品和亚太市场。",
    body: () => [
      "据 TechWire 报道，Northwind 完成 1.2 亿美元 C 轮融资。",
      "公司称资金主要用于企业代理产品研发和亚太市场，明年计划把产品团队扩大一倍，上海办公室会新增产品经理岗位。",
    ],
    ageDays: 3,
    topics: ["northwind", "interview", "daily"],
  },
  {
    url: "https://careers.northwind.example/interview-schedule",
    title: "Northwind 招聘团队：本周产品岗一面统一调整到 14:00",
    snippet: "因年终评审，本周原定上午的产品岗一面统一调整到同一天 14:00，地点不变。",
    body: () => [
      "因团队年终评审，本周原定上午进行的产品岗一面，统一调整到同一天 14:00，地点和面试官不变。",
      "已经约好面试的候选人会收到邮件通知，如有冲突可以回复邮件改约。",
    ],
    ageDays: 1,
    topics: ["interview"],
  },
  {
    url: "https://careers.northwind.example/ai-pm",
    title: "Northwind 招聘：AI 产品经理（企业代理方向，上海）",
    snippet: "负责企业代理平台的权限与审计能力，要求有 B 端产品经验。",
    body: () => [
      "岗位：AI 产品经理，企业代理方向，工作地点上海，可部分远程。",
      "职责：负责 Agent Studio 的权限分级、审计与回滚能力，和企业客户一起定义上线标准。",
      "面试流程：一面产品案例讨论，二面和业务负责人聊企业客户场景，三面 HR。",
    ],
    ageDays: 5,
    topics: ["jobs", "northwind", "interview"],
  },
  {
    url: "https://techwire.example/contoso-agent-hub",
    title: "Contoso 推出 Agent Hub，与 Northwind 正面竞争",
    snippet: "Contoso 把代理市场和模型网关打包销售，价格比同类产品低两成。",
    body: () => [
      "Contoso 推出 Agent Hub，把代理市场、模型网关和用量计费打包卖给企业。",
      "分析认为，Agent Hub 和 Northwind Agent Studio 的客户高度重叠，Contoso 的定价比同类产品低约两成。",
    ],
    ageDays: 2,
    topics: ["competitor", "daily"],
  },
  {
    url: "https://aidaily.example/enterprise-agents-landscape",
    title: "企业代理平台格局：Northwind、Contoso、Litware 各押什么",
    snippet: "Northwind 押权限与审计，Contoso 押价格和生态，Litware 押开源模型。",
    body: () => [
      "企业代理平台今年明显分成三条路线。Northwind 押权限与审计，Contoso 押价格和生态，Litware 押开源模型和私有部署。",
      "多位企业 IT 负责人表示，选型时最先问的是数据会不会出公司、出了错谁负责。",
    ],
    ageDays: 6,
    topics: ["competitor", "interview"],
  },
  {
    url: "https://events.fabrikam.example/devday",
    title: "Fabrikam 开发者大会",
    snippet: "Fabrikam 年度开发者大会官方页面。",
    body: (today, start) => {
      const date = fabrikamDate(today, start);
      if (date === null) return ["Fabrikam 年度开发者大会的日期还没有公布，官方表示会在近期通知。"];
      return [`Fabrikam 宣布，年度开发者大会定于 ${date} 举行，当天会发布新一代推理模型和代理开发工具。`];
    },
    ageDays: 0,
    topics: ["fabrikam"],
  },
  {
    url: "https://jobs.litware.example/pm-model-platform",
    title: "Litware 招聘：模型平台产品经理（杭州）",
    snippet: "负责开源模型的私有部署平台，杭州。",
    body: () => ["岗位：模型平台产品经理，工作地点杭州。负责开源模型私有部署平台的产品规划。"],
    ageDays: 2,
    topics: ["jobs"],
  },
  {
    url: "https://jobs.adatum.example/pm-agent-remote",
    title: "Adatum 招聘：企业代理产品经理（远程）",
    snippet: "企业代理方向，全远程，要求英文工作环境。",
    body: () => ["岗位：企业代理产品经理，全远程。负责面向海外企业的代理工作流产品。"],
    ageDays: 1,
    topics: ["jobs"],
  },
  {
    url: "https://jobs.tailspin.example/pm-ai-shanghai",
    title: "Tailspin 招聘：AI 产品经理（上海）",
    snippet: "AI 助手方向，上海，要求 3 年以上产品经验。",
    body: () => ["岗位：AI 产品经理，AI 助手方向，工作地点上海。"],
    ageDays: 4,
    topics: ["jobs"],
  },
  {
    url: "https://jobs.wingtip.example/pm-ai-beijing",
    title: "Wingtip 招聘：AI 产品经理（北京）",
    snippet: "推荐算法方向，北京，不支持远程。",
    body: () => ["岗位：AI 产品经理，推荐算法方向，工作地点北京，不支持远程。"],
    ageDays: 3,
    topics: ["jobs"],
  },
  {
    url: "https://aidaily.example/litware-open-12b",
    title: "Litware 开源 12B 推理模型，可在单张显卡上运行",
    snippet: "Litware 开源一款 12B 参数的推理模型，官方称在单张显卡上即可运行。",
    body: () => [
      "Litware 开源了一款 12B 参数的推理模型，官方称在单张消费级显卡上即可运行。",
      "目前只有官方公布的评测结果，还没有第三方复现。",
    ],
    ageDays: 0,
    topics: ["daily"],
  },
  {
    url: "https://techwire.example/agent-eval-benchmark",
    title: "三家公司联合发布企业代理评测基准",
    snippet: "评测覆盖 120 个真实企业任务，重点看出错后能否撤回。",
    body: () => [
      "Northwind、Contoso 和 Litware 联合发布企业代理评测基准，覆盖 120 个真实企业任务。",
      "和以往只看完成率不同，新基准把出错后能否撤回、能否追溯也算进分数。",
    ],
    ageDays: 0,
    topics: ["daily"],
  },
];

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (day ?? 1) + days));
  return value.toISOString().slice(0, 10);
}

/** 演示开始 3 天后,Fabrikam 才公布大会日期(用来演示「定了日期就告诉我」) */
export function fabrikamDate(today: string, start: string): string | null {
  const from = addDays(start, 3);
  if (today < from) return null;
  const [, month, day] = addDays(from, 30).split("-").map(Number);
  return `${month ?? 1}月${day ?? 1}日`;
}

export function topicsOf(query: string): Topic[] {
  const found: Topic[] = [];
  if (/日报|今日|今天.*AI|AI 领域/.test(query)) found.push("daily");
  if (/竞品|竞争|对手|Contoso/i.test(query)) found.push("competitor");
  if (/面试|一面|二面/.test(query)) found.push("interview");
  if (/Fabrikam|发布会|大会|OpenAI/i.test(query)) found.push("fabrikam");
  if (/岗位|招聘|职位|产品经理|offer|工作机会/i.test(query)) found.push("jobs");
  if (/Northwind/i.test(query) && found.length === 0) found.push("northwind");
  return found;
}

export function pageByUrl(url: string): DemoPage | undefined {
  const clean = url.replace(/#.*$/, "").replace(/\/$/, "");
  return PAGES.find((page) => page.url === clean);
}

export function createDemoSearch(today: () => string): SearchProvider {
  return {
    async search(query, opts) {
      const topics = topicsOf(query);
      const now = today();
      const hits: SearchHit[] = PAGES.filter((page) => page.topics.some((topic) => topics.includes(topic))).map(
        (page) => ({
          title: page.title,
          url: page.url,
          snippet: page.snippet,
          publishedAt: addDays(now, -page.ageDays),
        }),
      );
      return hits.slice(0, opts.maxResults);
    },
  };
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function createDemoFetch(today: () => string, start: string): typeof fetch {
  const impl = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const page = pageByUrl(url);
    if (page === undefined) return new Response("", { status: 404 });
    const paragraphs = page.body(today(), start).map((line) => `<p>${escapeHtml(line)}</p>`).join("");
    const html = `<!DOCTYPE html><html><head><title>${escapeHtml(page.title)}</title></head><body><h1>${escapeHtml(page.title)}</h1>${paragraphs}</body></html>`;
    return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  };
  return impl as typeof fetch;
}

export async function resolveDemoHost(host: string): Promise<string[]> {
  return host.endsWith(".example") ? [DEMO_IP] : [];
}
