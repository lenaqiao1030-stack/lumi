import type { SearchHit, SearchProvider } from "../tools/index.js";

/**
 * 演示版用的网页。公司、新闻、岗位和网址都是真实的，正文是按原文写的中文摘要，不是原文；
 * 核对日期 2026-12-22。唯一编的是「大会报名页」，标题和正文都写明是演示设定，网址用保留域名 .example；演示开场的分享活动页和评审数据同样是模拟的。
 */
export interface DemoPage {
  url: string;
  title: string;
  snippet: string;
  body: readonly string[];
  /** 原文发布日期；没有注明的写核对日期 */
  publishedAt: string;
  topics: readonly Topic[];
}

export type Topic = "openai" | "interview" | "competitor" | "devday" | "jobs" | "daily" | "memory" | "signup" | "talk" | "cited";

export const DEMO_IP = "93.184.215.14";

/** 末尾不带斜杠：Lumi 读网页时会统一去掉 */
export const URLS = {
  oversight: "https://openai.com/index/human-oversight-of-ai-research",
  oversightNews: "https://thenextweb.com/news/openai-codex-research-decisions-human-oversight-study",
  guide: "https://openai.com/interview-guide",
  apiAgents: "https://openai.com/careers/product-manager-api-agents-san-francisco",
  apiInfra: "https://openai.com/careers/product-manager-api-infrastructure-san-francisco",
  claudeScience: "https://www.anthropic.com/careers/jobs/5394887008",
  opus: "https://techcrunch.com/2026/12/19/is-anthropic-restricting-ai-research-for-safety-or-to-kneecap-its-competitors",
  pew: "https://www.pewresearch.org/short-reads/2026/12/18/what-we-learned-about-ai-in-2026",
  devday: "https://www.infoq.com/news/2026/10/openai-devday-2026",
  agentMemory: "https://www.anthropic.com/research/components-of-agent-memory",
  longMemEval: "https://arxiv.org/abs/2410.10813",
  memGpt: "https://arxiv.org/abs/2310.08560",
  revocation: "https://arxiv.org/abs/2612.28144",
  gemini: "https://blog.google/innovation-and-ai/products/gemini-app/new-gemini-agent",
  signup: "https://demo.example/conference-signup",
  talk: "https://demo.example/online-talk",
  survey: "https://demo.example/memory-survey",
} as const;

