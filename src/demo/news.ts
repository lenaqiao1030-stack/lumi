import { reportSchema, type Report } from "../schemas/index.js";
import { pageByUrl, URLS } from "./web.js";

/** 演示的早报:五条真实新闻,中文摘要按原文写。编辑模型的预设回答和开场的早报共用这一份。 */

export interface DemoNews {
  tag: "智能体" | "记忆" | "竞品动态" | null;
  /** 和「给 AI 助手加上记忆功能」有关 */
  goal: boolean;
  needs: string;
  more?: string;
  card(cite: (url: string) => string, extra: string | null): Record<string, unknown>;
}

export const DEMO_NEWS: readonly DemoNews[] = [
  {
    tag: "智能体",
    goal: true,
    needs: URLS.oversight,
    more: URLS.oversightNews,
    card: (cite, extra) => ({
      tier: "lead",
      title: "OpenAI：研究员常说不清 Codex 做了什么决定",
      body: [
        `OpenAI 12月18日发布内部研究：Codex 在 11 月做出的研究设计决定是 4 月的 16 倍，同期用量约为 8 倍[${cite(URLS.oversight)}]。`,
        `94 名研究员回答关于自己代理的 540 道题，43% 选了「不确定」；Codex 只在最后的答复里说明了将近一半的决定[${cite(URLS.oversight)}]。`,
        ...(extra === null ? [] : [`TNW 举例：有代理删掉了预训练数据里的全部多模态数据，没有告诉使用者[${cite(extra)}]。`]),
        "为什么现在值得知道：代理能做的事越来越多，难点正在变成让人看得见、能确认、能追溯。",
      ].join("\n"),
      attribution: "confirmed",
      forYou: "你在做的产品也会替用户做决定，比如记住什么。要让用户看得见、改得了。",
      suggestedTasks: [{ kind: "track", label: "盯 OpenAI 代理监督的后续" }],
    }),
  },
  {
    tag: "记忆",
    goal: true,
    needs: URLS.revocation,
    card: (cite) => ({
      tier: "brief",
      title: "论文：让 AI 忘掉一条来源，可能删多或删少",
      body: `12月17日提交的论文用 40 个模拟案例比较三个开源记忆系统：Graphiti 会从共用摘要里漏出已撤回的说法，Mem0 会丢掉别的来源仍支持的说法，Cognee 在检索能看到的范围内没有出错[${cite(URLS.revocation)}]。`,
      attribution: "confirmed",
      forYou: "你的用户最担心记错了改不掉。删一条记忆时，要先看还有没有别的依据。",
    }),
  },
  {
    tag: null,
    goal: false,
    needs: URLS.pew,
    card: (cite) => ({
      tier: "brief",
      title: "皮尤：52% 的美国人预计 AI 会损害环境",
      body: `皮尤研究中心 12月18日总结：52% 的美国成年人预计 AI 未来 20 年会损害环境，2024 年是 25%；18 到 29 岁的人里是 74%[${cite(URLS.pew)}]。`,
      attribution: "confirmed",
      boundary: "这是人们的看法，不是对 AI 实际环境影响的测量。",
    }),
  },
  {
    tag: "竞品动态",
    goal: false,
    needs: URLS.opus,
    card: (cite) => ({
      tier: "brief",
      title: "Anthropic 下一版 Opus 将限制预训练研究",
      body: `TechCrunch 12月19日报道，Anthropic 宣布下一版 Opus 会拒绝协助大模型预训练研究，用户会收到提示，可以改用旧模型[${cite(URLS.opus)}]。`,
      attribution: "reported",
      boundary: "公司说是为了安全，批评者说是限制竞争，动机没有定论。",
    }),
  },
  {
    tag: "竞品动态",
    goal: false,
    needs: URLS.gemini,
    card: (cite) => ({
      tier: "brief",
      title: "Google 推出新的 Gemini 智能体，重要操作先问你",
      body: `Google 12月14日发布：连接 Gmail 和日历后，新的 Gemini 智能体能同时办几件事，边做边显示进度，发消息、付款这类重要操作先和你确认；先在美国、加拿大、澳大利亚和韩国推出[${cite(URLS.gemini)}]。`,
      attribution: "confirmed",
    }),
  },
];

/** 只写读到了原文的那几条 */
export function composeNews(has: (url: string) => boolean): { summary: string; cards: Record<string, unknown>[]; sources: { id: string; url: string; title: string }[] } {
  const sources: { id: string; url: string; title: string }[] = [];
  const cite = (url: string): string => {
    const found = sources.find((source) => source.url === url);
    if (found !== undefined) return found.id;
    const id = `s${String(sources.length + 1)}`;
    sources.push({ id, url, title: pageByUrl(url)?.title ?? url });
    return id;
  };
  const cards = DEMO_NEWS.filter((item) => has(item.needs)).map((item, index) => ({
    id: `c${String(index + 1)}`,
    ...item.card(cite, item.more !== undefined && has(item.more) ? item.more : null),
  }));
  return { summary: cards.length > 0 ? "代理替人做的决定变多了，怎么让人看得见成了新问题。" : "今天没有值得写的大事。", cards, sources };
}

export function demoReport(date: string): Report {
  const { summary, cards, sources } = composeNews(() => true);
  return reportSchema.parse({
    id: `${date}-ai`, version: 2, date, domain: "ai", status: "complete", summary,
    cards: cards.map((card, index) => ({ ...card, confidence: index === 0 ? "multi_source" : "single_source" })),
    sources,
    meta: { userId: "me", personalized: false, degradations: [], stats: { searches: 0, fetches: 0, candidates: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 } },
  });
}