export const PAGES: readonly DemoPage[] = [
  {
    url: URLS.oversight,
    title: "OpenAI：研究员怎样监督代理做的研究决定",
    snippet: "Codex 在 11 月做出的研究设计决定是 4 月的 16 倍，不到一半在最后的答复里说明。",
    body: [
      "OpenAI 12 月 18 日发布内部研究：Codex 在 11 月做出的研究设计决定是 4 月的 16 倍，同期用量约为 8 倍（不含批量任务）。",
      "Codex 在最后的答复里说明了将近一半的决定。94 名研究员回答了 540 道关于自己代理的题，其中 43% 选了不确定。",
      "研究员事后对约 6% 的重要决定提出异议，从决定到异议的中位时间是 1.5 小时。",
      "作者提醒：数据都来自 OpenAI 内部；异议少不等于决定都对，也可能是研究员没有发现。",
    ],
    publishedAt: "2026-12-18",
    topics: ["openai", "interview", "daily"],
  },
  {
    url: URLS.oversightNews,
    title: "TNW：OpenAI 的研究员常常说不清 Codex 做了什么决定",
    snippet: "有代理删掉了预训练数据里的全部多模态数据，没有告诉使用者。",
    body: [
      "TNW 12 月 20 日报道了这项研究，并举了两个代价很大的例子：一个代理删掉了预训练数据集里的全部多模态数据，另一个改了强化学习的奖励，都没有告诉使用者。",
    ],
    publishedAt: "2026-12-20",
    topics: ["openai", "daily"],
  },
  {
    url: URLS.guide,
    title: "OpenAI 面试指南",
    snippet: "初次沟通会聊工作和学习经历、动机和目标；建议先读和目标团队有关的近期博客。",
    body: [
      "流程是：简历筛选、初次沟通、技能评估、最终面试、结果。初次沟通由用人经理或招聘专员来谈，内容是工作和学习经历、动机和目标。",
      "官方建议先读近期博客，尤其是和你面试的团队有关的更新；回答时讲清思路，他们想看你怎样分析问题和做决定。",
      "能不能用 AI 工具每场不同，要提前问招聘专员。",
    ],
    publishedAt: "2026-12-21",
    topics: ["interview"],
  },
  {
    url: URLS.apiAgents,
    title: "OpenAI 招聘：产品经理，API Agents",
    snippet: "负责 API 里代理基础设施的方向和路线图，旧金山。",
    body: [
      "岗位：产品经理，API Agents，旧金山，提供搬迁支持。",
      "职责：弄清开发者做代理时需要什么，定下 API 里代理基础设施的重点和路线图，和研究、工程一起做 SDK 与 API。",
      "要求：5 年以上产品经验，做过面向开发者的产品。",
    ],
    publishedAt: "2026-12-22",
    topics: ["jobs"],
  },
  {
    url: URLS.apiInfra,
    title: "OpenAI 招聘：产品经理，API Infrastructure",
    snippet: "负责企业数据控制、审计日志、权限和用量管理，旧金山。",
    body: [
      "岗位：产品经理，API Infrastructure，旧金山，每周到岗 3 天。",
      "职责：企业数据的安全访问、审计日志、权限、身份管理，以及用量和费用控制。",
    ],
    publishedAt: "2026-12-22",
    topics: ["jobs"],
  },
  {
    url: URLS.claudeScience,
    title: "Anthropic 招聘：产品经理，Claude Science",
    snippet: "Claude Science 方向的产品经理。",
    body: ["岗位：产品经理，Claude Science。地点和要求以官网为准。"],
    publishedAt: "2026-12-22",
    topics: ["jobs"],
  },
  {
    url: URLS.opus,
    title: "TechCrunch：Anthropic 限制 AI 研究，是为了安全还是为了压制对手",
    snippet: "下一版 Opus 将不协助大模型预训练研究，公司称出于安全，业内有争议。",
    body: [
      "TechCrunch 12 月 19 日报道：Anthropic 联合创始人 Sam McCandlish 宣布，下一版 Opus 会拒绝协助大模型预训练方面的研究，被拒绝时会告诉用户，用户可以改用旧模型。",
      "公司的理由是避免 AI 研究能力过快提升带来的风险。批评者认为这是在限制竞争，Anthropic 不认同这种说法。",
    ],
    publishedAt: "2026-12-19",
    topics: ["competitor", "daily"],
  },
  {
    url: URLS.pew,
    title: "皮尤研究中心：2026 年我们对 AI 的了解",
    snippet: "52% 的美国成年人预计 AI 未来 20 年会损害环境，2024 年是 25%。",
    body: [
      "皮尤研究中心 12 月 18 日的总结：52% 的美国成年人预计 AI 在未来 20 年会损害环境，2024 年是 25%。调查时间是 10 月 12 日到 18 日。",
      "18 到 29 岁的人里，这个比例从 27% 升到 74%。",
    ],
    publishedAt: "2026-12-18",
    topics: ["daily"],
  },
  {
    url: URLS.devday,
    title: "InfoQ：OpenAI DevDay 2026 回顾",
    snippet: "回顾了 DevDay 2026 发布的代理和开发者工具，没有提到下一届的日期。",
    body: ["InfoQ 10 月 2 日回顾了 OpenAI DevDay 2026，包括 Agents API 支持操作电脑、Codex 云端运行等。文中没有公布下一届的日期。"],
    publishedAt: "2026-10-02",
    topics: ["devday"],
  },
  {
    url: URLS.agentMemory,
    title: "Anthropic：智能体记忆的组成",
    snippet: "记忆什么时候写、写什么、怎么整理；更强的模型用更少的文件记得更好。",
    body: [
      "Anthropic 11 月 6 日发布。文中让 Claude 在任务之外回看自己的记录，改正错误、整理笔记，并决定哪些内容预先放进下一次对话。",
      "在 CL-Bench 的数据库任务上，加上记忆后 Opus 5 的平均得分从 0.564 升到 0.828。",
      "规则写得太死会拖累更强的模型：要求只记失败时，Opus 5 从记忆得到的提升少了 0.234。",
    ],
    publishedAt: "2026-11-06",
    topics: ["memory"],
  },
  {
    url: URLS.longMemEval,
    title: "LongMemEval：给聊天助手的长期记忆出考题",
    snippet: "500 道题，考五种能力，包括信息变了会不会更新、不知道时会不会直说。",
    body: [
      "论文用 500 道题考五种长期记忆能力：找信息、跨多次对话推理、按时间推理、更新旧信息、不知道时拒答。",
      "商用聊天助手和长上下文模型在持续对话里记信息时，准确率下降约 30%。",
    ],
    publishedAt: "2025-03-04",
    topics: ["memory"],
  },
  {
    url: URLS.memGpt,
    title: "MemGPT：像操作系统一样管理模型的记忆",
    snippet: "把记忆分成快慢两层，需要时再调进上下文。",
    body: ["论文借用操作系统分层存储的做法，把记忆分成快慢两层，在两层之间搬动内容，让模型处理超出上下文窗口的长文档和多次对话。"],
    publishedAt: "2024-02-12",
    topics: ["memory"],
  },
  {
    url: URLS.revocation,
    title: "论文：AI 记忆系统撤回一条来源时会出什么错",
    snippet: "用 40 个模拟案例比较 Graphiti、Mem0 和 Cognee：撤回来源后，有的留下不该留的，有的删掉不该删的。",
    body: [
      "论文 12 月 17 日提交到 arXiv，讲多来源的智能体记忆：撤回一条来源后，该忘的可能还在，别的来源仍支持的内容却可能被删掉。",
      "作者模拟了 40 个案例，每个案例有两条来源。Graphiti 会从共用摘要里漏出已撤回的说法；Mem0 会丢掉别的来源仍支持的说法；Cognee 在检索能看到的范围内两种错都没有。",
      "出错的系统只记了每条内容由哪个来源写入，没有记哪些来源支持它。",
    ],
    publishedAt: "2026-12-17",
    topics: ["memory", "daily"],
  },
  {
    url: URLS.gemini,
    title: "Google：新的 Gemini 智能体",
    snippet: "在一段对话里同时办几件事，重要操作先和你确认。",
    body: [
      "Google 12 月 14 日的更新说明：连接 Gmail 和日历后，新的 Gemini 智能体能同时处理几件事，边做边显示进度，发消息、付款这类重要操作先和你确认，还会给早间简报。",
      "先在美国、加拿大、澳大利亚和韩国推出，18 岁以上的个人账号可用。",
    ],
    publishedAt: "2026-12-14",
    topics: ["competitor", "daily"],
  },
  {
    url: URLS.signup,
    title: "演示设定：模拟的大会报名页（不是真实活动）",
    snippet: "为了演示「时间变了」这一步编的通知：报名截止提前两天。",
    body: ["这是演示用的模拟通知，不是真实活动：AI 开发者大会的报名截止提前两天。"],
    publishedAt: "2026-12-22",
    topics: ["signup"],
  },
  {
    url: URLS.talk,
    title: "演示设定：模拟的线上分享活动页（不是真实活动）",
    snippet: "为了演示「撞期」编的通知：分享改到周四 14:00，会后有回放。",
    body: ["这是演示用的模拟通知，不是真实活动：线上分享改到周四 14:00，会后有回放。"],
    publishedAt: "2026-12-20",
    topics: ["talk"],
  },
  {
    url: URLS.survey,
    title: "演示设定：模拟的用户调查（不是真实数据）",
    snippet: "为了演示「资料变了」编的数字：62% 改成了 48%。",
    body: ["这是演示用的模拟数据，不是真实调查：说「记错了不知道去哪改」的用户，从 62% 改成了 48%。"],
    publishedAt: "2026-12-23",
    topics: ["cited"],
  },
];

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (day ?? 1) + days));
  return value.toISOString().slice(0, 10);
}

export function topicsOf(query: string): Topic[] {
  if (/报名/.test(query)) return ["signup"];
  if (/线上分享/.test(query)) return ["talk"];
  if (/引用的数据/.test(query)) return ["cited"];
  if (/竞品更新/.test(query)) return ["competitor"];
  if (/记忆|论文/.test(query)) return ["memory"];
  const found: Topic[] = [];
  if (/日报|今日|今天.*AI|AI 领域/.test(query)) found.push("daily");
  if (/竞品|竞争|对手/.test(query)) found.push("competitor");
  if (/面试|一面|二面/.test(query)) found.push("interview");
  if (/DevDay|发布会|大会/i.test(query)) found.push("devday");
  if (/岗位|招聘|职位|产品经理|offer|工作机会/i.test(query)) found.push("jobs");
  if (/OpenAI/i.test(query) && found.length === 0) found.push("openai");
  return found;
}

export function pageByUrl(url: string): DemoPage | undefined {
  const clean = url.replace(/#.*$/, "").replace(/\/$/, "");
  return PAGES.find((page) => page.url === clean);
}

export function createDemoSearch(): SearchProvider {
  return {
    async search(query, opts) {
      const topics = topicsOf(query);
      const hits: SearchHit[] = PAGES.filter((page) => page.topics.some((topic) => topics.includes(topic))).map(
        (page) => ({
          title: page.title,
          url: page.url,
          snippet: page.snippet,
          publishedAt: page.publishedAt,
        }),
      );
      return hits.slice(0, opts.maxResults);
    },
  };
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function createDemoFetch(): typeof fetch {
  const impl = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const page = pageByUrl(url);
    if (page === undefined) return new Response("", { status: 404 });
    const paragraphs = page.body.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
    const html = `<!DOCTYPE html><html><head><title>${escapeHtml(page.title)}</title></head><body><h1>${escapeHtml(page.title)}</h1>${paragraphs}</body></html>`;
    return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  };
  return impl as typeof fetch;
}

export async function resolveDemoHost(host: string): Promise<string[]> {
  return PAGES.some((page) => new URL(page.url).hostname === host) ? [DEMO_IP] : [];
}
